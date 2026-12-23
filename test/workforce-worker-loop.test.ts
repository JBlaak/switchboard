/** The worker loop (#575–#578): who looks when, what gets drafted and put up. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {TimerHandle, Timers} from '../src/application/ports/clock';
import type {LookResult, WorkCandidate, WorkerJob} from '../src/application/ports/worker-job';
import {WorkerLoop} from '../src/application/services/workforce/worker-loop';
import {JOB_CADENCE_MS, alreadyHad, lookDue} from '../src/domain/workforce/cadence';
import type {JobId} from '../src/domain/workforce/catalogue';
import type {Note, NoteInput, NoteResult} from '../src/domain/workforce/notes';
import {EMPTY_WORKFORCE_VIEW} from '../src/domain/workforce/view';
import {silentLog} from './support/fakes';

const noTimers: Timers = {
    setTimeout: () => null as unknown as TimerHandle,
    clearTimeout: () => undefined,
    setInterval: () => null as unknown as TimerHandle,
    clearInterval: () => undefined,
};

function candidate(key: string, version: string | null = 'v1'): WorkCandidate {
    return {source: {key, version}, title: key, context: null};
}

function fakeJob(job: JobId, look: () => LookResult) {
    const drafted: string[] = [];
    const adapter: WorkerJob = {
        job,
        look: () => Promise.resolve(look()),
        draft: (c): Promise<NoteInput | null> => {
            drafted.push(c.source.key);
            return Promise.resolve({
                worker: job,
                kind: 'prepared',
                title: c.title,
                detail: '',
                draft: null,
                source: c.source,
                sessionId: null,
            } as NoteInput);
        },
        send: () => Promise.resolve({ok: true, link: null}),
        redraft: () => Promise.resolve(),
        isStale: () => Promise.resolve(false),
    };
    return {adapter, drafted};
}

function loop(options: {
    hired: JobId[];
    jobs: WorkerJob[];
    now: {t: number};
    onBreak?: boolean;
    canLook?: boolean;
    forYou?: Note[];
    snoozed?: Note[];
    history?: Note[];
}) {
    const putUp: NoteInput[] = [];
    let swept = 0;
    const worker = new WorkerLoop({
        workforce: {
            hired: () => options.hired,
            view: () => ({...EMPTY_WORKFORCE_VIEW, forYou: options.forYou ?? [], snoozed: options.snoozed}),
            history: () => options.history ?? [],
            putUp: (input: NoteInput): NoteResult => {
                putUp.push(input);
                return {ok: true, note: {id: 'n'} as Note};
            },
            sweepStale: () => {
                swept++;
                return Promise.resolve();
            },
        },
        jobs: {get: (job) => options.jobs.find((j) => j.job === job) ?? null},
        breakNow: () => options.onBreak ?? false,
        canLook: () => Promise.resolve(options.canLook ?? true),
        timers: noTimers,
        clock: {now: () => options.now.t},
        log: silentLog,
    });
    return {worker, putUp, swept: () => swept};
}

test('a hired job with an adapter looks on the first tick and puts up its drafts', async () => {
    /* Given */
    const reviewer = fakeJob('reviewer', () => ({kind: 'found', candidates: [candidate('pr:1')]}));
    const {worker, putUp, swept} = loop({hired: ['reviewer'], jobs: [reviewer.adapter], now: {t: 0}});

    /* When */
    await worker.tick();

    /* Then */
    assert.deepEqual(
        putUp.map((note) => note.source?.key),
        ['pr:1'],
    );
    assert.equal(swept(), 1);
});

test('a worker does not look again before its cadence has passed', async () => {
    /* Given */
    let looks = 0;
    const now = {t: 0};
    const reviewer = fakeJob('reviewer', () => {
        looks++;
        return {kind: 'found', candidates: []};
    });
    const {worker} = loop({hired: ['reviewer'], jobs: [reviewer.adapter], now});
    await worker.tick();

    /* When */
    now.t = JOB_CADENCE_MS.reviewer - 1;
    await worker.tick();
    now.t = JOB_CADENCE_MS.reviewer;
    await worker.tick();

    /* Then */
    assert.equal(looks, 2);
});

test('nothing looks on a break or when the share says no', async () => {
    /* Given */
    let looks = 0;
    const reviewer = fakeJob('reviewer', () => {
        looks++;
        return {kind: 'found', candidates: []};
    });
    const onBreak = loop({hired: ['reviewer'], jobs: [reviewer.adapter], now: {t: 0}, onBreak: true});
    const outOfShare = loop({hired: ['reviewer'], jobs: [reviewer.adapter], now: {t: 0}, canLook: false});

    /* When */
    await onBreak.worker.tick();
    await outOfShare.worker.tick();

    /* Then */
    assert.equal(looks, 0);
});

test('a candidate already up at the same version is not drafted again, and at most two are drafted per look', async () => {
    /* Given */
    const reviewer = fakeJob('reviewer', () => ({
        kind: 'found',
        candidates: [candidate('pr:1'), candidate('pr:2'), candidate('pr:3'), candidate('pr:4')],
    }));
    const up = [{worker: 'reviewer', state: 'for-you', source: {key: 'pr:1', version: 'v1'}} as Note];
    const {worker} = loop({hired: ['reviewer'], jobs: [reviewer.adapter], now: {t: 0}, forYou: up});

    /* When */
    await worker.tick();

    /* Then */
    assert.deepEqual(reviewer.drafted, ['pr:2', 'pr:3']);
});

test('what a snoozed note is about is not drafted again', async () => {
    /* Given */
    const reviewer = fakeJob('reviewer', () => ({kind: 'found', candidates: [candidate('pr:1'), candidate('pr:2')]}));
    const asleep = [{worker: 'reviewer', state: 'for-you', source: {key: 'pr:1', version: 'v1'}} as Note];
    const {worker} = loop({hired: ['reviewer'], jobs: [reviewer.adapter], now: {t: 0}, snoozed: asleep});

    /* When */
    await worker.tick();

    /* Then */
    assert.deepEqual(reviewer.drafted, ['pr:2']);
});

test('managers and jobs without an adapter are left alone', async () => {
    /* Given */
    const {worker, putUp} = loop({hired: ['merge', 'runner'], jobs: [], now: {t: 0}});

    /* When */
    await worker.tick();

    /* Then */
    assert.equal(putUp.length, 0);
});

test('lookDue and alreadyHad', () => {
    /* Given */
    const note = {state: 'for-you', source: {key: 'a', version: '2'}} as Note;

    /* When */
    const dueFirst = lookDue(null, 10, 0);
    const notYet = lookDue(5, 10, 14);
    const sameUp = alreadyHad({key: 'a', version: '2'}, [note]);
    const newerUp = alreadyHad({key: 'a', version: '3'}, [note]);
    const answered = alreadyHad({key: 'a', version: '2'}, [{...note, state: 'done', outcome: 'dropped'} as Note]);

    /* Then */
    assert.deepEqual([dueFirst, notYet, sameUp, newerUp, answered], [true, false, true, false, true]);
});

test('a candidate the user already answered at this version is not drafted again', async () => {
    /* Given */
    const reviewer = fakeJob('reviewer', () => ({
        kind: 'found',
        candidates: [candidate('pr:1'), candidate('pr:2', 'v2')],
    }));
    const answered = [
        {worker: 'reviewer', state: 'done', outcome: 'dropped', source: {key: 'pr:1', version: 'v1'}} as Note,
        {worker: 'reviewer', state: 'done', outcome: 'dropped', source: {key: 'pr:2', version: 'v1'}} as Note,
    ];
    const {worker} = loop({hired: ['reviewer'], jobs: [reviewer.adapter], now: {t: 0}, history: answered});

    /* When */
    await worker.tick();

    /* Then */
    assert.deepEqual(reviewer.drafted, ['pr:2']);
});

test('candidates that need no run all go up, first, beside the two that do', async () => {
    /* Given */
    const free = (key: string): WorkCandidate => ({...candidate(key), free: true});
    const reviewer = fakeJob('reviewer', () => ({
        kind: 'found',
        candidates: [candidate('run:1'), candidate('run:2'), candidate('run:3'), free('a'), free('b'), free('c')],
    }));
    const {worker, putUp} = loop({hired: ['reviewer'], jobs: [reviewer.adapter], now: {t: 0}});

    /* When */
    await worker.tick();

    /* Then */
    assert.deepEqual(
        putUp.map((note) => note.source?.key),
        ['a', 'b', 'c', 'run:1', 'run:2'],
    );
});

test('a job whose look is free looks on when its share is used up, and may bring a note up to date', async () => {
    /* Given */
    const known = {source: {key: 'pr:1', version: 'v1'}, worker: 'reviewer'} as Note;
    const reviewer = fakeJob('reviewer', () => ({
        kind: 'found',
        candidates: [candidate('pr:1'), {...candidate('pr:1'), again: true}],
    }));
    const {worker, putUp} = loop({
        hired: ['reviewer'],
        jobs: [{...reviewer.adapter, freeLook: true}],
        now: {t: 0},
        canLook: false,
        forYou: [known],
    });

    /* When */
    await worker.tick();

    /* Then */
    assert.equal(putUp.length, 1);
});

test("a free look goes on while the drafts of the last one run, still one batch at a time; another job's does not", async () => {
    /* Given */
    const now = {t: 0};
    const setup = (freeLook: boolean) => {
        let looks = 0;
        const going: (() => void)[] = [];
        const {adapter} = fakeJob('reviewer', () => {
            looks++;
            return {
                kind: 'found',
                candidates: [candidate(`run:${looks}`), {...candidate(`free:${looks}`), free: true}],
            };
        });
        const job: WorkerJob = {
            ...adapter,
            freeLook,
            draft: async (c) => {
                if (!c.free) await new Promise<void>((resolve) => void going.push(resolve));
                return adapter.draft(c);
            },
        };
        const {worker, putUp, swept} = loop({hired: ['reviewer'], jobs: [job], now});
        const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
        const state = () => ({looks, going: going.length, up: putUp.map((note) => note.title), swept: swept()});
        return {worker, going, flush, state};
    };
    const free = setup(true);
    const other = setup(false);

    /* When */
    const ticks: Promise<void>[] = [];
    for (const at of [0, 1, 2]) {
        now.t = at * JOB_CADENCE_MS.reviewer;
        for (const {worker, flush} of [free, other]) {
            ticks.push(worker.tick());
            await flush();
        }
    }
    const during = [free.state(), other.state()];
    for (const {going} of [free, other]) going.forEach((end) => end());
    await Promise.all(ticks);
    now.t = 3 * JOB_CADENCE_MS.reviewer;
    void free.worker.tick();
    await free.flush();

    /* Then */
    assert.deepEqual(during, [
        {looks: 3, going: 1, up: ['free:1', 'free:2', 'free:3'], swept: 3},
        {looks: 1, going: 1, up: ['free:1'], swept: 0},
    ]);
    assert.equal(free.state().going, 2);
    assert.ok(free.state().up.includes('run:1'));
});

test('Pattie, Patsy and Paz do not draft again what went stale or was dropped at the same version', async () => {
    for (const job of ['correspondent', 'secretary', 'runner'] as const) {
        /* Given */
        const had = (['stale', 'dropped'] as const).map(
            (outcome) => ({worker: job, state: 'done', outcome, source: {key: outcome, version: 'v1'}}) as Note,
        );
        const found = fakeJob(job, () => ({kind: 'found', candidates: [candidate('stale'), candidate('dropped')]}));
        const {worker} = loop({hired: [job], jobs: [found.adapter], now: {t: 0}, history: had});

        /* When */
        await worker.tick();

        /* Then */
        assert.deepEqual(found.drafted, []);
    }
});

test('back from vacation every hire looks at once, whatever its cadence says', async () => {
    /* Given */
    const looks: string[] = [];
    const job = (id: 'reviewer' | 'runner') =>
        fakeJob(id, () => {
            looks.push(id);
            return {kind: 'found', candidates: []};
        }).adapter;
    const now = {t: 0};
    const {worker} = loop({hired: ['merge', 'reviewer', 'runner'], jobs: [job('reviewer'), job('runner')], now});
    await worker.tick();
    now.t = 1_000;

    /* When */
    await worker.startAgain();

    /* Then */
    assert.deepEqual(looks, ['reviewer', 'runner', 'reviewer', 'runner']);
});
