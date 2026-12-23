/**
 * What the office shows (#572): the hired workers at their desks, the idle
 * sessions on the sofa, the board's note count and whether it is a break.
 *
 * `OfficeModel` is the scene's whole input. `officeModelOf` builds it from a
 * small view of the workforce (`WorkforceView`, what the workforce core's
 * store slice is expected to give, #568) and the idle sessions, so the
 * renderer has one place to rewire when the core lands.
 */
import {DESK_SEATS, JOB_NAMES, OFFICE_JOBS, SOFA_SEATS} from './scene';
import type {OfficeJob, Point} from './scene';
import type {HuddlePart} from './huddle-play';
import type {WorkforceView as CoreView} from '../workforce/view';

/** What a worker is doing, as the office poses it. */
export type WorkerState = 'idle' | 'busy' | 'note';

export interface OfficeWorker {
    id: string;
    job: OfficeJob;
    name: string;
    /** The short line on its name tag: "Landing #556", "Tonight 03:00". */
    status: string;
    state: WorkerState;
}

export type BreakReason = 'battery' | 'hand' | 'vacation';

export interface OfficeBreak {
    on: boolean;
    reason: BreakReason | null;
    /** When a break by hand ends (epoch ms); null on battery and on vacation. */
    until: number | null;
}

export interface OfficeSofaSession {
    id: string;
    name: string;
}

export interface OfficeModel {
    /** The office replaces the Patch family on the empty screen. */
    shown: boolean;
    /** Hired workers, in desk order. */
    workers: OfficeWorker[];
    break: OfficeBreak;
    /** Idle sessions dozing on the sofa. */
    sofa: OfficeSofaSession[];
    /** How many notes on the board wait for the user. */
    boardNotes: number;
    /** The hires' last talks, oldest first; the office plays them at its own pace. */
    huddles: readonly HuddlePart[];
}

export const NO_BREAK: OfficeBreak = {on: false, reason: null, until: null};

export const HIDDEN_OFFICE: OfficeModel = {
    shown: false,
    workers: [],
    break: NO_BREAK,
    sofa: [],
    boardNotes: 0,
    huddles: [],
};

/** The least the office needs to know about the workforce. */
export interface WorkforceView {
    officeShown: boolean;
    workers: readonly {
        id: string;
        job: OfficeJob;
        name: string;
        hired: boolean;
        statusLine: string;
        activity: 'idle' | 'working';
    }[];
    /** Notes on the board waiting for the user, by the worker that put them up. */
    notes: readonly {workerId: string}[];
    break: OfficeBreak | null;
    huddles?: readonly HuddlePart[];
}

/** The office's model: hired workers only, posed `note` while they have a note up. */
/** The core's view, as the office reads it: every hired worker at its desk, the notes by who put them up. */
export function officeViewOfCore(core: CoreView): WorkforceView {
    return {
        officeShown: core.officeShown,
        workers: core.workers.map((worker) => ({
            id: worker.job,
            job: worker.job,
            name: worker.name,
            hired: true,
            statusLine: worker.status,
            activity: 'idle' as const,
        })),
        notes: core.forYou.map((note) => ({workerId: note.worker})),
        break: core.break.on
            ? {
                  on: true,
                  reason: core.break.reason === 'by-hand' ? 'hand' : (core.break.reason ?? 'battery'),
                  until: core.break.until,
              }
            : NO_BREAK,
        huddles: core.huddles,
    };
}

export function officeModelOf(view: WorkforceView, idleSessions: readonly OfficeSofaSession[]): OfficeModel {
    if (!view.officeShown) return HIDDEN_OFFICE;
    const withNotes = new Set(view.notes.map((note) => note.workerId));
    const workers = view.workers
        .filter((worker) => worker.hired)
        .map((worker): OfficeWorker => ({
            id: worker.id,
            job: worker.job,
            name: worker.name,
            status: worker.statusLine,
            state: worker.activity === 'working' ? 'busy' : withNotes.has(worker.id) ? 'note' : 'idle',
        }))
        .sort((a, b) => OFFICE_JOBS.indexOf(a.job) - OFFICE_JOBS.indexOf(b.job));
    return {
        shown: true,
        workers,
        break: view.break ?? NO_BREAK,
        sofa: idleSessions.slice(0, SOFA_SEATS.length),
        boardNotes: view.notes.length,
        huddles: view.huddles ?? [],
    };
}

// ── Desks ──

export interface SeatedWorker {
    worker: OfficeWorker;
    job: OfficeJob;
    seat: Point;
}

export interface FreeDesk {
    job: OfficeJob;
    seat: Point;
    /** Who would sit there once hired. */
    name: string;
}

export interface DeskPlan {
    seated: SeatedWorker[];
    free: FreeDesk[];
}

/**
 * Hand the desks out: each worker sits at its job's desk; a second worker
 * for a job already seated takes the next free desk in the fixed order, and
 * one with no free desk left stays out of the scene. The desks nobody took
 * stay empty, with no tag.
 */
export function assignDesks(workers: readonly OfficeWorker[]): DeskPlan {
    const taken = new Map<OfficeJob, OfficeWorker>();
    const waiting: OfficeWorker[] = [];
    for (const worker of workers) {
        if (taken.has(worker.job)) waiting.push(worker);
        else taken.set(worker.job, worker);
    }
    for (const worker of waiting) {
        const job = OFFICE_JOBS.find((candidate) => !taken.has(candidate));
        if (job) taken.set(job, worker);
    }
    const seated: SeatedWorker[] = [];
    const free: FreeDesk[] = [];
    for (const job of OFFICE_JOBS) {
        const worker = taken.get(job);
        if (worker) seated.push({worker, job, seat: DESK_SEATS[job]});
        else free.push({job, seat: DESK_SEATS[job], name: JOB_NAMES[job]});
    }
    return {seated, free};
}

// ── Earned walks ──

export type WalkKind = 'board' | 'water';

export interface WalkRequest {
    workerId: string;
    kind: WalkKind;
}

/** At most this many Patches walk at once, not counting a huddle or a new hire coming in. */
export const MAX_WALKERS = 2;

/** How long a worker sits idle before it goes for water. */
export const WATER_AFTER_MS = 12 * 60_000;

/**
 * The walks a change of the model earns: a worker that just put a note up
 * walks it to the board. The first model (`previous` null) earns none: the
 * office is as it is. Who has a talk of its own still to be played (`talking`)
 * does not: its note is just there, however far behind the talk runs.
 */
export function earnedWalks(
    previous: OfficeModel | null,
    next: OfficeModel,
    talking: ReadonlySet<string> = new Set(),
): WalkRequest[] {
    if (!previous || !previous.shown || !next.shown || next.break.on) return [];
    const before = new Map(previous.workers.map((worker) => [worker.id, worker]));
    const walks: WalkRequest[] = [];
    for (const worker of next.workers) {
        const was = before.get(worker.id);
        if (was && worker.state === 'note' && was.state !== 'note' && !talking.has(worker.id))
            walks.push({workerId: worker.id, kind: 'board'});
    }
    return walks;
}

/**
 * The worker that has sat idle longest, once that is `afterMs` or more:
 * it goes for water. `idleSince` is when each worker last turned idle (or
 * last came back from the cooler).
 */
export function thirstiest(
    workers: readonly OfficeWorker[],
    idleSince: ReadonlyMap<string, number>,
    now: number,
    afterMs: number = WATER_AFTER_MS,
): string | null {
    let best: string | null = null;
    let longest = afterMs - 1;
    for (const worker of workers) {
        if (worker.state !== 'idle') continue;
        const since = idleSince.get(worker.id);
        if (since === undefined) continue;
        if (now - since > longest) [best, longest] = [worker.id, now - since];
    }
    return best;
}

/** The workers in `next` that were not in `previous`: they come in from the door. */
export function newcomers(previous: OfficeModel | null, next: OfficeModel): string[] {
    if (!previous?.shown || next.break.on) return [];
    const before = new Set(previous.workers.map((worker) => worker.id));
    return next.workers.filter((worker) => !before.has(worker.id)).map((worker) => worker.id);
}

/**
 * Which requests may start now: at most `MAX_WALKERS` walking, one walk per
 * worker, in the order asked. Answers those to start and those left waiting.
 */
export function admitWalks(
    queue: readonly WalkRequest[],
    walking: ReadonlySet<string>,
): {start: WalkRequest[]; waiting: WalkRequest[]} {
    const start: WalkRequest[] = [];
    const waiting: WalkRequest[] = [];
    const busy = new Set(walking);
    for (const request of queue) {
        if (busy.has(request.workerId)) {
            if (!start.some((s) => s.workerId === request.workerId)) waiting.push(request);
            continue;
        }
        if (busy.size >= MAX_WALKERS) {
            waiting.push(request);
            continue;
        }
        busy.add(request.workerId);
        start.push(request);
    }
    return {start, waiting};
}
