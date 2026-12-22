/** The workforce's ledger, rate learning, gates and the budget service (#569); fake clock, memory ledger. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {WorkerLedger} from '../src/application/ports/worker-ledger';
import {WorkforceBudget} from '../src/application/services/workforce/workforce-budget';
import {
    WORKFORCE_CAP_KEY,
    WORKFORCE_SHARES_KEY,
    gate,
    migratedScheduleShare,
    outOfShareLabel,
    storedCap,
    storedShares,
} from '../src/domain/workforce/budget';
import {NO_BREAK} from '../src/domain/workforce/break';
import type {JobId} from '../src/domain/workforce/catalogue';
import {WORKFORCE_HIRED_KEY} from '../src/domain/workforce/hire';
import {
    LEARN_MIN_RUN_MS,
    learnedRate,
    weekStart,
    weekUse,
    weekUseLabel,
    workerSpend,
} from '../src/domain/workforce/ledger';
import type {LedgerEntry} from '../src/domain/workforce/ledger';
import type {Usage} from '../src/domain/usage/usage';
import {workforceView} from '../src/domain/workforce/view';
import type {WorkerWeekView} from '../src/domain/workforce/view';
import {silentLog} from './support/fakes';
import {memorySettings} from './support/workforce';

const DAY = 24 * 60 * 60 * 1000;
/** A Wednesday noon. */
const NOW = new Date(2026, 11, 16, 12, 0, 0).getTime();
/** The week resets next Monday 09:00. */
const RESET = new Date(2026, 11, 21, 9, 0, 0).getTime();

let seq = 0;
function entry(extra: Partial<LedgerEntry> = {}): LedgerEntry {
    return {
        id: `e${++seq}`,
        worker: 'reviewer',
        step: 'draft',
        model: 'sonnet',
        costUsd: 1,
        startedAt: NOW - 10 * 60_000,
        endedAt: NOW - 5 * 60_000,
        sessionId: null,
        weekBefore: null,
        weekAfter: null,
        quiet: false,
        ...extra,
    };
}

// ── The ledger ──

test('the week starts a week before its reset, or seven days back when the reset is unknown', () => {
    /* When */
    const starts = [weekStart(NOW, RESET), weekStart(NOW, null), weekStart(NOW, NOW - DAY)];

    /* Then */
    assert.deepEqual(starts, [RESET - 7 * DAY, NOW - 7 * DAY, NOW - 7 * DAY]);
});

test("a worker's spend counts only its own entries in the week", () => {
    /* Given */
    const entries = [
        entry({costUsd: 0.5}),
        entry({costUsd: 0.25, endedAt: NOW - 8 * DAY}),
        entry({worker: 'runner', costUsd: 9}),
    ];

    /* When */
    const spend = workerSpend(entries, 'reviewer', weekStart(NOW, RESET));

    /* Then */
    assert.equal(spend, 0.5);
});

test('the rate is learned from quiet runs only, once they cost a dollar together', () => {
    /* Given */
    const quiet = (costUsd: number, before: number, after: number) =>
        entry({costUsd, weekBefore: before, weekAfter: after, quiet: true});
    const noisy = entry({costUsd: 5, weekBefore: 10, weekAfter: 30, quiet: false});

    /* When */
    const early = learnedRate([quiet(0.5, 10, 11), noisy], NOW);
    const learned = learnedRate([quiet(0.5, 10, 11), quiet(1.5, 11, 13), noisy], NOW);

    /* Then */
    assert.equal(early, null);
    assert.deepEqual(learned, {percentPerUsd: 1.5, samples: 2});
});

test('a quiet run that crossed a reset, ran too briefly, or is too old teaches nothing', () => {
    /* Given */
    const entries = [
        entry({costUsd: 2, weekBefore: 60, weekAfter: 1, quiet: true}),
        entry({costUsd: 2, weekBefore: 1, weekAfter: 3, quiet: true, startedAt: NOW - LEARN_MIN_RUN_MS + 1000}),
        entry({costUsd: 2, weekBefore: 1, weekAfter: 3, quiet: true, endedAt: NOW - 40 * DAY}),
    ];

    /* When */
    const rate = learnedRate(entries, NOW);

    /* Then */
    assert.equal(rate, null);
});

test('use reads as ≈ percent once learned and as dollars while learning', () => {
    /* When */
    const labels = [
        weekUseLabel(weekUse(2, {percentPerUsd: 1.5, samples: 3})),
        weekUseLabel(weekUse(0.2, {percentPerUsd: 1.5, samples: 3})),
        weekUseLabel(weekUse(0.42, null)),
    ];

    /* Then */
    assert.deepEqual(labels, ['≈ 3% of the week', '≈ 0.3% of the week', '≈ $0.42 · learning']);
});

// ── Gates ──

const PERCENT = (percent: number) => ({kind: 'percent' as const, percent});

test('a model step stops at the share, then at the cap; a free poll never does', () => {
    /* Given */
    const base = {share: PERCENT(5), cap: 25, until: RESET};

    /* When */
    const results = [
        gate({...base, step: 'draft', used: PERCENT(5), workforceUsed: PERCENT(5)}),
        gate({...base, step: 'look', used: PERCENT(2), workforceUsed: PERCENT(25)}),
        gate({...base, step: 'poll', used: PERCENT(50), workforceUsed: PERCENT(90)}),
        gate({...base, step: 'work', used: PERCENT(2), workforceUsed: PERCENT(10)}),
    ];

    /* Then */
    assert.deepEqual(results, [{stop: 'share', until: RESET}, {stop: 'cap', until: RESET}, {ok: true}, {ok: true}]);
});

test('No limit and today shares never stop, nor does use still in dollars', () => {
    /* Given */
    const over = {step: 'draft' as const, used: PERCENT(99), workforceUsed: PERCENT(99), cap: 25, until: null};

    /* When */
    const results = [
        gate({...over, share: {kind: 'no-limit'}}),
        gate({...over, share: {kind: 'today'}}),
        gate({
            ...over,
            share: PERCENT(5),
            used: {kind: 'dollars', usd: 100},
            workforceUsed: {kind: 'dollars', usd: 100},
        }),
    ];

    /* Then */
    assert.deepEqual(results, [{ok: true}, {ok: true}, {ok: true}]);
});

test('the desk tag names the weekday the week resets', () => {
    /* When */
    const labels = [outOfShareLabel(RESET), outOfShareLabel(null)];

    /* Then */
    assert.deepEqual(labels, ['Out of share till Mon', 'Out of share this week']);
});

test("Pa's share comes from the lowest week cap of its schedules, No limit when none has one", () => {
    /* When */
    const shares = [
        migratedScheduleShare([80, 60, null]),
        migratedScheduleShare([null, null]),
        migratedScheduleShare([]),
    ];

    /* Then */
    assert.deepEqual(shares, [{kind: 'percent', percent: 60}, {kind: 'no-limit'}, {kind: 'percent', percent: 80}]);
});

test('stored shares and the cap are read defensively', () => {
    /* When */
    const shares = storedShares({reviewer: {kind: 'percent', percent: 7}, runner: {kind: 'percent', percent: 900}});
    const caps = [storedCap(30), storedCap('none'), storedCap(null), storedCap('junk')];

    /* Then */
    assert.deepEqual(shares, {reviewer: {kind: 'percent', percent: 7}});
    assert.deepEqual(caps, [30, null, null, 25]);
});

// ── The budget service ──

class MemoryLedger implements WorkerLedger {
    public readonly entries = new Map<string, LedgerEntry>();
    public record(e: LedgerEntry): void {
        this.entries.set(e.id, e);
    }
    public since(since: number): LedgerEntry[] {
        return [...this.entries.values()].filter((e) => e.endedAt >= since);
    }
}

function budget(
    options: {hired?: JobId[]; settings?: Record<string, unknown>; caps?: (number | null)[]; week?: Usage} = {},
) {
    const ledger = new MemoryLedger();
    const settings = memorySettings({[WORKFORCE_HIRED_KEY]: options.hired ?? ['reviewer'], ...options.settings});
    let changes = 0;
    let reads = 0;
    let ids = 0;
    const service = new WorkforceBudget({
        ledger,
        settings,
        usage: {
            fetch: async () => {
                reads++;
                return options.week ?? {weekAll: 40, weekAllReset: new Date(RESET).toISOString()};
            },
        },
        clock: {now: () => NOW},
        ids: {newId: () => `id-${++ids}`},
        log: silentLog,
        hired: () => (settings.get<JobId[]>(WORKFORCE_HIRED_KEY) ?? []).concat(['merge', 'schedule']),
        scheduleWeekCaps: () => options.caps ?? [70],
        changed: () => changes++,
    });
    return {service, ledger, settings, changes: () => changes, reads: () => reads};
}

/** Two dollars over a quiet run that moved the week 4%: 2% per dollar. */
function teach(b: ReturnType<typeof budget>) {
    b.service.record(entry({worker: 'merge', costUsd: 2, weekBefore: 10, weekAfter: 14, quiet: true}));
}

test('a worker under its share may start; at its share it is out till the reset', async () => {
    /* Given */
    const b = budget();
    teach(b);
    b.service.record(entry({costUsd: 2}));

    /* When */
    const before = await b.service.canStart('reviewer', 'draft');
    b.service.record(entry({costUsd: 0.5}));
    const after = await b.service.canStart('reviewer', 'look');
    const poll = await b.service.canStart('reviewer', 'poll');

    /* Then */
    assert.deepEqual([before, after, poll], [{ok: true}, {stop: 'share', until: RESET}, {ok: true}]);
    assert.deepEqual(b.service.week('reviewer'), {
        share: {kind: 'percent', percent: 5},
        used: {kind: 'percent', percent: 5},
        outOfShare: 'share',
        outOfShareUntil: RESET,
    });
});

test('the workforce cap stops every metered worker, never the No-limit Merge manager', async () => {
    /* Given */
    const b = budget({hired: ['reviewer', 'runner'], settings: {[WORKFORCE_CAP_KEY]: 10}});
    teach(b);
    b.service.record(entry({worker: 'runner', costUsd: 5}));

    /* When */
    const reviewer = await b.service.canStart('reviewer', 'draft');
    const merge = await b.service.canStart('merge', 'work');

    /* Then */
    assert.deepEqual([reviewer, merge], [{stop: 'cap', until: RESET}, {ok: true}]);
});

test('while the rate is learning nothing is stopped and use shows in dollars', async () => {
    /* Given */
    const b = budget();
    b.service.record(entry({costUsd: 50}));

    /* When */
    const result = await b.service.canStart('reviewer', 'draft');

    /* Then */
    assert.deepEqual(result, {ok: true});
    assert.deepEqual(b.service.week('reviewer').used, {kind: 'dollars', usd: 50});
    assert.equal(b.service.remainingUsd('reviewer'), null);
});

test('what is left of a share is given in dollars for --max-budget-usd once learned', () => {
    /* Given */
    const b = budget();
    teach(b);
    b.service.record(entry({costUsd: 1}));

    /* When */
    const left = b.service.remainingUsd('reviewer');

    /* Then */
    assert.equal(left, 1.5);
});

test("Pa's schedules keep their own week caps until a new job is hired, then they become its share once", () => {
    /* Given */
    const before = budget({hired: [], caps: [70]});
    const after = budget({hired: ['secretary'], caps: [70]});

    /* When */
    const applies = [before.service.scheduleShareApplies(), after.service.scheduleShareApplies()];

    /* Then */
    assert.deepEqual(applies, [false, true]);
    assert.deepEqual(before.service.shareOf('schedule'), {kind: 'today'});
    assert.equal(before.settings.get(WORKFORCE_SHARES_KEY), null);
    assert.deepEqual(after.settings.get(WORKFORCE_SHARES_KEY), {schedule: {kind: 'percent', percent: 70}});
});

test("a scheduled run past Pa's share is skipped with the reason in words", async () => {
    /* Given */
    const b = budget({settings: {[WORKFORCE_SHARES_KEY]: {schedule: {kind: 'percent', percent: 2}}}});
    teach(b);
    b.service.record(entry({worker: 'schedule', step: 'schedule', costUsd: 1}));

    /* When */
    const reason = await b.service.scheduleCheck();

    /* Then */
    assert.equal(reason, "Pa's share of the week is used: out of share till Mon");
});

test('the week is read once a minute, and an unreadable week leaves the reset unknown', async () => {
    /* Given */
    const b = budget({week: {_rateLimited: true}});
    teach(b);
    b.service.record(entry({costUsd: 3}));

    /* When */
    const first = await b.service.canStart('reviewer', 'draft');
    await b.service.canStart('reviewer', 'draft');

    /* Then */
    assert.deepEqual(first, {stop: 'share', until: null});
    assert.equal(b.reads(), 1);
});

test('recording a step and changing a share tell the desks', () => {
    /* Given */
    const b = budget();

    /* When */
    b.service.record(entry());
    b.service.setShare('reviewer', {kind: 'percent', percent: 9});
    b.service.setCap(null);

    /* Then */
    assert.equal(b.changes(), 3);
    assert.deepEqual(b.service.shareOf('reviewer'), {kind: 'percent', percent: 9});
    assert.equal(b.service.cap(), null);
});

// ── The view ──

test("each worker's view carries its share and use, and an idle stopped worker says till when", () => {
    /* Given */
    const weeks: Partial<Record<JobId, WorkerWeekView>> = {
        reviewer: {share: PERCENT(5), used: PERCENT(5), outOfShare: 'share', outOfShareUntil: RESET},
    };

    /* When */
    const view = workforceView(['merge', 'reviewer'], [], [], NOW, NO_BREAK, (job) => {
        const week = weeks[job];
        return week ?? {share: {kind: 'no-limit'}, used: null, outOfShare: null, outOfShareUntil: null};
    });

    /* Then */
    assert.deepEqual(
        view.workers.map((w) => [w.job, w.status, w.share, w.used, w.outOfShareUntil]),
        [
            ['merge', 'Nothing for you', {kind: 'no-limit'}, null, null],
            ['reviewer', 'Out of share till Mon', PERCENT(5), PERCENT(5), RESET],
        ],
    );
});

test('without a budget every worker shows its default share and no use', () => {
    /* When */
    const view = workforceView(['reviewer'], [], [], NOW);

    /* Then */
    assert.deepEqual(
        [view.workers[0].share, view.workers[0].used, view.workers[0].outOfShare],
        [PERCENT(5), null, null],
    );
});
