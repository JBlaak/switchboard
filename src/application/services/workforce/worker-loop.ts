/**
 * The worker loop (#575–#578): one timer for every new job's looks.
 *
 * Each tick it walks the hired new jobs that have an adapter registered and
 * whose look is due (`JOB_CADENCE_MS`). A due worker looks once; for each
 * candidate it never had a note for at the same version (waiting or answered) it drafts at most
 * `DRAFTS_PER_LOOK`, and every draft that comes back is put up on the board.
 * After the look the worker's stale notes drop themselves.
 *
 * A candidate that needs no run (`free`) goes up at once, beside those two.
 *
 * Nothing runs on a break (the Merge manager has its own loop), while the
 * worker's share says no to a look (unless it is a `freeLook`), or for a worker already looking. A look
 * that could not read its sources counts as a look, so a signed-out
 * connector is not asked again every minute.
 *
 * The loop's timer comes from the poll pacer ("workers"), so it slows down
 * on battery and stops on a break like the other polls.
 */
import {
    DRAFTS_PER_LOOK,
    JOB_CADENCE_MS,
    WORKER_LOOP_TICK_MS,
    alreadyHad,
    lookDue,
} from '../../../domain/workforce/cadence';
import {isNewJob} from '../../../domain/workforce/catalogue';
import type {JobId, NewJob} from '../../../domain/workforce/catalogue';
import type {Clock, TimerHandle, Timers} from '../../ports/clock';
import type {Logger} from '../../ports/logger';
import type {WorkerJob} from '../../ports/worker-job';
import type {WorkforceService} from './workforce-service';

export interface WorkerLoopDeps {
    workforce: Pick<WorkforceService, 'hired' | 'view' | 'history' | 'putUp' | 'sweepStale'>;
    jobs: {get(job: JobId): WorkerJob | null};
    breakNow: () => boolean;
    canLook: (worker: JobId) => Promise<boolean>;
    timers: Timers;
    clock: Clock;
    log: Logger;
}

export class WorkerLoop {
    private readonly lastLook = new Map<NewJob, number>();
    private readonly looking = new Set<NewJob>();
    private timer: TimerHandle | null = null;

    constructor(private readonly deps: WorkerLoopDeps) {}

    public start(): void {
        if (this.timer) return;
        this.timer = this.deps.timers.setInterval(() => void this.tick(), WORKER_LOOP_TICK_MS);
    }

    public stop(): void {
        this.deps.timers.clearInterval(this.timer);
        this.timer = null;
    }

    /** When a worker last looked, for its desk; null before its first look since start. */
    public lastLookOf(worker: NewJob): number | null {
        return this.lastLook.get(worker) ?? null;
    }

    /** One pass: every due worker looks. Answers when all of them are done. */
    public async tick(): Promise<void> {
        if (this.deps.breakNow()) return;
        const now = this.deps.clock.now();
        const due = this.deps.workforce
            .hired()
            .filter(isNewJob)
            .filter((worker) => !this.looking.has(worker))
            .filter((worker) => lookDue(this.lastLook.get(worker) ?? null, JOB_CADENCE_MS[worker], now));
        await Promise.all(due.map((worker) => this.lookFor(worker)));
    }

    /** Look now, whatever the cadence says (a desk's "Look now"); still not on a break or past the share. */
    public async lookNow(worker: NewJob): Promise<void> {
        if (this.deps.breakNow() || this.looking.has(worker)) return;
        await this.lookFor(worker);
    }

    private async lookFor(worker: NewJob): Promise<void> {
        const job = this.deps.jobs.get(worker);
        if (!job) return;
        if (!job.freeLook && !(await this.deps.canLook(worker))) return;
        this.looking.add(worker);
        this.lastLook.set(worker, this.deps.clock.now());
        try {
            const result = await job.look();
            if (result.kind === 'unknown') {
                this.deps.log.info(`[workforce] ${worker} could not look: ${result.reason}`);
                return;
            }
            const had = [
                ...this.deps.workforce.view().forYou.filter((note) => note.worker === worker),
                ...this.deps.workforce.history(worker),
            ];
            const fresh = result.candidates.filter(
                (candidate) => candidate.again || !alreadyHad(candidate.source, had),
            );
            // What takes no run goes up first: a run can take half an hour.
            const free = fresh.filter((candidate) => candidate.free);
            const runs = fresh.filter((candidate) => !candidate.free).slice(0, DRAFTS_PER_LOOK);
            for (const candidate of [...free, ...runs]) {
                if (this.deps.breakNow()) break;
                const note = await job.draft(candidate);
                if (!note) continue;
                const put = this.deps.workforce.putUp(note);
                if ('error' in put) this.deps.log.warn(`[workforce] ${worker} could not put up a note: ${put.error}`);
            }
            await this.deps.workforce.sweepStale();
        } catch (err) {
            this.deps.log.warn(`[workforce] ${worker} look failed:`, (err as Error).message);
        } finally {
            this.looking.delete(worker);
        }
    }
}
