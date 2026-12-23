/**
 * What main pushes to the renderer's `workforce` slice (#568): the hired
 * workers with a status line each, the notes for you, Done today, whether
 * the office shows, the count for the sidebar line, and which sessions are
 * workers' (kept out of the session list), and whether they are on a break
 * (#570).
 *
 * Nothing in the renderer shows any of it until `officeShown`; with no new
 * job hired the app looks exactly as before.
 */
import {isStoryNote} from './review-story';
import {NO_BREAK} from './break';
import {outOfShareLabel} from './budget';
import {jobSpec} from './catalogue';
import {officeShown} from './hire';
import {huddleStatus} from './huddle';
import {workErrandState} from './finish-work';
import {doneToday, notesForYou, snoozedNotes, startOfDay} from './notes';
import type {BreakState} from './break';
import type {WorkErrand, WorkErrandState} from './finish-work';
import type {JobId, Share} from './catalogue';
import type {Huddle} from './huddle';
import type {WeekUse} from './ledger';
import type {Note} from './notes';

export interface WorkerView {
    readonly job: JobId;
    readonly name: string;
    readonly title: string;
    readonly manager: boolean;
    /**
     * One line for its desk and the office: "2 notes for you", "Redrafting a
     * note", "Talking with Patsy", "Nothing for you"; "Out of share till Mon" when its share or the
     * workforce cap stops it (#569).
     */
    readonly status: string;
    /** Its share of the week (#569). */
    readonly share: Share;
    /** Its spend this week: ≈ percent once the rate is learned, dollars "≈ learning" until then; null unknown. */
    readonly used: WeekUse | null;
    /** Why it may not start a model step now, or null. */
    readonly outOfShare: 'share' | 'cap' | null;
    /** Till when it is out of share, when known (the week's reset). */
    readonly outOfShareUntil: number | null;
}

/** A worker's week as the budget sees it (#569); the view's default when there is no budget. */
export interface WorkerWeekView {
    readonly share: Share;
    readonly used: WeekUse | null;
    readonly outOfShare: 'share' | 'cap' | null;
    readonly outOfShareUntil: number | null;
}

/** What the Reviewer is at, which no note says. */
export interface ReviewerNow {
    /** `heldLine`: the user's own PRs that are not ready; null when there are none. */
    readonly held: string | null;
    isPreparing(repository: string, number: number): boolean;
}

/** Work a yes started, as the board tells it: what came of it, in the worker's own words. */
export interface WorkView {
    readonly id: string;
    readonly worker: JobId;
    /** The note whose yes started it. */
    readonly noteId: string | null;
    readonly title: string;
    readonly state: WorkErrandState;
    /** Finished, and nothing needed doing. */
    readonly nothing: boolean;
    /** Its closing note, or why it stopped; null while it runs. */
    readonly said: string | null;
    /** Where the work can be seen: a draft pull request. */
    readonly link: string | null;
    readonly startedAt: number;
    readonly endedAt: number | null;
    readonly sessionId: string;
}

export interface WorkforceView {
    /** The hired workers, managers first. */
    readonly workers: readonly WorkerView[];
    /** Notes for you from hired workers, newest first, without the snoozed ones. */
    readonly forYou: readonly Note[];
    /** Notes for you that are snoozed, the first to wake first; left out when there are none. */
    readonly snoozed?: readonly Note[];
    /** Answered since local midnight, newest first. */
    readonly doneToday: readonly Note[];
    /** The work behind today's yeses, and what ended today from an earlier one; left out when there is none. */
    readonly work?: readonly WorkView[];
    readonly officeShown: boolean;
    /** How many notes are for you: the sidebar Workforce line's number. */
    readonly notesCount: number;
    /** Sessions a worker runs: never in the session list until taken over. */
    readonly workerSessions: readonly string[];
    /** The break (#570): on, why (battery, by hand or a vacation) and until when; never on before the office shows. */
    readonly break: BreakState;
    /** The hires' last huddles, oldest first; the ones not ended are going on now. */
    readonly huddles: readonly Huddle[];
    /** The user's own PRs not on the board yet and why (`heldLine`), quiet under For you; left out when there are none. */
    readonly reviewHeld?: string | null;
}

export const EMPTY_WORKFORCE_VIEW: WorkforceView = {
    workers: [],
    forYou: [],
    doneToday: [],
    officeShown: false,
    notesCount: 0,
    workerSessions: [],
    break: NO_BREAK,
    huddles: [],
};

/** Every note not answered yet, the snoozed ones included: what a worker has up already. */
export function openNotes(view: Pick<WorkforceView, 'forYou' | 'snoozed'>): Note[] {
    return [...view.forYou, ...(view.snoozed ?? [])];
}

/** A worker's status line from its notes for you. */
export function workerStatus(forYou: readonly Note[]): string {
    if (forYou.some((note) => note.redrafting)) return 'Redrafting a note';
    if (forYou.length === 0) return 'Nothing for you';
    return forYou.length === 1 ? '1 note for you' : `${forYou.length} notes for you`;
}

export function workforceView(
    hired: readonly JobId[],
    notes: readonly Note[],
    workerSessions: readonly string[],
    now: number,
    breakState: BreakState = NO_BREAK,
    weekOf?: (job: JobId) => WorkerWeekView,
    huddles: readonly Huddle[] = [],
    reviewer: ReviewerNow | null = null,
    errands: readonly WorkErrand[] = [],
): WorkforceView {
    const onBoard = notes.filter((note) => hired.includes(note.worker));
    const forYou = notesForYou(onBoard, now).map((note) => preparing(note, reviewer));
    const asleep = snoozedNotes(onBoard, now).map((note) => preparing(note, reviewer));
    const done = doneToday(onBoard, now);
    const work = workToday(
        errands.filter((errand) => hired.includes(errand.worker)),
        done,
        now,
    );
    return {
        workers: hired.map((job) => {
            const spec = jobSpec(job);
            const week: WorkerWeekView = weekOf?.(job) ?? {
                share: spec.defaultShare,
                used: null,
                outOfShare: null,
                outOfShareUntil: null,
            };
            const mine = forYou.filter((note) => note.worker === job);
            return {
                job,
                name: spec.name,
                title: spec.title,
                manager: spec.manager,
                // A huddle going on, then notes for you; a stopped worker with none says why it is idle.
                status:
                    huddleStatus(huddles, job) ??
                    (week.outOfShare && mine.length === 0 ? outOfShareLabel(week.outOfShareUntil) : workerStatus(mine)),
                ...week,
            };
        }),
        forYou,
        ...(asleep.length > 0 ? {snoozed: asleep} : {}),
        doneToday: done,
        ...(work.length > 0 ? {work} : {}),
        officeShown: officeShown(hired),
        notesCount: forYou.length,
        workerSessions: [...workerSessions].sort(),
        break: breakState,
        huddles,
        ...(reviewer?.held && hired.includes('reviewer') ? {reviewHeld: reviewer.held} : {}),
    };
}

/** The errands Done today tells of: started by a note answered today, or ended today. */
function workToday(errands: readonly WorkErrand[], done: readonly Note[], now: number): WorkView[] {
    const since = startOfDay(now);
    return errands
        .map((errand): WorkView => {
            const state = workErrandState(errand);
            return {
                id: errand.id,
                worker: errand.worker,
                noteId: errand.noteId,
                title: errand.title,
                state,
                nothing: errand.finished?.outcome === 'nothing',
                said: errand.finished?.note ?? errand.stoppedWhy,
                link: errand.finished?.link ?? null,
                startedAt: errand.startedAt,
                endedAt: errand.finished?.at ?? errand.stoppedAt,
                sessionId: errand.currentId,
            };
        })
        .filter((work) => (work.endedAt ?? 0) >= since || done.some((note) => note.id === work.noteId));
}

/** A PR's note while she reads it, first or again: shown as being worked on, never stored so. */
function preparing(note: Note, reviewer: ReviewerNow | null): Note {
    if (!reviewer || !isStoryNote(note.draft)) return note;
    return reviewer.isPreparing(note.draft.repository, note.draft.number) ? {...note, redrafting: true} : note;
}
