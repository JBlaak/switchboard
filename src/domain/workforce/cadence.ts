/**
 * How often each new job looks at its sources (#567), and what a tick of the
 * worker loop does with that (#575–#578): pure, so the loop can be tested
 * without timers.
 *
 * A worker looks when it never looked, or its last look is at least its
 * cadence ago. A candidate is drafted only when no note of the worker's,
 * waiting or answered, already carries its source at the same version, so a
 * look that finds the same thread again does not draft it twice, and one
 * the user said no to, took over or dismissed stays answered until its
 * source moves on.
 */
import type {NewJob} from './catalogue';
import type {Note, SourceRef} from './notes';

const MINUTE = 60_000;

/** Each new job's time between looks. */
export const JOB_CADENCE_MS: Readonly<Record<NewJob, number>> = {
    reviewer: 10 * MINUTE,
    correspondent: 30 * MINUTE,
    secretary: 30 * MINUTE,
    runner: 60 * MINUTE,
};

/** How often the worker loop wakes to see who is due. */
export const WORKER_LOOP_TICK_MS = MINUTE;

/** At most this many drafts per worker per look, so one look cannot spend a share at once. */
export const DRAFTS_PER_LOOK = 2;

/** Whether a worker whose last look was at `lastLook` is due at `now`. */
export function lookDue(lastLook: number | null, cadenceMs: number, now: number): boolean {
    return lastLook === null || now - lastLook >= cadenceMs;
}

/** Whether one of these notes, in any state, already carries this source at this version. */
export function alreadyHad(source: SourceRef, notes: readonly Note[]): boolean {
    return notes.some(
        (note) => note.source?.key === source.key && (note.source.version ?? null) === (source.version ?? null),
    );
}
