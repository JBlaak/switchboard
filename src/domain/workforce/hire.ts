/**
 * Who is hired (#568, decisions #559 and #564).
 *
 * A manager is hired exactly when its own switch, as it stands today, is on;
 * nothing is migrated and nothing new is stored for it:
 *
 * - the Bug manager: a Bugsnag token with at least one project opted in;
 * - the Issue manager: at least one local project with Watch issues on;
 * - the Merge manager: always (it has no switch; it always stands on the
 *   empty screen and lands what it is handed);
 * - the Schedule manager: at least one schedule turned on.
 *
 * The new jobs are hired through the `workforce.hired` settings entry, a list
 * of job ids written only by hiring (#579). The office, the board and breaks
 * show only once one of them is (`officeShown`).
 */
import {MANAGER_JOBS, NEW_JOBS, isNewJob} from './catalogue';
import type {JobId, ManagerJob, NewJob} from './catalogue';

/** The settings key the new jobs' hires are stored under: a `NewJob[]`. */
export const WORKFORCE_HIRED_KEY = 'workforce.hired';

/** The managers' own switches as they stand. The Merge manager has none. */
export interface ManagerSwitches {
    readonly bug: boolean;
    readonly issue: boolean;
    readonly schedule: boolean;
}

export const ALL_SWITCHES_OFF: ManagerSwitches = {bug: false, issue: false, schedule: false};

/** The new jobs a stored `workforce.hired` value names, each once, unknown ones dropped. */
export function storedHires(value: unknown): NewJob[] {
    if (!Array.isArray(value)) return [];
    return NEW_JOBS.filter((job) => value.some((entry) => entry === job && isNewJob(entry)));
}

/** Whether a manager is hired: its switch is on, and the Merge manager always is. */
export function managerHired(job: ManagerJob, switches: ManagerSwitches): boolean {
    return job === 'merge' ? true : switches[job];
}

/** Every hired worker, managers first, in catalogue order. */
export function hiredJobs(switches: ManagerSwitches, stored: unknown): JobId[] {
    const hiredNew = storedHires(stored);
    return [...MANAGER_JOBS.filter((job) => managerHired(job, switches)), ...hiredNew];
}

/** Whether the office replaces the empty screen: any new job is hired. Managers alone never bring it. */
export function officeShown(hired: readonly JobId[]): boolean {
    return hired.some(isNewJob);
}

/** `stored` with `job` hired or let go, as the value to write back. */
export function withHire(stored: unknown, job: NewJob, hired: boolean): NewJob[] {
    const current = storedHires(stored);
    const next = hired ? [...current, job] : current.filter((entry) => entry !== job);
    return NEW_JOBS.filter((entry) => next.includes(entry));
}
