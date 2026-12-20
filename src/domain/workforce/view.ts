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
import {NO_BREAK} from './break';
import {jobSpec} from './catalogue';
import {officeShown} from './hire';
import {doneToday, notesForYou} from './notes';
import type {BreakState} from './break';
import type {JobId} from './catalogue';
import type {Note} from './notes';

export interface WorkerView {
    readonly job: JobId;
    readonly name: string;
    readonly title: string;
    readonly manager: boolean;
    /** One line for its desk and the office: "2 notes for you", "Redrafting a note", "Nothing for you". */
    readonly status: string;
}

export interface WorkforceView {
    /** The hired workers, managers first. */
    readonly workers: readonly WorkerView[];
    /** Notes for you from hired workers, newest first. */
    readonly forYou: readonly Note[];
    /** Answered since local midnight, newest first. */
    readonly doneToday: readonly Note[];
    readonly officeShown: boolean;
    /** How many notes are for you: the sidebar Workforce line's number. */
    readonly notesCount: number;
    /** Sessions a worker runs: never in the session list until taken over. */
    readonly workerSessions: readonly string[];
    /** The break (#570): on, why (battery or by hand) and until when; never on before the office shows. */
    readonly break: BreakState;
}

export const EMPTY_WORKFORCE_VIEW: WorkforceView = {
    workers: [],
    forYou: [],
    doneToday: [],
    officeShown: false,
    notesCount: 0,
    workerSessions: [],
    break: NO_BREAK,
};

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
): WorkforceView {
    const onBoard = notes.filter((note) => hired.includes(note.worker));
    const forYou = notesForYou(onBoard);
    return {
        workers: hired.map((job) => {
            const spec = jobSpec(job);
            return {
                job,
                name: spec.name,
                title: spec.title,
                manager: spec.manager,
                status: workerStatus(forYou.filter((note) => note.worker === job)),
            };
        }),
        forYou,
        doneToday: doneToday(onBoard, now),
        officeShown: officeShown(hired),
        notesCount: forYou.length,
        workerSessions: [...workerSessions].sort(),
        break: breakState,
    };
}
