/**
 * Workers' headless runs (#569): a look or a draft for one worker, gated by
 * its share and the workforce cap, run with exactly its job's tools, its
 * cost put in the ledger, and its connectors' health turned into a
 * "Reconnect <service> at claude.ai" Needs you note, once.
 *
 * This is the `WorkerLook` port (memory diffs #571, desk questions #574) and
 * what the jobs (#575–#578) draft with. A step already going is never
 * stopped by a gate: only new ones are refused.
 */
import {outOfShareLabel} from '../../../domain/workforce/budget';
import {jobSpec} from '../../../domain/workforce/catalogue';
import type {JobId, JobSpec} from '../../../domain/workforce/catalogue';
import type {LedgerStep} from '../../../domain/workforce/ledger';
import type {NoteInput, NoteResult} from '../../../domain/workforce/notes';
import {DRAFT_MODEL, LOOK_MODEL, jobConnectors, reconnectNote, taskListTools} from '../../../domain/workforce/runs';
import type {ConnectorStatus} from '../../../domain/workforce/runs';
import type {Logger} from '../../ports/logger';
import type {McpConfigFile} from '../../ports/mcp-servers';
import type {WorkerLook, WorkerLookRequest, WorkerLookResult} from '../../ports/worker-look';
import type {HeadlessResult, HeadlessRun} from '../headless-run';
import type {WorkforceBudget} from './workforce-budget';

export interface WorkerRunsDeps {
    headless: Pick<HeadlessRun, 'look' | 'draft'>;
    budget: Pick<WorkforceBudget, 'canStart' | 'record' | 'readWeek' | 'remainingUsd'>;
    /** The board: reconnect notes go up here; drafts' sessions are tagged as the worker's. */
    workforce: {putUp(input: NoteInput): NoteResult; tagSession(sessionId: string, worker: JobId): void};
    /** Where looks run: they read nothing from it. */
    lookCwd: string;
    log: Logger;
    /** The worker's own words for its runs' system prompt (its memory, #571); none when absent. */
    systemPrompt?: (worker: JobId, projectPath: string | null) => string | null;
    /**
     * The user's task list (BlaakTasks) as an MCP server: its name in Claude
     * Code and a config file holding only it, for one run; null when it is
     * not set up. The file holds the token, so it is removed after the run.
     */
    taskList?: () => {readonly server: string; readonly config: McpConfigFile} | null;
}

/** A draft for one worker (`WorkerRuns.draft`). */
export interface WorkerDraftRequest {
    readonly worker: JobId;
    /** A new draft in a scratch worktree of this project, or a turn continuing the draft's session. */
    readonly start:
        | {readonly kind: 'new'; readonly projectPath: string; readonly task: string; readonly data?: string | null}
        /** A session of its own in the folder an earlier draft made: a second look at the same work. */
        | {readonly kind: 'beside'; readonly cwd: string; readonly task: string; readonly data?: string | null}
        | {readonly kind: 'continue'; readonly sessionId: string; readonly cwd: string};
    readonly instruction: string;
    /** Defaults to Sonnet. */
    readonly model?: string;
    /**
     * The worker's memory for this run, in place of its general memory: a job
     * that knows its repository passes `WorkerMemory.promptBlock(worker, repo)`.
     */
    readonly systemPrompt?: string | null;
    /** Give it the job's `deepTools` as well. */
    readonly deep?: boolean;
    /** Not stopped by the share or the cap: the user asked for it, or it finishes a step that was let through. */
    readonly ungated?: boolean;
    /** Fewer tools than the job's, and no others whatever the user's settings allow. */
    readonly onlyTools?: readonly string[];
    /** Minutes; `DRAFT_LIMIT_MINUTES` when absent. */
    readonly limitMinutes?: number;
}

export type WorkerDraftResult =
    | {
          readonly ok: true;
          readonly text: string;
          readonly sessionId: string | null;
          readonly worktree: string | null;
          readonly costUsd: number | null;
          readonly connectors: Record<string, ConnectorStatus>;
      }
    | {
          readonly error: string;
          readonly sessionId?: string | null;
          readonly worktree?: string | null;
          /** It never ran: out of share, or the cap is reached. */
          readonly refused?: true;
          /** The account's usage limit or its own budget ended it: another run now would end the same. */
          readonly ranOut?: true;
      };

/** The job's own limits on its runs; nothing for a job without any. */
function runLimits(spec: JobSpec, deep = false): {settingSources?: 'user'; deniedTools?: readonly string[]} {
    const denied = [...(spec.deniedTools ?? []), ...(deep ? [] : (spec.deepTools ?? []))];
    return {
        ...(spec.settingSources ? {settingSources: spec.settingSources} : {}),
        ...(denied.length > 0 ? {deniedTools: denied} : {}),
    };
}

/** A look's tools: the job's own, or the narrower set asked for, of its tools and send tools only. */
function lookTools(spec: JobSpec, asked: readonly string[] | undefined): readonly string[] {
    if (!asked) return spec.allowedTools;
    return asked.filter((tool) => spec.allowedTools.includes(tool) || spec.sendTools.includes(tool));
}

export class WorkerRuns implements WorkerLook {
    /** Connectors whose reconnect note is up, by `worker:connector`: put up once until they read again. */
    private readonly reconnecting = new Set<string>();
    /** The last turn asked of each session that is going on: two at once would write one transcript. */
    private readonly turns = new Map<string, Promise<unknown>>();

    constructor(private readonly deps: WorkerRunsDeps) {}

    /**
     * A look: one-off `-p` with the worker's tools, Haiku unless asked
     * otherwise. A run given one of the job's send tools is a send: the send
     * rules instead of the unattended ones, and no share gate.
     */
    public async look(request: WorkerLookRequest): Promise<WorkerLookResult> {
        const {worker} = request;
        const spec = jobSpec(worker);
        const tools = lookTools(spec, request.tools);
        // A run with one of the job's send tools sends an approved note: the
        // user's Yes, so never stopped by the share, and told it may send.
        const sending = tools.some((tool) => spec.sendTools.includes(tool));
        const refused = sending ? null : await this.refused(worker, 'look');
        if (refused) return {error: refused};
        const weekBefore = (await this.deps.budget.readWeek()).percent;
        let result: HeadlessResult;
        let taskList: ReturnType<NonNullable<WorkerRunsDeps['taskList']>> = null;
        try {
            taskList = request.taskList ? (this.deps.taskList?.() ?? null) : null;
            result = await this.deps.headless.look({
                name: `${spec.name} ${sending ? 'send' : 'look'}`,
                prompt: request.prompt,
                data: request.data ?? null,
                model: request.model ?? LOOK_MODEL,
                tools: taskList ? [...tools, ...taskListTools(taskList.server)] : tools,
                connectors: jobConnectors(worker),
                ...(taskList ? {mcpConfigPath: taskList.config.path} : {}),
                systemPrompt: this.deps.systemPrompt?.(worker, null) ?? null,
                maxBudgetUsd: this.deps.budget.remainingUsd(worker),
                cwd: this.deps.lookCwd,
                ...(sending ? {sending: true} : {}),
                ...runLimits(spec),
            });
        } catch (err) {
            return {error: (err as Error).message || 'The look could not run.'};
        } finally {
            taskList?.config.remove();
        }
        await this.ended(worker, 'look', request.model ?? LOOK_MODEL, result, weekBefore);
        if (result.status !== 'done' || result.text === null) return {error: result.reason ?? 'The look said nothing.'};
        return {ok: true, text: result.text, costUsd: result.cost?.costUsd ?? null};
    }

    /**
     * A draft: a seeded session in a scratch worktree, or the draft's own
     * again. A turn in a session that is still busy with an earlier one waits
     * for it, and only then asks the gate.
     */
    public draft(request: WorkerDraftRequest): Promise<WorkerDraftResult> {
        if (request.start.kind !== 'continue') return this.runDraft(request);
        const {sessionId} = request.start;
        const before = this.turns.get(sessionId) ?? Promise.resolve();
        const run = () => this.runDraft(request);
        const turn = before.then(run, run);
        this.turns.set(sessionId, turn);
        const over = (): void => {
            if (this.turns.get(sessionId) === turn) this.turns.delete(sessionId);
        };
        turn.then(over, over);
        return turn;
    }

    private async runDraft(request: WorkerDraftRequest): Promise<WorkerDraftResult> {
        const {worker} = request;
        const refused = request.ungated ? null : await this.refused(worker, 'draft');
        if (refused) return {error: refused, refused: true};
        const spec = jobSpec(worker);
        const projectPath = request.start.kind === 'new' ? request.start.projectPath : request.start.cwd;
        const weekBefore = (await this.deps.budget.readWeek()).percent;
        let result: HeadlessResult;
        try {
            result = await this.deps.headless.draft({
                job: worker,
                name: `${spec.name} draft`,
                start: request.start,
                instruction: request.instruction,
                model: request.model ?? DRAFT_MODEL,
                tools:
                    request.onlyTools ??
                    (request.deep ? [...spec.allowedTools, ...(spec.deepTools ?? [])] : spec.allowedTools),
                connectors: jobConnectors(worker),
                ...(request.onlyTools ? {onlyTools: request.onlyTools} : {}),
                systemPrompt: request.systemPrompt ?? this.deps.systemPrompt?.(worker, projectPath) ?? null,
                maxBudgetUsd: request.ungated ? null : this.deps.budget.remainingUsd(worker),
                ...(request.limitMinutes === undefined ? {} : {limitMinutes: request.limitMinutes}),
                ...runLimits(spec, request.deep),
            });
        } catch (err) {
            return {error: (err as Error).message || 'The draft could not run.'};
        }
        if (result.sessionId) this.deps.workforce.tagSession(result.sessionId, worker);
        await this.ended(worker, 'draft', request.model ?? DRAFT_MODEL, result, weekBefore);
        if (result.status !== 'done' || result.text === null) {
            return {
                error: result.reason ?? 'The draft said nothing.',
                sessionId: result.sessionId,
                worktree: result.worktree,
                ...(result.ranOut ? {ranOut: true} : {}),
            };
        }
        return {
            ok: true,
            text: result.text,
            sessionId: result.sessionId,
            worktree: result.worktree,
            costUsd: result.cost?.costUsd ?? null,
            connectors: result.connectors,
        };
    }

    /** Why the worker may not start this step, in words for the caller; null when it may. */
    private async refused(worker: JobId, step: 'look' | 'draft'): Promise<string | null> {
        const gate = await this.deps.budget.canStart(worker, step);
        if ('ok' in gate) return null;
        const label = outOfShareLabel(gate.until);
        return gate.stop === 'cap' ? `${label}: the workforce cap is reached` : label;
    }

    /** Record the run's cost and act on its connectors. */
    private async ended(
        worker: JobId,
        step: LedgerStep,
        model: string,
        result: HeadlessResult,
        weekBefore: number | null,
    ): Promise<void> {
        if (result.cost) {
            const weekAfter = (await this.deps.budget.readWeek()).percent;
            const main = [...result.cost.models].sort((a, b) => b.costUsd - a.costUsd)[0]?.model ?? model;
            this.deps.budget.record({
                worker,
                step,
                model: main,
                costUsd: result.cost.costUsd,
                startedAt: result.startedAt,
                endedAt: result.endedAt,
                sessionId: result.sessionId,
                weekBefore,
                weekAfter,
                quiet: result.quiet,
            });
        }
        this.connectorsRead(worker, result.connectors);
    }

    private connectorsRead(worker: JobId, connectors: Record<string, ConnectorStatus>): void {
        for (const [connector, status] of Object.entries(connectors)) {
            const key = `${worker}:${connector}`;
            if (status === 'ok') {
                this.reconnecting.delete(key);
                continue;
            }
            if (status !== 'needs-auth' || this.reconnecting.has(key)) continue;
            this.reconnecting.add(key);
            const note = reconnectNote(connector);
            const put = this.deps.workforce.putUp({
                worker,
                kind: 'needs-you',
                title: note.title,
                detail: note.detail,
                draft: null,
                source: {key: `connector:${connector}`, version: 'needs-auth'},
                sessionId: null,
            });
            if ('error' in put) this.deps.log.warn(`[workforce] reconnect note for ${connector}: ${put.error}`);
        }
    }
}
