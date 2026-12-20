/**
 * The workforce's ledger (#569, decision #561): what each worker's runs cost,
 * and how that reads as a share of the subscription week.
 *
 * Every step a worker runs (a look, a draft, a work errand, one of Pa's
 * scheduled runs) leaves one entry with its list-price cost. The week's
 * percent per dollar is not published and differs per model, so it is
 * learned: from runs during which nothing else used the account (no other
 * run, no session working), the usage endpoint's all-models week read before
 * and after. Until enough such runs add up, use is shown in dollars,
 * "≈ learning". Pure: the store and the clock are the caller's.
 */
import type {JobId} from './catalogue';

/** The step an entry is for. `schedule` is one of Pa's scheduled runs. */
export type LedgerStep = 'look' | 'draft' | 'work' | 'schedule';

export interface LedgerEntry {
    readonly id: string;
    readonly worker: JobId;
    readonly step: LedgerStep;
    /** The model it mostly ran on, when known. */
    readonly model: string | null;
    /** List-price dollars. */
    readonly costUsd: number;
    /** Epoch ms. */
    readonly startedAt: number;
    readonly endedAt: number;
    readonly sessionId: string | null;
    /** The all-models week in percent before and after it, when read. */
    readonly weekBefore: number | null;
    readonly weekAfter: number | null;
    /** Nothing else used the account while it ran: its week delta is its own. */
    readonly quiet: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/** How much quiet spend the rate needs before percent is shown. */
export const LEARN_MIN_USD = 1;
/** How far back quiet runs teach the rate. */
export const LEARN_WINDOW_MS = 30 * DAY_MS;
/**
 * The shortest run that teaches the rate. The week is read through a cache
 * that is reused for a minute, so a shorter run's before and after can be the
 * same reading: a delta of 0 that would pull the rate down.
 */
export const LEARN_MIN_RUN_MS = 2 * 60_000;

/**
 * When the current subscription week began: a week before its reset, when
 * the reset is known and still ahead; otherwise the last seven days.
 */
export function weekStart(now: number, weekReset: number | null): number {
    if (weekReset !== null && weekReset > now && weekReset - now <= WEEK_MS) return weekReset - WEEK_MS;
    return now - WEEK_MS;
}

/** When the current week ends: its reset when known and ahead, else null. */
export function weekEnd(now: number, weekReset: number | null): number | null {
    return weekReset !== null && weekReset > now ? weekReset : null;
}

/** A worker's spend since `since`, in dollars. */
export function workerSpend(entries: readonly LedgerEntry[], worker: JobId, since: number): number {
    let sum = 0;
    for (const entry of entries) if (entry.worker === worker && entry.endedAt >= since) sum += entry.costUsd;
    return sum;
}

/** Every worker's spend since `since`, in dollars. */
export function workforceSpend(entries: readonly LedgerEntry[], since: number, exempt: readonly JobId[] = []): number {
    let sum = 0;
    for (const entry of entries) {
        if (entry.endedAt >= since && !exempt.includes(entry.worker)) sum += entry.costUsd;
    }
    return sum;
}

/** The learned conversion, or null while learning. */
export interface WeekRate {
    /** Percent of the all-models week per list-price dollar. */
    readonly percentPerUsd: number;
    /** How many quiet runs taught it. */
    readonly samples: number;
}

/**
 * The week's percent per dollar from quiet runs in the window: their week
 * deltas summed over their costs summed, so many small runs that each moved
 * the week by less than its resolution still add up. A run whose week went
 * down crossed a reset and teaches nothing, nor does one shorter than
 * `LEARN_MIN_RUN_MS`. Null until the quiet runs cost
 * `LEARN_MIN_USD` together and moved the week at all.
 */
export function learnedRate(entries: readonly LedgerEntry[], now: number): WeekRate | null {
    let usd = 0;
    let percent = 0;
    let samples = 0;
    for (const entry of entries) {
        if (!entry.quiet || entry.endedAt < now - LEARN_WINDOW_MS) continue;
        if (entry.weekBefore === null || entry.weekAfter === null || entry.costUsd <= 0) continue;
        if (entry.endedAt - entry.startedAt < LEARN_MIN_RUN_MS) continue;
        const delta = entry.weekAfter - entry.weekBefore;
        if (delta < 0) continue;
        usd += entry.costUsd;
        percent += delta;
        samples++;
    }
    if (usd < LEARN_MIN_USD || percent <= 0) return null;
    return {percentPerUsd: percent / usd, samples};
}

/** Spend as the user sees it: ≈ percent of the week once learned, dollars while learning. */
export type WeekUse =
    {readonly kind: 'percent'; readonly percent: number} | {readonly kind: 'dollars'; readonly usd: number};

export function weekUse(usd: number, rate: WeekRate | null): WeekUse {
    return rate ? {kind: 'percent', percent: usd * rate.percentPerUsd} : {kind: 'dollars', usd};
}

/** "≈ 3% of the week", "≈ $0.42 · learning". */
export function weekUseLabel(use: WeekUse): string {
    if (use.kind === 'percent') {
        const shown = use.percent < 1 && use.percent > 0 ? use.percent.toFixed(1) : String(Math.round(use.percent));
        return `≈ ${shown}% of the week`;
    }
    return `≈ $${use.usd.toFixed(2)} · learning`;
}
