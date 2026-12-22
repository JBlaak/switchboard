/**
 * Work errands (#569): a worker's work after your yes, as an errand session
 * that finishes with `finish_work` (see `domain/workforce/finish-work.ts`).
 *
 * `start` checks the worker's share and the cap, makes a worktree of its own
 * off the default branch, keeps the errand before the session starts (so its
 * first calls find it), tags the session as the worker's (out of the session
 * list until taken over) and starts it in `dontAsk` mode with the job's
 * tools and `finish_work`, so it never waits on a prompt.
 *
 * `finish` records the outcome, tells whoever listens (the job), and asks
 * for the session's archive. A turn that ends without it, a question, or the
 * session ending stops the errand and puts up a Needs you note with the
 * session, for Open or Take over.
 *
 * Its cost is summed from the session's transcript (`transcriptCost`) and
 * kept in the ledger under the errand's id, again when the session ends, so
 * the last turns are counted too.
 */
import type {ArchiveToolOutcome} from '../../../domain/session/archive-tool';
import type {SessionOptions} from '../../../domain/launch/session-options';
import {encodeProjectPath} from '../../../domain/project/project-path';
import {outOfShareLabel} from '../../../domain/workforce/budget';
import {jobSpec} from '../../../domain/workforce/catalogue';
import type {JobId} from '../../../domain/workforce/catalogue';
import {
    isWorkSession,
    parseFinishWork,
    workAllowedTools,
    workErrandState,
    workPrompt,
} from '../../../domain/workforce/finish-work';
import type {WorkErrand} from '../../../domain/workforce/finish-work';
import type {NoteInput, NoteResult} from '../../../domain/workforce/notes';
import {transcriptCost} from '../../../domain/workforce/prices';
import {draftWorktree} from '../../../domain/workforce/runs';
import type {Clock} from '../../ports/clock';
import type {IdGenerator} from '../../ports/ids';
import type {Logger} from '../../ports/logger';
import type {TranscriptStore} from '../../ports/transcript-store';
import type {WorkErrandStore} from '../../ports/work-errand-store';
import type {StartOutcome} from '../fix-errand-service';
import type {HeadlessRun} from '../headless-run';
import type {WorkforceBudget} from './workforce-budget';

/** The most of a transcript read to sum its cost. */
const TRANSCRIPT_READ_BYTES = 64 * 1024 * 1024;

export interface WorkErrandsDeps {
    store: WorkErrandStore;
    /** Starts an errand's session in its worktree, as fix errands do. */
    sessions: {start(request: {sessionId: string; worktree: string; options: SessionOptions}): Promise<StartOutcome>};
    /** Ask for the session's archive at the end of its turn. */
    archive: {request(launchId: string): ArchiveToolOutcome};
    worktrees: Pick<HeadlessRun, 'makeWorktree'>;
    budget: Pick<WorkforceBudget, 'canStart' | 'record'>;
    workforce: {putUp(input: NoteInput): NoteResult; tagSession(sessionId: string, worker: JobId): void};
    transcripts: Pick<TranscriptStore, 'readFrom'>;
    ids: IdGenerator;
    clock: Clock;
    log: Logger;
}

/** What to start. */
export interface WorkRequest {
    readonly worker: JobId;
    readonly projectPath: string;
    /** What it is doing, for its Needs you note. */
    readonly title: string;
    /** What it is asked to do. */
    readonly task: string;
    /** Outside text (an issue, a task's notes): goes in a data block. */
    readonly data?: string | null;
    /** The note whose yes started it. */
    readonly noteId?: string | null;
}

export type WorkStartResult =
    {readonly ok: true; readonly errand: WorkErrand} | {readonly ok: false; readonly reason: string};

export class WorkErrands {
    private readonly listeners = new Set<(errand: WorkErrand) => void>();

    constructor(private readonly deps: WorkErrandsDeps) {}

    /** Every errand, oldest first. */
    public errands(): WorkErrand[] {
        return this.deps.store.all();
    }

    /** Whether the session launched as `launchId` is a running work errand: only then is `finish_work` offered. */
    public isWork(launchId: string): boolean {
        return this.errands().some(
            (errand) => isWorkSession(errand, launchId) && workErrandState(errand) === 'running',
        );
    }

    /** Hear errands that finished; answers the unsubscribe. */
    public onFinished(listener: (errand: WorkErrand) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    public async start(request: WorkRequest): Promise<WorkStartResult> {
        const {deps} = this;
        const gate = await deps.budget.canStart(request.worker, 'work');
        if ('stop' in gate) return {ok: false, reason: outOfShareLabel(gate.until)};

        const spec = jobSpec(request.worker);
        const made = await deps.worktrees.makeWorktree(
            request.projectPath,
            draftWorktree(request.projectPath, request.worker, deps.clock.now()),
        );
        if ('error' in made) return {ok: false, reason: made.error};
        const worktree = made.path ?? request.projectPath;

        const id = deps.ids.newId();
        const sessionId = deps.ids.newId();
        const errand: WorkErrand = {
            id,
            worker: request.worker,
            sessionId,
            currentId: sessionId,
            worktree,
            noteId: request.noteId ?? null,
            title: request.title,
            startedAt: deps.clock.now(),
            finished: null,
            stoppedAt: null,
            stoppedWhy: null,
        };
        // Kept before the session starts, so its first calls already find it.
        deps.store.save(errand);
        deps.workforce.tagSession(sessionId, request.worker);
        const started = await deps.sessions.start({
            sessionId,
            worktree,
            options: {
                permissionMode: 'dontAsk',
                initialPrompt: workPrompt(request.task, worktree, request.data ?? null),
                allowedTools: workAllowedTools(spec.workTools ?? spec.allowedTools),
            },
        });
        if (!started.ok) {
            deps.store.save({...errand, stoppedAt: deps.clock.now(), stoppedWhy: started.reason});
            return {ok: false, reason: started.reason};
        }
        deps.log.info(`[workforce] ${spec.name} work errand started as session=${sessionId} in ${worktree}`);
        return {ok: true, errand};
    }

    /** `finish_work` from the session launched as `launchId`. */
    public finish(launchId: string, args: unknown): ArchiveToolOutcome {
        const errand = this.errands().find((candidate) => isWorkSession(candidate, launchId));
        if (!errand) return {ok: false, message: "This session is not a worker's errand, so nothing was recorded."};
        const input = parseFinishWork(args);
        if (!input.ok) return {ok: false, message: input.message};

        const done: WorkErrand = {
            ...errand,
            finished: {outcome: input.outcome, note: input.note, link: input.link, at: this.deps.clock.now()},
            stoppedAt: null,
            stoppedWhy: null,
        };
        this.deps.store.save(done);
        this.deps.log.info(`[workforce] ${errand.worker} work errand ${errand.id} finished: ${input.outcome}`);
        this.costed(done);
        for (const listener of [...this.listeners]) {
            try {
                listener(done);
            } catch (err) {
                this.deps.log.error('[workforce] a work listener failed:', (err as Error).message);
            }
        }
        const archive = this.deps.archive.request(launchId);
        return {
            ok: true,
            message:
                `Recorded: ${input.outcome}. ` +
                (archive.ok ? archive.message : 'This session could not be archived; it stays as it is.'),
        };
    }

    /** A turn ended, under any of the ids its session has gone by: an errand that did not finish stopped. */
    public turnEnded(sessionIds: readonly string[], _archiving: boolean, currentId?: string): void {
        for (const errand of this.errands()) {
            if (!sessionIds.some((id) => isWorkSession(errand, id))) continue;
            let kept = errand;
            if (currentId && currentId !== errand.currentId) {
                kept = {...errand, currentId};
                this.deps.store.save(kept);
                this.deps.workforce.tagSession(currentId, errand.worker);
            }
            if (workErrandState(kept) === 'running') this.stop(kept, 'its turn ended without finish_work');
        }
    }

    /** A session is waiting on the user (a question, a prompt). */
    public needsAttention(sessionId: string, question: string | null = null): void {
        for (const errand of this.errands()) {
            if (isWorkSession(errand, sessionId) && workErrandState(errand) === 'running') {
                this.stop(errand, question ? `it asked: ${question}` : 'it is waiting for you');
            }
        }
    }

    /** A session ended: a running errand stopped; any errand's cost is counted again, whole. */
    public sessionEnded(sessionId: string): void {
        for (const errand of this.errands()) {
            if (!isWorkSession(errand, sessionId)) continue;
            if (workErrandState(errand) === 'running') this.stop(errand, 'its session ended without finish_work');
            else this.costed(errand);
        }
    }

    private stop(errand: WorkErrand, why: string): void {
        const stoppedAt = this.deps.clock.now();
        const stopped: WorkErrand = {...errand, stoppedAt, stoppedWhy: why};
        this.deps.store.save(stopped);
        this.deps.log.info(`[workforce] ${errand.worker} work errand ${errand.id} stopped: ${why}`);
        this.costed(stopped);
        const put = this.deps.workforce.putUp({
            worker: errand.worker,
            kind: 'needs-you',
            title: `${errand.title}: needs you`,
            detail: `${jobSpec(errand.worker).name} stopped: ${why}.`,
            draft: null,
            source: {key: `work:${errand.id}`, version: String(stoppedAt)},
            sessionId: errand.currentId,
        });
        if ('error' in put) this.deps.log.warn(`[workforce] could not put up a stopped errand's note: ${put.error}`);
    }

    /** Sum the errand's session(s) from their transcripts and keep it in the ledger under the errand's id. */
    private costed(errand: WorkErrand): void {
        const folder = encodeProjectPath(errand.worktree);
        const lines: string[] = [];
        for (const id of new Set([errand.sessionId, errand.currentId])) {
            try {
                const read = this.deps.transcripts.readFrom(folder, id, 0, TRANSCRIPT_READ_BYTES);
                if (read) lines.push(...read.text.split('\n'));
            } catch {
                // No transcript yet: nothing spent.
            }
        }
        const cost = transcriptCost(lines);
        if (cost.costUsd <= 0) return;
        const main = [...cost.models].sort((a, b) => b.costUsd - a.costUsd)[0]?.model ?? null;
        this.deps.budget.record({
            id: errand.id,
            worker: errand.worker,
            step: 'work',
            model: main,
            costUsd: cost.costUsd,
            startedAt: errand.startedAt,
            endedAt: errand.finished?.at ?? errand.stoppedAt ?? this.deps.clock.now(),
            sessionId: errand.currentId,
            weekBefore: null,
            weekAfter: null,
            // An interactive session's week delta is never its own to learn from.
            quiet: false,
        });
    }
}
