/**
 * Shares and the workforce cap (#569, decision #561), as pure rules.
 *
 * Before each step a worker asks whether it may start. A free poll (GitHub,
 * Bugsnag, the task list) always may: it costs no model. A model step (a
 * look, a draft, work) stops when the worker's own use reached its share,
 * or the whole workforce's reached the cap (25% of the week by default),
 * until the week resets. A step already going is never stopped here. A
 * No-limit worker (the Merge manager) never stops; a manager still on its
 * `today` share spends as it does today, unmetered.
 *
 * Use is compared in ≈ percent of the week, so nothing is stopped while the
 * rate is still being learned: unknown never stops a run, as with the
 * Schedule manager's week cap.
 *
 * Pa's schedules each had a week cap (don't start past X% of the account's
 * week); once the office exists that becomes Pa's share. Until then the old
 * caps keep working exactly as before (`migratedScheduleShare`).
 */
import {jobSpec} from './catalogue';
import type {JobId, Share} from './catalogue';
import type {WeekUse} from './ledger';

/** Settings key: each worker's share, where it differs from its job's default. */
export const WORKFORCE_SHARES_KEY = 'workforce.shares';
/** Settings key: the workforce cap in percent of the week, or null for none. */
export const WORKFORCE_CAP_KEY = 'workforce.cap';
/** The workforce cap when nothing is set. */
export const DEFAULT_WORKFORCE_CAP = 25;
/** Pa's share when no schedule says what its cap was. */
export const DEFAULT_SCHEDULE_SHARE = 80;

/** What a worker is about to start. A `poll` costs no model and is never stopped. */
export type StepKind = 'poll' | 'look' | 'draft' | 'work';

/** Whether it may start: ok, or stopped by its share or the cap until the week resets (null: unknown). */
export type Gate = {readonly ok: true} | {readonly stop: 'share' | 'cap'; readonly until: number | null};

export const GATE_OK: Gate = {ok: true};

export interface GateInput {
    readonly step: StepKind;
    readonly share: Share;
    /** The worker's own use this week. */
    readonly used: WeekUse;
    /** Every metered worker's use this week together. */
    readonly workforceUsed: WeekUse;
    /** Percent, or null for no cap. */
    readonly cap: number | null;
    /** When the week resets, if known. */
    readonly until: number | null;
}

export function gate(input: GateInput): Gate {
    if (input.step === 'poll') return GATE_OK;
    if (input.share.kind !== 'percent') return GATE_OK;
    if (input.used.kind === 'percent' && input.used.percent >= input.share.percent) {
        return {stop: 'share', until: input.until};
    }
    if (input.cap !== null && input.workforceUsed.kind === 'percent' && input.workforceUsed.percent >= input.cap) {
        return {stop: 'cap', until: input.until};
    }
    return GATE_OK;
}

/** Whether a worker's spend counts towards the workforce cap: only workers on a percent share. */
export function metered(share: Share): boolean {
    return share.kind === 'percent';
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The desk tag of a stopped worker: "Out of share till Mon". */
export function outOfShareLabel(until: number | null): string {
    return until === null ? 'Out of share this week' : `Out of share till ${WEEKDAYS[new Date(until).getDay()]}`;
}

function isShare(value: unknown): value is Share {
    if (typeof value !== 'object' || value === null) return false;
    const v = value as Record<string, unknown>;
    if (v.kind === 'no-limit' || v.kind === 'today') return true;
    return v.kind === 'percent' && typeof v.percent === 'number' && v.percent > 0 && v.percent <= 100;
}

/** The shares stored in settings, the malformed ones left out. */
export function storedShares(value: unknown): Partial<Record<JobId, Share>> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const shares: Partial<Record<JobId, Share>> = {};
    for (const [job, share] of Object.entries(value as Record<string, unknown>)) {
        if (isShare(share)) shares[job as JobId] = share;
    }
    return shares;
}

/** The shares with one changed. */
export function withShare(stored: unknown, job: JobId, share: Share): Partial<Record<JobId, Share>> {
    return {...storedShares(stored), [job]: share};
}

/** The cap from settings: a percent in (0, 100], null for none, the default when unset or malformed. */
export function storedCap(value: unknown): number | null {
    if (value === null) return null;
    if (typeof value === 'number' && value > 0 && value <= 100) return value;
    if (value === 'none') return null;
    return DEFAULT_WORKFORCE_CAP;
}

/**
 * Pa's share from the week caps of the schedules that are on: the lowest
 * cap; No limit when every one has none; `DEFAULT_SCHEDULE_SHARE` with no
 * schedule on.
 */
export function migratedScheduleShare(weekCaps: readonly (number | null)[]): Share {
    const caps = weekCaps.filter((cap): cap is number => cap !== null && cap > 0);
    if (caps.length > 0) return {kind: 'percent', percent: Math.min(100, Math.min(...caps))};
    if (weekCaps.length > 0) return {kind: 'no-limit'};
    return {kind: 'percent', percent: DEFAULT_SCHEDULE_SHARE};
}

/** A worker's share: what is stored for it, else its job's default. */
export function shareOf(stored: Partial<Record<JobId, Share>>, job: JobId): Share {
    return stored[job] ?? jobSpec(job).defaultShare;
}
