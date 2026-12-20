/**
 * The workforce's budget (#569): each worker's share of the week, the
 * workforce cap, and the ledger they are measured against.
 *
 * - `canStart(worker, step)` before every step: ok, or stopped by the
 *   worker's share or the cap until the week resets. Free polls always may;
 *   No-limit workers and managers on their `today` share always may.
 * - `record` puts a step's cost in the ledger as it ends.
 * - `week(worker)` is what its desk shows: share, use (≈ percent once the
 *   rate is learned, dollars until then) and whether it is out of share.
 *
 * Pa's share: until the office exists, Pa keeps its `today` share and each
 * schedule file's own week cap gates its runs, as before. Once a new job is
 * hired, the first look at Pa's share turns the schedules' caps into one
 * (`migratedScheduleShare`) and stores it; from then on the share and the
 * cap gate Pa's scheduled runs (`scheduleCheck`).
 *
 * The all-models week is read through the usage endpoint, reused for a
 * minute (the endpoint is rate limited). Unknown never stops anything.
 */
import {
    DEFAULT_WORKFORCE_CAP,
    GATE_OK,
    WORKFORCE_CAP_KEY,
    WORKFORCE_SHARES_KEY,
    gate,
    metered,
    migratedScheduleShare,
    outOfShareLabel,
    shareOf,
    storedCap,
    storedShares,
    withShare,
} from '../../../domain/workforce/budget';
import type {Gate, StepKind} from '../../../domain/workforce/budget';
import {JOBS} from '../../../domain/workforce/catalogue';
import type {JobId, Share} from '../../../domain/workforce/catalogue';
import {officeShown} from '../../../domain/workforce/hire';
import {LEARN_WINDOW_MS, learnedRate, weekStart, weekUse} from '../../../domain/workforce/ledger';
import type {LedgerEntry, WeekRate, WeekUse} from '../../../domain/workforce/ledger';
import type {UsageService} from '../../ports/claude-cli';
import type {Clock} from '../../ports/clock';
import type {IdGenerator} from '../../ports/ids';
import type {Logger} from '../../ports/logger';
import type {WorkerLedger} from '../../ports/worker-ledger';
import type {SettingsService} from '../settings-service';

/** How long a reading of the week is reused. */
const WEEK_READING_MS = 60_000;

export interface WorkforceBudgetDeps {
    ledger: WorkerLedger;
    settings: Pick<SettingsService, 'get' | 'set'>;
    /** The usage endpoint, for the week and its reset. Absent, both are unknown. */
    usage?: Pick<UsageService, 'fetch'>;
    clock: Clock;
    ids: IdGenerator;
    log: Logger;
    /** Who is hired now. */
    hired: () => readonly JobId[];
    /** The week caps of the schedules that are on, for Pa's share. */
    scheduleWeekCaps: () => readonly (number | null)[];
    /** Something a desk shows changed (a step's cost, a share). */
    changed?: () => void;
}

/** The all-models week as last read. */
export interface WeekReading {
    /** Percent, or null when unknown. */
    readonly percent: number | null;
    /** Epoch ms of the week's reset, when known. */
    readonly reset: number | null;
}

/** A worker's week, for its desk and the office. */
export interface WorkerWeek {
    readonly share: Share;
    /** Its spend this week: ≈ percent once learned, dollars while learning. */
    readonly used: WeekUse;
    /** Why it may not start a model step now, or null. */
    readonly outOfShare: 'share' | 'cap' | null;
    /** Till when, when known: the week's reset. */
    readonly outOfShareUntil: number | null;
}

/** A step's cost as it ended, for the ledger. */
export type LedgerInput = Omit<LedgerEntry, 'id'> & {readonly id?: string};

export class WorkforceBudget {
    private reading: {at: number; value: Promise<WeekReading>} | null = null;
    private last: WeekReading = {percent: null, reset: null};

    constructor(private readonly deps: WorkforceBudgetDeps) {}

    // ── Shares and the cap ──

    /** A worker's share; Pa's is migrated from the schedules' week caps once the office exists. */
    public shareOf(worker: JobId): Share {
        const stored = storedShares(this.deps.settings.get(WORKFORCE_SHARES_KEY));
        if (worker === 'schedule' && !stored.schedule && officeShown(this.deps.hired())) {
            const share = migratedScheduleShare(this.deps.scheduleWeekCaps());
            this.deps.settings.set(WORKFORCE_SHARES_KEY, withShare(stored, 'schedule', share));
            this.deps.log.info(`[workforce] Pa's schedule week caps became its share: ${JSON.stringify(share)}`);
            return share;
        }
        return shareOf(stored, worker);
    }

    public setShare(worker: JobId, share: Share): void {
        this.deps.settings.set(
            WORKFORCE_SHARES_KEY,
            withShare(this.deps.settings.get(WORKFORCE_SHARES_KEY), worker, share),
        );
        this.changed();
    }

    /** The workforce cap in percent of the week; null for none. */
    public cap(): number | null {
        const stored = this.deps.settings.get(WORKFORCE_CAP_KEY);
        return stored === null || stored === undefined ? DEFAULT_WORKFORCE_CAP : storedCap(stored);
    }

    public setCap(cap: number | null): void {
        this.deps.settings.set(WORKFORCE_CAP_KEY, cap === null ? 'none' : cap);
        this.changed();
    }

    /** Whether Pa's share, not each schedule file's week cap, gates its scheduled runs. */
    public scheduleShareApplies(): boolean {
        return this.shareOf('schedule').kind !== 'today';
    }

    /** Why one of Pa's scheduled runs must not start, or null: the Schedule manager's `budgetGate`. */
    public async scheduleCheck(): Promise<string | null> {
        const result = await this.canStart('schedule', 'draft');
        if ('ok' in result) return null;
        const why = result.stop === 'share' ? "Pa's share of the week is used" : 'the workforce cap is reached';
        return `${why}: ${outOfShareLabel(result.until).replace(/^Out/, 'out')}`;
    }

    // ── Gates ──

    /** Whether `worker` may start `step` now. */
    public async canStart(worker: JobId, step: StepKind): Promise<Gate> {
        if (step === 'poll') return GATE_OK;
        const share = this.shareOf(worker);
        if (share.kind !== 'percent') return GATE_OK;
        await this.readWeek();
        return this.gateNow(worker, share, step);
    }

    // ── The ledger ──

    /** Put a step's cost in the ledger. */
    public record(input: LedgerInput): LedgerEntry {
        const entry: LedgerEntry = {...input, id: input.id ?? this.deps.ids.newId()};
        try {
            this.deps.ledger.record(entry);
        } catch (err) {
            this.deps.log.error('[workforce] could not record a step in the ledger:', (err as Error).message);
        }
        this.changed();
        return entry;
    }

    /** A worker's week as it stands, from the last reading of the week. */
    public week(worker: JobId): WorkerWeek {
        const share = this.shareOf(worker);
        const now = this.deps.clock.now();
        const entries = this.entries(now);
        const rate = learnedRate(entries, now);
        const used = weekUse(this.spend(entries, now, worker), rate);
        const result = share.kind === 'percent' ? this.gateWith(entries, rate, worker, share, 'look') : GATE_OK;
        return {
            share,
            used,
            outOfShare: 'stop' in result ? result.stop : null,
            outOfShareUntil: 'stop' in result ? result.until : null,
        };
    }

    /**
     * What is left of a worker's share this week in list-price dollars, for a
     * run's `--max-budget-usd`; null when unlimited or not yet learned.
     */
    public remainingUsd(worker: JobId): number | null {
        const share = this.shareOf(worker);
        if (share.kind !== 'percent') return null;
        const now = this.deps.clock.now();
        const entries = this.entries(now);
        const rate = learnedRate(entries, now);
        if (!rate) return null;
        const left = share.percent / rate.percentPerUsd - this.spend(entries, now, worker);
        return Math.max(0, left);
    }

    /**
     * The all-models week, reused for a minute; unknown on an error or a rate
     * limit. Never rejects.
     */
    public readWeek(): Promise<WeekReading> {
        const {usage, clock} = this.deps;
        if (!usage) return Promise.resolve(this.last);
        const now = clock.now();
        if (this.reading && now - this.reading.at < WEEK_READING_MS) return this.reading.value;
        const value = usage.fetch().then(
            (read): WeekReading => {
                if (read._error || read._rateLimited || typeof read.weekAll !== 'number') return this.last;
                const reset = read.weekAllReset ? Date.parse(read.weekAllReset) : NaN;
                this.last = {percent: read.weekAll, reset: Number.isFinite(reset) ? reset : null};
                return this.last;
            },
            () => this.last,
        );
        this.reading = {at: now, value};
        return value;
    }

    // ── Inside ──

    private gateNow(worker: JobId, share: Share, step: StepKind): Gate {
        const now = this.deps.clock.now();
        const entries = this.entries(now);
        return this.gateWith(entries, learnedRate(entries, now), worker, share, step);
    }

    private gateWith(
        entries: readonly LedgerEntry[],
        rate: WeekRate | null,
        worker: JobId,
        share: Share,
        step: StepKind,
    ): Gate {
        const now = this.deps.clock.now();
        const workforce = JOBS.filter((job) => metered(this.shareOf(job))).reduce(
            (sum, job) => sum + this.spend(entries, now, job),
            0,
        );
        return gate({
            step,
            share,
            used: weekUse(this.spend(entries, now, worker), rate),
            workforceUsed: weekUse(workforce, rate),
            cap: this.cap(),
            until: this.last.reset !== null && this.last.reset > now ? this.last.reset : null,
        });
    }

    private spend(entries: readonly LedgerEntry[], now: number, worker: JobId): number {
        const since = weekStart(now, this.last.reset);
        let sum = 0;
        for (const entry of entries) if (entry.worker === worker && entry.endedAt >= since) sum += entry.costUsd;
        return sum;
    }

    /** The entries the week and the rate need: the learning window, which covers the week. */
    private entries(now: number): LedgerEntry[] {
        try {
            return this.deps.ledger.since(Math.min(now - LEARN_WINDOW_MS, weekStart(now, this.last.reset)));
        } catch (err) {
            this.deps.log.error('[workforce] could not read the ledger:', (err as Error).message);
            return [];
        }
    }

    private changed(): void {
        try {
            this.deps.changed?.();
        } catch (err) {
            this.deps.log.error('[workforce] a budget listener failed:', (err as Error).message);
        }
    }
}
