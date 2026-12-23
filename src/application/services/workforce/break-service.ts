/**
 * The workforce's breaks (#570): the one place that knows whether the
 * workers are on a break, told by the power source, sleep and the user.
 *
 * The rules are `domain/workforce/break`; this keeps the model, ends a break
 * by hand at 08:00 on a timer (and on wake, should the timer have slept
 * through it), and tells whoever listens:
 *
 * - `onChanged` with every new state: the poll pacer, the scheduler's guard
 *   and the `workforce` view follow it;
 * - `onVacationEnded` once they come back from vacation: every hire starts
 *   its work again at once, whatever its cadence says;
 * - `onBreakEnded` once a break ends, a vacation included: the scheduler catches up a missed time
 *   once, the paced polls catch up when overdue, and the workers' runners
 *   (#569) decide on one catch-up look with `needsCatchUp`.
 *
 * Nothing here acts before the office shows (`officeShown`): with no new job
 * hired `breakNow()` is always false, and battery changes behave as today.
 *
 * A vacation is kept in settings (`workforce.vacation`), so they are still
 * away after a restart; it goes when the last new job is let go.
 *
 * Runners ask `breakNow()` before starting a look, a draft or a run, and
 * record each look with `lookedAt`. The last looks are kept in settings
 * (`workforce.lastLooks`), so a break across a restart still owes one look,
 * not one per poll.
 */
import {
    INITIAL_BREAK,
    NO_BREAK,
    backToWork,
    breakState,
    needsCatchUp,
    powerChanged,
    sameBreak,
    settled,
    slept,
    startByHand,
    startVacation,
    storedLastLooks,
} from '../../../domain/workforce/break';
import type {BreakModel, BreakState} from '../../../domain/workforce/break';
import type {JobId} from '../../../domain/workforce/catalogue';
import type {Clock, TimerHandle, Timers} from '../../ports/clock';
import type {Logger} from '../../ports/logger';
import type {SettingsService} from '../settings-service';

/** The settings key the workers' last looks are kept under: `{[worker]: epoch ms}`. */
export const WORKFORCE_LAST_LOOKS_KEY = 'workforce.lastLooks';

/** The settings key a vacation is kept under: `true` while they are away. */
export const WORKFORCE_VACATION_KEY = 'workforce.vacation';

export interface BreakServiceDeps {
    /** Whether the office shows: any new job hired. Read on every change. */
    officeShown: () => boolean;
    settings: Pick<SettingsService, 'get' | 'set'>;
    clock: Clock;
    timers: Pick<Timers, 'setTimeout' | 'clearTimeout'>;
    log: Logger;
}

export class BreakService {
    private model: BreakModel;
    private current: BreakState = NO_BREAK;
    private timer: TimerHandle | null = null;
    private readonly changed = new Set<(state: BreakState) => void>();
    private readonly ended = new Set<() => void>();
    private readonly vacationEnded = new Set<() => void>();

    /** `officeShown` is not asked yet: the first thing told (`officeChanged`) starts a kept vacation. */
    constructor(private readonly deps: BreakServiceDeps) {
        this.model = {...INITIAL_BREAK, vacation: deps.settings.get(WORKFORCE_VACATION_KEY) === true};
    }

    // ── Reading ──

    /** The break as it stands: off before the office shows. */
    public state(): BreakState {
        return this.current;
    }

    /** Whether nothing new may start now. Runners ask before each look, draft or run. */
    public breakNow(): boolean {
        return this.current.on;
    }

    // ── What happens to the Mac ──

    /** On battery, or plugged in. Plugging in ends Back to work. */
    public powerChanged(onBattery: boolean): void {
        this.update(powerChanged(this.model, onBattery));
    }

    /** The Mac goes to sleep: Back to work ends. */
    public slept(): void {
        this.update(slept(this.model));
    }

    /** The Mac woke: a break by hand that ended while it slept ends now. */
    public woke(): void {
        this.update(this.model);
    }

    /** Who is hired may have changed: the office appearing on battery starts a break, one going ends a vacation. */
    public officeChanged(): void {
        const gone = this.model.vacation && !this.deps.officeShown();
        this.update(gone ? {...this.model, vacation: false} : this.model);
    }

    // ── What the user says ──

    /** Give them a break until 08:00. Nothing before the office shows, or while they are on vacation. */
    public startBreak(): void {
        if (!this.deps.officeShown() || this.model.vacation) return;
        this.deps.log.info('[workforce] break by hand');
        this.update(startByHand(this.model, this.deps.clock.now()));
    }

    /** Send them on vacation until they are brought back. Nothing before the office shows. */
    public startVacation(): void {
        if (!this.deps.officeShown()) return;
        this.deps.log.info('[workforce] on vacation');
        this.update(startVacation(this.model));
    }

    /** Back to work: ends the break or the vacation, and on battery keeps them working until plugged in or sleep. */
    public backToWork(): void {
        if (!this.deps.officeShown()) return;
        this.deps.log.info('[workforce] back to work');
        this.update(backToWork(this.model));
    }

    // ── Listening ──

    /** Every new break state. Answers the unsubscribe. */
    public onChanged(cb: (state: BreakState) => void): () => void {
        this.changed.add(cb);
        return () => this.changed.delete(cb);
    }

    /** A break ended. Answers the unsubscribe. */
    public onBreakEnded(cb: () => void): () => void {
        this.ended.add(cb);
        return () => this.ended.delete(cb);
    }

    /** They came back from vacation. Answers the unsubscribe. */
    public onVacationEnded(cb: () => void): () => void {
        this.vacationEnded.add(cb);
        return () => this.vacationEnded.delete(cb);
    }

    // ── Last looks ──

    /** A worker looked (now, or at `at`). */
    public lookedAt(worker: JobId, at: number = this.deps.clock.now()): void {
        const looks = this.lastLooks();
        looks[worker] = at;
        this.deps.settings.set(WORKFORCE_LAST_LOOKS_KEY, looks);
    }

    /** When a worker last looked; null when it never did. */
    public lastLook(worker: JobId): number | null {
        return this.lastLooks()[worker] ?? null;
    }

    /** After a break: whether a worker owes one look, its last being at least its usual interval ago. */
    public needsCatchUp(worker: JobId, usualIntervalMs: number): boolean {
        return needsCatchUp(this.lastLook(worker), usualIntervalMs, this.deps.clock.now());
    }

    // ── Inside ──

    private lastLooks(): Record<string, number> {
        return storedLastLooks(this.deps.settings.get(WORKFORCE_LAST_LOOKS_KEY));
    }

    private update(next: BreakModel): void {
        const now = this.deps.clock.now();
        const wasAway = this.model.vacation;
        this.model = settled(next, now);
        if (this.model.vacation !== wasAway) this.deps.settings.set(WORKFORCE_VACATION_KEY, this.model.vacation);
        this.arm();
        const state = breakState(this.model, now, this.deps.officeShown());
        if (sameBreak(state, this.current)) return;
        const wasOn = this.current.on;
        const wasOnVacation = this.current.reason === 'vacation';
        this.current = state;
        this.deps.log.info(
            state.on ? `[workforce] on a break (${state.reason})` : '[workforce] break over, back to work',
        );
        for (const cb of [...this.changed]) cb(state);
        if (!wasOn || state.on) return;
        for (const cb of [...this.ended]) cb();
        if (wasOnVacation) for (const cb of [...this.vacationEnded]) cb();
    }

    /** A timer for the end of a break by hand; none without one. */
    private arm(): void {
        const {timers, clock} = this.deps;
        timers.clearTimeout(this.timer);
        this.timer = null;
        const until = this.model.byHandUntil;
        if (until === null) return;
        this.timer = timers.setTimeout(
            () => {
                this.timer = null;
                this.update(this.model);
            },
            Math.max(0, until - clock.now()),
        );
    }
}
