/**
 * The background polls' pace, by power source and attention (`poll-pace`).
 *
 * Each polling service is handed `timers(name)`: a Timers whose
 * `setInterval` is paced. A paced interval is a chain of timeouts measured
 * from its last run, so when the conditions change it is simply rescheduled
 * from there — slower on battery once the window is left, and back to its own
 * pace the moment the window is watched again, running at once if that pace
 * says it is already due. `setTimeout` is the host's, untouched.
 *
 * Attention is the other half: focusing the window, opening a screen or
 * switching to a session runs the polls behind what shows now, unless one ran
 * within its `attentionGap`. A refresh counts as the interval's run, so
 * the next tick is a full interval later.
 *
 * A workforce break (#570) stops every poll but the exempt ones
 * (`pausedOnBreak`), attention included; when it ends each is rescheduled
 * from its last run, so one whose interval passed during the break runs
 * once at once, and the others carry on.
 *
 * The services barely know: they still call `setInterval` and `poll`. Only
 * attention needs their names, and a poller with a refresh of its own (the
 * Merging host, which may reconnect to its VM instead) says so through
 * `refreshWith`.
 */
import {
    NOTHING_ON_SCREEN,
    attentionGap,
    pausedOnBreak,
    pollInterval,
    pollersOnFocus,
    pollersOnScreen,
    sameScreen,
} from '../../domain/power/poll-pace';
import type {OnScreen, PollConditions, PollerName} from '../../domain/power/poll-pace';
import type {Clock, TimerHandle, Timers} from '../ports/clock';

export interface PollPacerDeps {
    timers: Timers;
    clock: Clock;
}

/** One paced interval: also the handle `setInterval` answers. */
interface PacedPoll {
    readonly name: PollerName;
    readonly fn: () => void;
    readonly baseMs: number;
    /** When it last ran; when it was set, until it first does (the services poll as they start). */
    lastRun: number;
    timer: TimerHandle | null;
}

export class PollPacer {
    private readonly polls = new Set<PacedPoll>();
    private readonly actions = new Map<PollerName, () => void>();
    /** Mains and watched until told otherwise: today's pace. */
    private current: PollConditions = {onBattery: false, watched: true, onBreak: false, onVacation: false};
    private onScreen: OnScreen = NOTHING_ON_SCREEN;

    constructor(private readonly deps: PollPacerDeps) {}

    /** A Timers for one poller: its intervals are paced and refreshed under `name`. */
    public timers(name: PollerName): Timers {
        const {timers} = this.deps;
        return {
            setTimeout: (fn, ms) => timers.setTimeout(fn, ms),
            clearTimeout: (handle) => timers.clearTimeout(handle),
            setInterval: (fn, ms) => {
                const poll: PacedPoll = {name, fn, baseMs: Math.max(1, ms), lastRun: this.now(), timer: null};
                this.polls.add(poll);
                this.schedule(poll);
                return poll;
            },
            clearInterval: (handle) => {
                const poll = handle as PacedPoll | null | undefined;
                if (!poll || !this.polls.has(poll)) return;
                timers.clearTimeout(poll.timer);
                poll.timer = null;
                this.polls.delete(poll);
            },
        };
    }

    public conditions(): PollConditions {
        return this.current;
    }

    /** The Mac went on battery, or back on mains power. */
    public powerChanged(onBattery: boolean): void {
        this.change({...this.current, onBattery});
    }

    /** The main window became watched (focused, shown, not minimised), or stopped being. */
    public windowWatched(watched: boolean): void {
        this.change({...this.current, watched});
    }

    /** The workforce went on a break (`onVacation`: a vacation), or came back from one (#570). */
    public breakChanged(onBreak: boolean, onVacation = false): void {
        this.change({...this.current, onBreak, onVacation});
    }

    /** Refresh `name` with this rather than by running its intervals now. */
    public refreshWith(name: PollerName, action: () => void): void {
        this.actions.set(name, action);
    }

    /** The window got focus: the sidebar's polls and the screen's catch up. */
    public windowFocused(): void {
        this.attend(pollersOnFocus(this.onScreen));
    }

    /** The renderer shows another screen, or another session: what it shows catches up. */
    public screenShown(onScreen: OnScreen): void {
        if (sameScreen(onScreen, this.onScreen)) return;
        this.onScreen = onScreen;
        this.attend(pollersOnScreen(onScreen));
    }

    /** Refresh each of these pollers now, as `refresh` does. */
    public attend(names: readonly PollerName[]): void {
        for (const name of names) this.refresh(name);
    }

    /**
     * Run a poller now, for attention: not when it is not polling (stopped, or
     * never started, as under the end-to-end suite), not on a break that stops
     * it, and not when it ran within the gap. Answers whether it ran.
     */
    public refresh(name: PollerName): boolean {
        if (pausedOnBreak(name, this.current)) return false;
        const polls = [...this.polls].filter((poll) => poll.name === name);
        if (polls.length === 0) return false;
        const now = this.now();
        if (polls.some((poll) => now - poll.lastRun < attentionGap(name))) return false;
        const action = this.actions.get(name);
        if (!action) {
            for (const poll of polls) this.run(poll);
            return true;
        }
        for (const poll of polls) {
            poll.lastRun = now;
            this.schedule(poll);
        }
        action();
        return true;
    }

    private change(next: PollConditions): void {
        const same =
            next.onBattery === this.current.onBattery &&
            next.watched === this.current.watched &&
            next.onBreak === this.current.onBreak &&
            next.onVacation === this.current.onVacation;
        if (same) return;
        this.current = next;
        for (const poll of [...this.polls]) this.schedule(poll);
    }

    /** Set the poll's next run from its last; one already due runs now. None on a break that stops it. */
    private schedule(poll: PacedPoll): void {
        this.deps.timers.clearTimeout(poll.timer);
        poll.timer = null;
        if (pausedOnBreak(poll.name, this.current)) return;
        const due = poll.lastRun + pollInterval(poll.baseMs, this.current) - this.now();
        if (due <= 0) {
            this.run(poll);
            return;
        }
        poll.timer = this.deps.timers.setTimeout(() => {
            poll.timer = null;
            this.run(poll);
        }, due);
    }

    /** Scheduled before the call, so a poll that clears itself stays cleared. */
    private run(poll: PacedPoll): void {
        if (!this.polls.has(poll)) return;
        poll.lastRun = this.now();
        this.schedule(poll);
        poll.fn();
    }

    private now(): number {
        return this.deps.clock.now();
    }
}
