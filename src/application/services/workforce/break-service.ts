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
 * - `onBreakEnded` once a break ends: the scheduler catches up a missed time
 *   once, the paced polls catch up when overdue, and the workers' runners
 *   (#569) decide on one catch-up look with `needsCatchUp`.
 *
 * Nothing here acts before the office shows (`officeShown`): with no new job
 * hired `breakNow()` is always false, and battery changes behave as today.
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
    storedLastLooks,
} from '../../../domain/workforce/break';
import type {BreakModel, BreakState} from '../../../domain/workforce/break';
import type {JobId} from '../../../domain/workforce/catalogue';
import type {Clock, TimerHandle, Timers} from '../../ports/clock';
import type {Logger} from '../../ports/logger';
import type {SettingsService} from '../settings-service';

/** The settings key the workers' last looks are kept under: `{[worker]: epoch ms}`. */
export const WORKFORCE_LAST_LOOKS_KEY = 'workforce.lastLooks';

export interface BreakServiceDeps {
    /** Whether the office shows: any new job hired. Read on every change. */
    officeShown: () => boolean;
    settings: Pick<SettingsService, 'get' | 'set'>;
    clock: Clock;
    timers: Pick<Timers, 'setTimeout' | 'clearTimeout'>;
    log: Logger;
}

export class BreakService {
    private model: BreakModel = INITIAL_BREAK;
    private current: BreakState = NO_BREAK;
    private timer: TimerHandle | null = null;
    private readonly changed = new Set<(state: BreakState) => void>();
    private readonly ended = new Set<() => void>();

    constructor(private readonly deps: BreakServiceDeps) {}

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

    /** Who is hired may have changed: the office appearing on battery starts a break. */
    public officeChanged(): void {
        this.update(this.model);
    }

    // ── What the user says ──

    /** Give them a break until 08:00. Nothing before the office shows. */
    public startBreak(): void {
        if (!this.deps.officeShown()) return;
        this.deps.log.info('[workforce] break by hand');
        this.update(startByHand(this.model, this.deps.clock.now()));
    }

    /** Back to work: ends the break, and on battery keeps them working until plugged in or sleep. */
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
        this.model = settled(next, now);
        this.arm();
        const state = breakState(this.model, now, this.deps.officeShown());
        if (sameBreak(state, this.current)) return;
        const wasOn = this.current.on;
        this.current = state;
        this.deps.log.info(
            state.on ? `[workforce] on a break (${state.reason})` : '[workforce] break over, back to work',
        );
        for (const cb of [...this.changed]) cb(state);
        if (wasOn && !state.on) for (const cb of [...this.ended]) cb();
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
