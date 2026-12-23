/**
 * The workforce (#568, for #567): who is hired, the notes on the board and
 * what answering one does, and which sessions are workers'.
 *
 * **Hired.** Managers follow their own switches (`switches`, read on every
 * look, nothing stored); the new jobs follow the `workforce.hired` settings
 * entry, which only hiring writes (#579). `managersChanged` is called when a
 * switch may have moved, and pushes only when that changed something.
 *
 * **Notes.** Put up by a hired worker (`putUp`), kept in the store and
 * answered here:
 *
 * - Yes hands the note, its stored draft unchanged, to the job's `send`; on
 *   success the note is done/sent with the link, and its session archives.
 *   A failed send leaves the note for you.
 * - Change stores the instruction and hands it to the job's `redraft`; the
 *   same note stays for you until `redrafted` brings the new draft.
 * - No, because… drops it with the reason; Take over ends it and gives its
 *   session back to the user's list; Dismiss puts a note away;
 *   Snooze keeps it off the board until a time, and pushes when that comes;
 *   `markStale` (or `sweepStale`, asking each job) ends it as no longer
 *   needed.
 *
 * After No because, Change and Take over a `learn` event goes to whoever
 * listens (the memory, #571), with what the user said. The memory puts its
 * proposed change back on the note (`proposeMemory`) and clears it once
 * answered (`memoryAnswered`); Yes never sends a memory note.
 *
 * Every change is pushed whole (`workforceChanged`) when it differs from the
 * last push. Notes answered before today are only kept in the store.
 */
import {isNewJob, jobSpec} from '../../../domain/workforce/catalogue';
import {WORKFORCE_HIRED_KEY, hiredJobs, withHire} from '../../../domain/workforce/hire';
import {
    canSend,
    changed,
    dismissed,
    dropped,
    handled,
    memoryAnswered,
    placeNote,
    redrafted,
    sent,
    snoozed,
    startOfDay,
    takenOver,
    wentStale,
    withMemoryDiff,
} from '../../../domain/workforce/notes';
import {nextWake} from '../../../domain/session/snooze';
import {workforceView} from '../../../domain/workforce/view';
import type {Huddle, HuddleLine} from '../../../domain/workforce/huddle';
import type {BreakState} from '../../../domain/workforce/break';
import type {JobId, NewJob} from '../../../domain/workforce/catalogue';
import type {WorkErrand} from '../../../domain/workforce/finish-work';
import type {ManagerSwitches} from '../../../domain/workforce/hire';
import type {MemoryDiff, Note, NoteInput, NoteResult} from '../../../domain/workforce/notes';
import type {ReviewerNow, WorkerWeekView, WorkforceView} from '../../../domain/workforce/view';
import type {Clock, TimerHandle, Timers} from '../../ports/clock';
import type {IdGenerator} from '../../ports/ids';
import type {Logger} from '../../ports/logger';
import type {RendererGateway} from '../../ports/renderer-gateway';
import type {WorkforceStore} from '../../ports/workforce-store';
import type {SettingsService} from '../settings-service';
import type {WorkerJobRegistry} from './worker-job-registry';

/** What the user's answer can teach a worker (#571). */
export interface LearnEvent {
    readonly worker: JobId;
    readonly noteId: string;
    readonly cause: 'dropped' | 'changed' | 'taken-over';
    /** The reason or the instruction; null for Take over or an empty reason. */
    readonly said: string | null;
}

/**
 * Never wait longer than this before checking a snooze again: a timer can
 * sleep through the Mac sleeping, and would then wake the note late.
 */
const WAKE_CHECK_MS = 60_000;

export interface WorkforceServiceDeps {
    store: WorkforceStore;
    settings: Pick<SettingsService, 'get' | 'set'>;
    /** The managers' switches as they stand now. */
    switches: () => ManagerSwitches;
    jobs: WorkerJobRegistry;
    /** Archive a session as the sidebar does. */
    archive: (sessionId: string) => void;
    renderer: Pick<RendererGateway, 'workforceChanged'>;
    clock: Clock;
    /** What brings a snoozed note back at its time; absent, it comes back with the next push. */
    timers?: Timers;
    ids: IdGenerator;
    log: Logger;
    /** The break as it stands (#570). Absent, never on a break. */
    breaks?: () => BreakState;
    /** Each worker's week from the budget (#569); absent, every worker shows its default share and no use. */
    weekOf?: (job: JobId) => WorkerWeekView;
    /** The hires' last huddles; absent, nobody talks. */
    huddles?: () => readonly Huddle[];
    /** What the Reviewer is at: her quiet line on the board, and which notes she is preparing. */
    reviewer?: () => ReviewerNow | null;
    /** Every work errand, for what came of today's yeses; absent, there is none. */
    work?: () => readonly WorkErrand[];
}

export class WorkforceService {
    private readonly notes = new Map<string, Note>();
    private readonly sessions: Map<string, JobId>;
    /** Notes whose Yes is with the job now, so a second press sends nothing twice. */
    private readonly sending = new Set<string>();
    private readonly learners = new Set<(event: LearnEvent) => void>();
    private readonly changeListeners = new Set<(view: WorkforceView) => void>();
    /** The view last pushed, or as it stood at launch: the renderer asks for that one itself (`view`). */
    private pushed = '';
    private wakeTimer: TimerHandle | null = null;

    constructor(private readonly deps: WorkforceServiceDeps) {
        for (const note of deps.store.current(startOfDay(deps.clock.now()))) this.notes.set(note.id, note);
        this.sessions = deps.store.workerSessions();
        this.pushed = JSON.stringify(this.view());
        this.awaitWake();
    }

    // ── Reading ──

    /** Every hired worker, managers first. */
    public hired(): JobId[] {
        return hiredJobs(this.deps.switches(), this.deps.settings.get(WORKFORCE_HIRED_KEY));
    }

    public isHired(job: JobId): boolean {
        return this.hired().includes(job);
    }

    /** What the renderer's `workforce` slice holds. */
    public view(): WorkforceView {
        const now = this.deps.clock.now();
        this.forgetBefore(startOfDay(now));
        return workforceView(
            this.hired(),
            [...this.notes.values()],
            [...this.sessions.keys()],
            now,
            this.deps.breaks?.(),
            this.weekOf,
            this.deps.huddles?.(),
            this.deps.reviewer?.() ?? null,
            this.deps.work?.(),
        );
    }

    /** The Reviewer's quiet line, or what she is preparing, changed. */
    public reviewerChanged(): void {
        this.push();
    }

    /** A work errand finished: Done today says what came of it. */
    public workChanged(): void {
        this.push();
    }

    public note(id: string): Note | null {
        return this.notes.get(id) ?? null;
    }

    /** A worker's notes, newest first: its desk's history, older days included. */
    public history(worker: JobId, limit = 100): Note[] {
        return this.deps.store.history(worker, limit);
    }

    /** A worker's newest note about a source, however long ago: `history` is cut short. */
    public latestAbout(worker: JobId, sourceKey: string): Note | null {
        return this.deps.store.latestAbout(worker, sourceKey);
    }

    /** Whether a worker runs this session, so it stays out of the session list. */
    public workerOf(sessionId: string): JobId | null {
        return this.sessions.get(sessionId) ?? null;
    }

    // ── Hiring ──

    /** Hire a new job: Settings › Workforce, through `hireWorker` (#579), which seeds its memory first. */
    public hire(job: NewJob): void {
        this.setHired(job, true);
    }

    /**
     * Let a new job go (its desk, #574): its notes for you come off the board
     * as no longer needed, its sessions archive, and it is no longer hired.
     * Its memory files stay, so hiring it again remembers.
     */
    public letGo(job: NewJob): void {
        if (!isNewJob(job)) return;
        const now = this.deps.clock.now();
        for (const note of [...this.notes.values()]) {
            if (note.worker !== job || note.state !== 'for-you') continue;
            const ended = wentStale(note, now);
            if ('ok' in ended) this.write(ended.note);
        }
        for (const [sessionId, worker] of this.sessions) if (worker === job) this.archive(sessionId);
        this.setHired(job, false);
    }

    /** The break started, changed or ended (#570): push it. */
    public breakChanged(): void {
        this.push();
    }

    /** Every view pushed: who is hired, notes, the break. Answers the unsubscribe. */
    public onChanged(cb: (view: WorkforceView) => void): () => void {
        this.changeListeners.add(cb);
        return () => this.changeListeners.delete(cb);
    }

    /** A manager's switch may have moved: push if who is hired changed. */
    public managersChanged(): void {
        this.push();
    }

    /** A worker's week may have moved (a step's cost, a share): push if what the desks show changed. */
    public weeksChanged(): void {
        this.push();
    }

    /** Something was said in a huddle, or one ended: push it. */
    public huddlesChanged(): void {
        this.push();
    }

    // ── Notes ──

    /** A hired worker puts a note up, or brings one about the same source up to date. */
    public putUp(input: NoteInput): NoteResult {
        if (!this.isHired(input.worker)) return {error: `${jobSpec(input.worker).name} is not hired.`};
        const placed = placeNote([...this.notes.values()], input, this.deps.ids.newId(), this.deps.clock.now());
        if (placed.kind !== 'unchanged') this.write(placed.note);
        if (placed.note.sessionId && placed.note.state === 'for-you') {
            this.tagSession(placed.note.sessionId, placed.note.worker);
        }
        this.push();
        return {ok: true, note: placed.note};
    }

    /** Yes: the job sends exactly the stored draft; on success the note is done and its session archives. */
    public async yes(id: string): Promise<NoteResult> {
        const note = this.notes.get(id);
        if (!note) return {error: 'That note is gone.'};
        const refused = canSend(note);
        if (refused) return {error: refused};
        const job = this.deps.jobs.get(note.worker);
        if (!job) return {error: `${jobSpec(note.worker).name} cannot send anything yet.`};
        if (this.sending.has(id)) return {error: 'It is being sent.'};
        this.sending.add(id);
        let result;
        try {
            result = await job.send(note);
        } catch (err) {
            result = {error: (err as Error).message || 'Sending failed.'};
        } finally {
            this.sending.delete(id);
        }
        if ('error' in result) {
            this.deps.log.warn(`[workforce] ${note.worker} could not send note ${id}: ${result.error}`);
            return {error: result.error};
        }
        // Sent is sent, even if the note went stale while it was on its way.
        const current = this.notes.get(id) ?? note;
        const done = sent({...current, state: 'for-you', outcome: null}, result.link, this.deps.clock.now());
        if ('error' in done) return done;
        this.write(done.note);
        if (done.note.sessionId) this.archive(done.note.sessionId);
        this.push();
        return done;
    }

    /**
     * The user did what the note is about on its own page (landed the PR,
     * posted a review): done with the link, and its session archives. As with
     * Yes, done is done even if the note went stale meanwhile.
     */
    public handled(id: string, link: string | null): NoteResult {
        const note = this.notes.get(id);
        if (!note) return {error: 'That note is gone.'};
        const open: Note = note.outcome === 'stale' ? {...note, state: 'for-you', outcome: null, reason: null} : note;
        const result = handled(open, link, this.deps.clock.now());
        if ('error' in result) return result;
        this.write(result.note);
        if (result.note.sessionId) this.archive(result.note.sessionId);
        this.push();
        return result;
    }

    /** Change: keep the instruction and the note; the job redrafts it. */
    public change(id: string, instruction: string): NoteResult {
        const note = this.notes.get(id);
        if (!note) return {error: 'That note is gone.'};
        const job = this.deps.jobs.get(note.worker);
        if (!job) return {error: `${jobSpec(note.worker).name} cannot redraft anything yet.`};
        const result = changed(note, instruction, this.deps.clock.now());
        if ('error' in result) return result;
        this.write(result.note);
        this.push();
        const said = result.note.changes[result.note.changes.length - 1].instruction;
        this.learn({worker: note.worker, noteId: id, cause: 'changed', said});
        job.redraft(result.note, said).catch((err) =>
            this.deps.log.error(`[workforce] ${note.worker} could not redraft note ${id}:`, (err as Error).message),
        );
        return result;
    }

    /** The job's new draft after a Change. */
    public redrafted(
        id: string,
        draft: unknown,
        detail: string | null = null,
        huddle: readonly HuddleLine[] | null = null,
    ): NoteResult {
        return this.apply(id, (note) => redrafted(note, draft, detail, huddle));
    }

    /** No, because…: dropped, and the reason goes to the worker's memory. */
    public no(id: string, reason: string): NoteResult {
        const result = this.apply(id, (note) => dropped(note, reason, this.deps.clock.now()));
        if ('ok' in result) {
            this.learn({worker: result.note.worker, noteId: id, cause: 'dropped', said: result.note.reason});
        }
        return result;
    }

    /** Take over: the note ends and its session joins the user's list. */
    public takeOver(id: string): NoteResult {
        const result = this.apply(
            id,
            (note) => takenOver(note, this.deps.clock.now()),
            (note) => {
                if (note.sessionId) this.untagSession(note.sessionId);
            },
        );
        if ('ok' in result) this.learn({worker: result.note.worker, noteId: id, cause: 'taken-over', said: null});
        return result;
    }

    /** Dismiss a note until its source changes. */
    public dismiss(id: string): NoteResult {
        return this.apply(id, (note) => dismissed(note, this.deps.clock.now()));
    }

    /** Snooze a note until `until` (an ISO time), or wake it (null). */
    public snooze(id: string, until: string | null): NoteResult {
        return this.apply(id, (note) => snoozed(note, until));
    }

    /** Its source moved on: no longer needed. */
    public markStale(id: string): NoteResult {
        return this.apply(id, (note) => wentStale(note, this.deps.clock.now()));
    }

    /** Ask each note's job whether its source moved on, and drop the ones that did. */
    public async sweepStale(): Promise<void> {
        for (const note of [...this.notes.values()]) {
            if (note.state !== 'for-you' || !note.source || this.sending.has(note.id)) continue;
            const job = this.deps.jobs.get(note.worker);
            if (!job) continue;
            try {
                if (await job.isStale(note)) this.markStale(note.id);
            } catch (err) {
                this.deps.log.warn(
                    `[workforce] ${note.worker} could not check note ${note.id}:`,
                    (err as Error).message,
                );
            }
        }
    }

    // ── Memory (#571) ──

    /** Put a proposed memory change on a note (today's, answered or not), or take it off with null. */
    public proposeMemory(id: string, memoryDiff: MemoryDiff | null): NoteResult {
        return this.apply(id, (note) => ({ok: true, note: withMemoryDiff(note, memoryDiff)}));
    }

    /** Keep, Edit or Only this once answered a note's memory change: it goes, and a memory note is done. */
    public memoryAnswered(id: string, kept: boolean): NoteResult {
        return this.apply(id, (note) => memoryAnswered(note, kept, this.deps.clock.now()));
    }

    // ── Sessions ──

    /** A worker's session: kept out of the session list. */
    public tagSession(sessionId: string, worker: JobId): void {
        if (this.sessions.get(sessionId) === worker) return;
        this.sessions.set(sessionId, worker);
        this.deps.store.tagSession(sessionId, worker);
        this.push();
    }

    // ── Listening ──

    /** Hear what answers can teach the workers; answers the unsubscribe. */
    public onLearn(listener: (event: LearnEvent) => void): () => void {
        this.learners.add(listener);
        return () => this.learners.delete(listener);
    }

    // ── Inside ──

    /** The budget's view of a worker's week, or the default when it cannot be read. */
    private readonly weekOf = (job: JobId): WorkerWeekView => {
        if (!this.deps.weekOf)
            return {share: jobSpec(job).defaultShare, used: null, outOfShare: null, outOfShareUntil: null};
        try {
            return this.deps.weekOf(job);
        } catch (err) {
            this.deps.log.warn(`[workforce] could not read ${job}'s week:`, (err as Error).message);
            return {share: jobSpec(job).defaultShare, used: null, outOfShare: null, outOfShareUntil: null};
        }
    };

    private apply(id: string, step: (note: Note) => NoteResult, after?: (note: Note) => void): NoteResult {
        const note = this.notes.get(id);
        if (!note) return {error: 'That note is gone.'};
        const result = step(note);
        if ('error' in result) return result;
        this.write(result.note);
        after?.(result.note);
        this.push();
        return result;
    }

    private setHired(job: NewJob, hired: boolean): void {
        if (!isNewJob(job)) return;
        this.deps.settings.set(WORKFORCE_HIRED_KEY, withHire(this.deps.settings.get(WORKFORCE_HIRED_KEY), job, hired));
        this.deps.log.info(`[workforce] ${job} ${hired ? 'hired' : 'let go'}`);
        this.push();
    }

    private untagSession(sessionId: string): void {
        if (!this.sessions.delete(sessionId)) return;
        this.deps.store.untagSession(sessionId);
    }

    private write(note: Note): void {
        this.notes.set(note.id, note);
        this.deps.store.save(note);
    }

    private archive(sessionId: string): void {
        try {
            this.deps.archive(sessionId);
        } catch (err) {
            this.deps.log.warn(`[workforce] could not archive session ${sessionId}:`, (err as Error).message);
        }
    }

    private learn(event: LearnEvent): void {
        for (const listener of this.learners) {
            try {
                listener(event);
            } catch (err) {
                this.deps.log.error('[workforce] a learn listener failed:', (err as Error).message);
            }
        }
    }

    /** Done notes answered before `since` are history: only the store keeps them. */
    private forgetBefore(since: number): void {
        for (const [id, note] of this.notes) {
            if (note.state === 'done' && (note.answeredAt ?? 0) < since) this.notes.delete(id);
        }
    }

    /** Push once the next snoozed note wakes. */
    private awaitWake(): void {
        const {timers, clock} = this.deps;
        if (!timers) return;
        timers.clearTimeout(this.wakeTimer);
        this.wakeTimer = null;
        const now = clock.now();
        const at = nextWake(
            [...this.notes.values()].map((note) => note.snoozedUntil),
            now,
        );
        if (at === null) return;
        this.wakeTimer = timers.setTimeout(() => this.push(), Math.min(WAKE_CHECK_MS, at - now));
    }

    private push(): void {
        this.awaitWake();
        const view = this.view();
        const text = JSON.stringify(view);
        if (text === this.pushed) return;
        this.pushed = text;
        this.deps.renderer.workforceChanged(view);
        for (const cb of [...this.changeListeners]) cb(view);
    }
}
