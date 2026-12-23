/**
 * Headless `claude` runs (#569): the Schedule manager's runner, taken out of
 * `ScheduleService` so workers run the same way.
 *
 * `start` is the bare process: run the argv in a folder, stop it at its time
 * limit (SIGTERM, then SIGKILL after `KILL_GRACE_MS`), and report how it
 * ended exactly once. `makeWorktree` and `seed` are the scheduler's fresh
 * worktree off the default branch and its seeded session. The Schedule
 * manager builds its own argv and records its own runs on top of these, as it
 * always did.
 *
 * `look` and `draft` are the workers' modes (see `domain/workforce/runs.ts`):
 * a one-off Haiku `-p`, and a seeded `--resume -p` in a scratch worktree with
 * a 30-minute cap. Both answer with the run's outcome, its list-price cost
 * and each connector's health.
 *
 * Every run is told whether it was **quiet**: no other headless run going at
 * any moment of it, and no session working when it started or ended. Only a
 * quiet run's week delta is its own, which is what the ledger learns from.
 */
import {encodeProjectPath} from '../../domain/project/project-path';
import {parseCliCost, runOutcome} from '../../domain/schedule/outcome';
import type {CliCost, RunOutcome} from '../../domain/schedule/outcome';
import type {JobId} from '../../domain/workforce/catalogue';
import {
    connectorHealth,
    draftArgs,
    draftWorktree,
    DRAFT_LIMIT_MINUTES,
    lookArgs,
    ranOut,
    workerPrompt,
} from '../../domain/workforce/runs';
import type {ConnectorStatus} from '../../domain/workforce/runs';
import type {CommandEnding, CommandRunner, RunningCommand} from '../ports/claude-cli';
import type {Clock, TimerHandle, Timers} from '../ports/clock';
import type {GitWorkspace, GitWorktrees} from '../ports/git-workspace';
import type {IdGenerator} from '../ports/ids';
import type {Logger} from '../ports/logger';
import type {TranscriptStore} from '../ports/transcript-store';

/** How long a run's time limit waits after SIGTERM before it sends SIGKILL. */
export const KILL_GRACE_MS = 10_000;

export interface HeadlessRunDeps {
    runner: CommandRunner;
    timers: Timers;
    clock: Clock;
    log: Logger;
    /** For seeded sessions (`seed`, `draft`). */
    ids?: IdGenerator;
    transcripts?: Pick<TranscriptStore, 'seedSession'>;
    /** For a run's own worktree. Absent, every run works in its folder. */
    git?: Pick<GitWorkspace, 'worktreeRoot' | 'defaultBranch' | 'commitSha'> &
        Pick<GitWorktrees, 'fetchBranch' | 'addWorktree'>;
    /** Whether any session is working now; absent, none is. */
    othersBusy?: () => boolean;
}

/** One process to start. */
export interface HeadlessStart {
    readonly args: readonly string[];
    readonly cwd: string;
    /** For the log. */
    readonly name: string;
    /** Stop it after this many minutes; null for no limit. */
    readonly limitMinutes: number | null;
    /** Called exactly once, however it ends, also when it never started. */
    onEnd(ending: HeadlessEnding): void;
}

/** How a started process ended. */
export interface HeadlessEnding extends CommandEnding {
    /** Its time limit stopped it. */
    readonly limitHit: boolean;
    /** Nothing else used the account while it ran. */
    readonly quiet: boolean;
    readonly startedAt: number;
    readonly endedAt: number;
}

/** A process going now. */
export interface HeadlessHandle {
    /** Stop it now: SIGTERM, then SIGKILL when that is ignored. */
    stop(): void;
}

/** Where a worker's run stands once it ended. */
export interface HeadlessResult {
    readonly status: RunOutcome['status'];
    /** Why it failed or stopped; null when done. */
    readonly reason: string | null;
    /** The account's usage limit or the run's own budget ended it. */
    readonly ranOut?: true;
    /** The run's final text (the result envelope's `result`). */
    readonly text: string | null;
    readonly cost: CliCost | null;
    readonly connectors: Record<string, ConnectorStatus>;
    /** The draft's session, to open or continue; null for a look. */
    readonly sessionId: string | null;
    /** The draft's scratch worktree, when it made one. */
    readonly worktree: string | null;
    readonly quiet: boolean;
    readonly startedAt: number;
    readonly endedAt: number;
}

/** What a look or a draft run gets, from the job. */
interface WorkerRunBase {
    /** For the log: "Patricia look". */
    readonly name: string;
    /** The job's exact tools. */
    readonly tools: readonly string[];
    /** The claude.ai connectors it reads through; empty for most jobs. */
    readonly connectors: readonly string[];
    /** A config file with the only MCP servers it gets; none when absent. The caller removes it. */
    readonly mcpConfigPath?: string | null;
    readonly model?: string | null;
    /** The worker's own words (its memory, its job), before the unattended rules. */
    readonly systemPrompt?: string | null;
    readonly maxBudgetUsd?: number | null;
    /** A send after the user's Yes (`SEND_INSTRUCTIONS`); looks only. */
    readonly sending?: boolean;
    /** Whose Claude settings it loads; absent, the CLI's default. */
    readonly settingSources?: 'user';
    /** Refused, whatever the user's settings allow. */
    readonly deniedTools?: readonly string[];
    /** The only built-in tools there are, whatever the user's settings allow. */
    readonly onlyTools?: readonly string[];
}

export interface HeadlessLook extends WorkerRunBase {
    readonly prompt: string;
    /** Outside text: goes in a data block. */
    readonly data?: string | null;
    /** Where it runs; nothing is written there. */
    readonly cwd: string;
}

export interface HeadlessDraft extends WorkerRunBase {
    readonly job: JobId;
    /**
     * A new draft: the project it works on in a scratch worktree, and the task
     * seeded as the session's first line (with its outside text in a data
     * block). A Change: the draft's session and folder to continue. `beside`:
     * a session of its own in the folder an earlier draft made.
     */
    readonly start:
        | {readonly kind: 'new'; readonly projectPath: string; readonly task: string; readonly data?: string | null}
        | {readonly kind: 'beside'; readonly cwd: string; readonly task: string; readonly data?: string | null}
        | {readonly kind: 'continue'; readonly sessionId: string; readonly cwd: string};
    /** What this turn asks. */
    readonly instruction: string;
    /** Minutes; `DRAFT_LIMIT_MINUTES` when absent. */
    readonly limitMinutes?: number | null;
}

interface Live {
    quiet: boolean;
}

export class HeadlessRun {
    private readonly running = new Set<Live>();

    constructor(private readonly deps: HeadlessRunDeps) {}

    /** How many runs are going now. */
    public get live(): number {
        return this.running.size;
    }

    /** Start one process with its time limit. */
    public start(request: HeadlessStart): HeadlessHandle {
        const {runner, timers, clock, log} = this.deps;
        const startedAt = clock.now();
        const live: Live = {quiet: this.running.size === 0 && !this.deps.othersBusy?.()};
        // Anything going alongside is no longer alone either.
        for (const other of this.running) other.quiet = false;
        this.running.add(live);

        let ended = false;
        let limitHit = false;
        let limitTimer: TimerHandle | null = null;
        let killTimer: TimerHandle | null = null;
        let command: RunningCommand | null = null;

        command = runner.run(request.args, request.cwd, request.name, (ending) => {
            if (ended) return;
            ended = true;
            timers.clearTimeout(limitTimer);
            timers.clearTimeout(killTimer);
            this.running.delete(live);
            const quiet = live.quiet && !this.deps.othersBusy?.();
            request.onEnd({...ending, limitHit, quiet, startedAt, endedAt: clock.now()});
        });

        const stop = (): void => {
            command?.kill('SIGTERM');
            timers.clearTimeout(killTimer);
            killTimer = timers.setTimeout(() => command?.kill('SIGKILL'), KILL_GRACE_MS);
        };
        // A run that could not start has already ended: no limit to keep.
        if (request.limitMinutes !== null && !ended) {
            limitTimer = timers.setTimeout(() => {
                log.warn(`[headless] ${request.name} reached its ${request.limitMinutes} min limit; stopping it`);
                limitHit = true;
                stop();
            }, request.limitMinutes * 60_000);
        }
        return {stop: () => (ended ? undefined : stop())};
    }

    /**
     * A fresh worktree off the default branch at `place`; `path: null` when
     * the project is not in a git repository (or there is no git), so the run
     * works in it as before.
     */
    public async makeWorktree(
        projectPath: string,
        place: {path: string; branch: string},
    ): Promise<{path: string | null} | {error: string}> {
        const {git} = this.deps;
        if (!git) return {path: null};
        const root = projectPath;
        if (!(await git.worktreeRoot(root))) return {path: null};

        const defaultBranch = await git.defaultBranch(root);
        // A failed fetch still leaves the last one fetched to start from.
        await git.fetchBranch(root, defaultBranch);
        let start: string | null = null;
        if (await git.commitSha(root, 'origin/' + defaultBranch)) start = 'origin/' + defaultBranch;
        else if (await git.commitSha(root, defaultBranch)) start = defaultBranch;
        if (!start) return {error: `its worktree could not be made: no ${defaultBranch} branch to start from`};

        const added = await git.addWorktree(root, place.path, place.branch, start);
        if (!added.ok) return {error: `its worktree could not be made: ${added.reason}`};
        return {path: place.path};
    }

    /** Seed a session with one user line, so `--resume` finds it and the sidebar can group it by `slug`. */
    public seed(folder: string, sessionId: string, line: {cwd: string; slug: string | null; text: string}): void {
        const {ids, transcripts, clock} = this.deps;
        if (!ids || !transcripts) throw new Error('headless runs cannot seed a session here');
        transcripts.seedSession(folder, sessionId, [
            {
                type: 'user',
                parentUuid: null,
                uuid: ids.newId(),
                sessionId,
                cwd: line.cwd,
                ...(line.slug ? {slug: line.slug} : {}),
                timestamp: new Date(clock.now()).toISOString(),
                message: {role: 'user', content: line.text},
            },
        ]);
    }

    // ── Workers ──

    /** A look: one-off `-p`, no session kept. */
    public look(request: HeadlessLook): Promise<HeadlessResult> {
        const args = lookArgs({...request, prompt: workerPrompt(request.prompt, request.data)});
        return this.run(args, request.cwd, request.name, null, request.connectors, null, null);
    }

    /** A draft: a seeded session in a scratch worktree (or the draft's own again), resumed with `-p`. */
    public async draft(request: HeadlessDraft): Promise<HeadlessResult> {
        const {clock, ids} = this.deps;
        if (!ids) throw new Error('headless runs cannot draft here');
        const limit = request.limitMinutes === undefined ? DRAFT_LIMIT_MINUTES : request.limitMinutes;
        let cwd: string;
        let sessionId: string;
        let worktree: string | null = null;
        if (request.start.kind === 'continue') {
            cwd = request.start.cwd;
            sessionId = request.start.sessionId;
        } else {
            if (request.start.kind === 'beside') cwd = request.start.cwd;
            else {
                const made = await this.makeWorktree(
                    request.start.projectPath,
                    draftWorktree(request.start.projectPath, request.job, clock.now()),
                );
                if ('error' in made) return this.failed(made.error, request.connectors);
                cwd = made.path ?? request.start.projectPath;
                worktree = made.path;
            }
            sessionId = ids.newId();
            this.seed(encodeProjectPath(cwd), sessionId, {
                cwd,
                slug: `worker-${request.job}`,
                text: workerPrompt(request.start.task, request.start.data),
            });
        }
        const args = draftArgs({...request, sessionId});
        return this.run(args, cwd, request.name, limit, request.connectors, sessionId, worktree);
    }

    private run(
        args: readonly string[],
        cwd: string,
        name: string,
        limitMinutes: number | null,
        connectors: readonly string[],
        sessionId: string | null,
        worktree: string | null,
    ): Promise<HeadlessResult> {
        return new Promise((resolve) => {
            this.start({
                args,
                cwd,
                name,
                limitMinutes,
                onEnd: (ending) => {
                    const outcome = runOutcome({...ending, limitMinutes});
                    resolve({
                        status: outcome.status,
                        reason: outcome.reason,
                        ...(ranOut(ending.stdout) ? {ranOut: true} : {}),
                        text: outcome.report,
                        cost: parseCliCost(ending.stdout),
                        connectors: connectorHealth(ending.stdout, connectors),
                        sessionId: outcome.sessionId ?? sessionId,
                        worktree,
                        quiet: ending.quiet,
                        startedAt: ending.startedAt,
                        endedAt: ending.endedAt,
                    });
                },
            });
        });
    }

    private failed(reason: string, connectors: readonly string[]): HeadlessResult {
        const now = this.deps.clock.now();
        return {
            status: 'failed',
            reason,
            text: null,
            cost: null,
            connectors: Object.fromEntries(connectors.map((c) => [c, 'unknown' as const])),
            sessionId: null,
            worktree: null,
            quiet: false,
            startedAt: now,
            endedAt: now,
        };
    }
}
