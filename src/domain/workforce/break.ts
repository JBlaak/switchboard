/**
 * Breaks (#570, decisions #556 and #561): when the workers stop starting new
 * work.
 *
 * - **On battery** always starts a break, even with the office in view.
 * - **Back to work** overrides it until the Mac is plugged in or sleeps, and
 *   ends a break by hand.
 * - **Give them a break** by hand lasts until 08:00 the next morning, or
 *   Back to work.
 * - **Vacation** has no end of its own: it lasts, over restarts too, until the
 *   user brings them back. The hires leave the office; only Pax, the Merge
 *   manager, stays in with Patch. It outranks the other two.
 *
 * A break only exists once the office does (`officeShown`): before any new
 * job is hired, battery changes behave exactly as they always did. The model
 * keeps following power and sleep all the same, so the office that appears
 * on battery starts on a break.
 *
 * During a break nothing new starts; steps already running finish. The Merge
 * manager's lane and its fix errands keep going (`poll-pace`'s exemptions).
 */

/** The hour, local time, a break by hand ends at. */
export const BREAK_ENDS_AT_HOUR = 8;

export type BreakReason = 'battery' | 'by-hand' | 'vacation';

/** The inputs a break follows, as they stand. */
export interface BreakModel {
    /** Drawing from the battery, not mains power. */
    readonly onBattery: boolean;
    /** When a break by hand ends; null with none. */
    readonly byHandUntil: number | null;
    /** Back to work on battery: lasts until plugged in or the Mac sleeps. */
    readonly backToWork: boolean;
    /** On vacation, until they are brought back. */
    readonly vacation: boolean;
}

/** Whether there is a break, why, and until when (null: until something changes). */
export interface BreakState {
    readonly on: boolean;
    readonly reason: BreakReason | null;
    readonly until: number | null;
}

export const NO_BREAK: BreakState = {on: false, reason: null, until: null};

/** On mains, no break by hand, no override: today's state. */
export const INITIAL_BREAK: BreakModel = {
    onBattery: false,
    byHandUntil: null,
    backToWork: false,
    vacation: false,
};

/** The next 08:00 local time strictly after `now`: today's before eight, tomorrow's after. */
export function nextMorning(now: number, hour = BREAK_ENDS_AT_HOUR): number {
    const at = new Date(now);
    at.setHours(hour, 0, 0, 0);
    if (at.getTime() <= now) at.setDate(at.getDate() + 1);
    return at.getTime();
}

/** The Mac went on battery, or was plugged in. Plugging in ends Back to work. */
export function powerChanged(model: BreakModel, onBattery: boolean): BreakModel {
    if (model.onBattery === onBattery) return model;
    return {...model, onBattery, backToWork: onBattery ? model.backToWork : false};
}

/** The Mac went to sleep: Back to work ends. A break by hand keeps its end. */
export function slept(model: BreakModel): BreakModel {
    return model.backToWork ? {...model, backToWork: false} : model;
}

/** Give them a break: until the next 08:00, whatever Back to work said. */
export function startByHand(model: BreakModel, now: number): BreakModel {
    return {...model, byHandUntil: nextMorning(now), backToWork: false};
}

/** Send them on vacation: no end; a break by hand is over with it. */
export function startVacation(model: BreakModel): BreakModel {
    return {...model, byHandUntil: null, backToWork: false, vacation: true};
}

/** Back to work: ends a vacation or a break by hand, and on battery keeps them working until plugged in or sleep. */
export function backToWork(model: BreakModel): BreakModel {
    return {...model, byHandUntil: null, backToWork: model.onBattery, vacation: false};
}

/** The model with a break by hand that ended by `now` forgotten. */
export function settled(model: BreakModel, now: number): BreakModel {
    return model.byHandUntil !== null && model.byHandUntil <= now ? {...model, byHandUntil: null} : model;
}

/** The break as it stands at `now`: none before the office shows. Vacation outranks by hand, which outranks battery. */
export function breakState(model: BreakModel, now: number, officeShown: boolean): BreakState {
    if (!officeShown) return NO_BREAK;
    if (model.vacation) return {on: true, reason: 'vacation', until: null};
    if (model.byHandUntil !== null && model.byHandUntil > now) {
        return {on: true, reason: 'by-hand', until: model.byHandUntil};
    }
    if (model.onBattery && !model.backToWork) return {on: true, reason: 'battery', until: null};
    return NO_BREAK;
}

export function sameBreak(a: BreakState, b: BreakState): boolean {
    return a.on === b.on && a.reason === b.reason && a.until === b.until;
}

/**
 * Whether a worker's look is overdue after a break: it never looked, or its
 * last look is at least its usual interval ago. A break shorter than that
 * owes no catch-up: the worker carries on at its own pace.
 */
export function needsCatchUp(lastLookAt: number | null, usualIntervalMs: number, now: number): boolean {
    if (lastLookAt === null) return true;
    return now - lastLookAt >= usualIntervalMs;
}

/** Stored last looks (`workforce.lastLooks`), with anything that is not a time dropped. */
export function storedLastLooks(value: unknown): Record<string, number> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const looks: Record<string, number> = {};
    for (const [worker, at] of Object.entries(value as Record<string, unknown>)) {
        if (typeof at === 'number' && Number.isFinite(at)) looks[worker] = at;
    }
    return looks;
}
