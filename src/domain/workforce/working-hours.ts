/**
 * The user's working day (#562): which weekdays and which hours count when a
 * worker waits "2 working hours". It comes from the calendar's working hours
 * when a job can read them (the Secretary reads the calendar, #577), and is
 * weekdays 09:00–17:00 when none are known.
 *
 * Shared by the jobs: pure, local time of the Mac.
 */

export interface WorkingHours {
    /** The working weekdays, as `Date.getDay()` gives them: 0 is Sunday. */
    readonly days: readonly number[];
    /** Minutes after local midnight the working day starts. */
    readonly startMinute: number;
    /** Minutes after local midnight it ends; after `startMinute`. */
    readonly endMinute: number;
}

/** Monday to Friday, 09:00–17:00: when the calendar has no working hours. */
export const DEFAULT_WORKING_HOURS: WorkingHours = {days: [1, 2, 3, 4, 5], startMinute: 9 * 60, endMinute: 17 * 60};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Days counted back at most: a message older than this has waited long enough anyway. */
const MAX_DAYS = 60;

/** How many working milliseconds lie between `from` and `to` (epoch ms); 0 when `to` is not after `from`. */
export function workingMsBetween(from: number, to: number, hours: WorkingHours = DEFAULT_WORKING_HOURS): number {
    if (!(to > from) || hours.endMinute <= hours.startMinute || hours.days.length === 0) return 0;
    let total = 0;
    const day = new Date(from);
    day.setHours(0, 0, 0, 0);
    for (let i = 0; i <= MAX_DAYS && day.getTime() < to; i++) {
        if (hours.days.includes(day.getDay())) {
            const start = new Date(day);
            start.setHours(0, hours.startMinute, 0, 0);
            const end = new Date(day);
            end.setHours(0, hours.endMinute, 0, 0);
            const overlap = Math.min(end.getTime(), to) - Math.max(start.getTime(), from);
            if (overlap > 0) total += overlap;
        }
        day.setDate(day.getDate() + 1);
    }
    return total;
}

/** Whether something waiting since `since` has waited at least `waitHours` working hours at `now`. */
export function waitedWorkingHours(
    since: number,
    now: number,
    waitHours: number,
    hours: WorkingHours = DEFAULT_WORKING_HOURS,
): boolean {
    return workingMsBetween(since, now, hours) >= waitHours * HOUR;
}
