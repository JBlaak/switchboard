/**
 * What the office shows (domain/office/model): desks handed out to the hired
 * workers in a fixed order with the rest free, the model built from the
 * workforce, and the walks a change earns, at most two at once.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DESK_SEATS} from '../src/domain/office/scene';
import {
    HIDDEN_OFFICE,
    MAX_WALKERS,
    admitWalks,
    assignDesks,
    earnedWalks,
    newcomers,
    officeModelOf,
    thirstiest,
} from '../src/domain/office/model';
import type {OfficeJob} from '../src/domain/office/scene';
import type {OfficeModel, OfficeWorker, WorkforceView, WorkerState} from '../src/domain/office/model';

function worker(id: string, job: OfficeJob, state: WorkerState = 'idle'): OfficeWorker {
    return {id, job, name: id, status: '', state};
}

function office(workers: OfficeWorker[], extra: Partial<OfficeModel> = {}): OfficeModel {
    return {...HIDDEN_OFFICE, shown: true, workers, ...extra};
}

function view(extra: Partial<WorkforceView> = {}): WorkforceView {
    return {
        officeShown: true,
        workers: [
            {id: 'pax', job: 'merge', name: 'Pax', hired: true, statusLine: 'Landing #556', activity: 'working'},
            {id: 'patricia', job: 'reviewer', name: 'Patricia', hired: true, statusLine: 'Reading', activity: 'idle'},
            {id: 'patsy', job: 'secretary', name: 'Patsy', hired: false, statusLine: '', activity: 'idle'},
            {id: 'patrick', job: 'bug', name: 'Patrick', hired: true, statusLine: '', activity: 'idle'},
        ],
        notes: [],
        break: null,
        ...extra,
    };
}

// ── Desks ──

test('each hired worker sits at its own job’s desk, and the other desks are free', () => {
    /* Given */
    const workers = [worker('patricia', 'reviewer'), worker('pax', 'merge')];

    /* When */
    const plan = assignDesks(workers);

    /* Then */
    assert.deepEqual(
        plan.seated.map((s) => [s.worker.id, s.job, s.seat]),
        [
            ['pax', 'merge', DESK_SEATS.merge],
            ['patricia', 'reviewer', DESK_SEATS.reviewer],
        ],
    );
    assert.deepEqual(
        plan.free.map((desk) => [desk.job, desk.name]),
        [
            ['bug', 'Patrick'],
            ['issue', 'Patience'],
            ['schedule', 'Pa'],
            ['correspondent', 'Pattie'],
            ['secretary', 'Patsy'],
            ['runner', 'Paz'],
        ],
    );
});

test('a second worker for a job takes the next free desk in the fixed order', () => {
    /* Given */
    const workers = [worker('one', 'merge'), worker('two', 'merge')];

    /* When */
    const plan = assignDesks(workers);

    /* Then */
    assert.deepEqual(
        plan.seated.map((s) => [s.worker.id, s.job]),
        [
            ['one', 'merge'],
            ['two', 'bug'],
        ],
    );
    assert.equal(plan.free.length, 6);
});

test('with every desk taken, one more worker stays out of the scene', () => {
    /* Given */
    const jobs: OfficeJob[] = ['merge', 'bug', 'issue', 'schedule', 'reviewer', 'correspondent', 'secretary', 'runner'];
    const workers = [...jobs.map((job) => worker(job, job)), worker('extra', 'merge')];

    /* When */
    const plan = assignDesks(workers);

    /* Then */
    assert.equal(plan.seated.length, 8);
    assert.equal(plan.free.length, 0);
    assert.ok(!plan.seated.some((s) => s.worker.id === 'extra'));
});

// ── The model ──

test('the office stays hidden until the workforce says it is shown', () => {
    /* Given */
    const workforce = view({officeShown: false});

    /* When */
    const model = officeModelOf(workforce, [{id: 's1', name: 'Fix login'}]);

    /* Then */
    assert.equal(model, HIDDEN_OFFICE);
    assert.equal(model.shown, false);
});

test('the office shows the hired workers in desk order, posed for what they do, and the note count', () => {
    /* Given */
    const workforce = view({notes: [{workerId: 'patrick'}, {workerId: 'patrick'}]});

    /* When */
    const model = officeModelOf(workforce, []);

    /* Then */
    assert.equal(model.shown, true);
    assert.deepEqual(
        model.workers.map((w) => [w.id, w.state, w.status]),
        [
            ['pax', 'busy', 'Landing #556'],
            ['patrick', 'note', ''],
            ['patricia', 'idle', 'Reading'],
        ],
    );
    assert.equal(model.boardNotes, 2);
    assert.deepEqual(model.break, {on: false, reason: null, until: null});
});

test('the sofa holds two idle sessions; the rest stay off it', () => {
    /* Given */
    const sessions = [
        {id: 's1', name: 'One'},
        {id: 's2', name: 'Two'},
        {id: 's3', name: 'Three'},
    ];

    /* When */
    const model = officeModelOf(view(), sessions);

    /* Then */
    assert.deepEqual(
        model.sofa.map((s) => s.id),
        ['s1', 's2'],
    );
});

test('a break comes through as the workforce says it', () => {
    /* Given */
    const workforce = view({break: {on: true, reason: 'battery', until: null}});

    /* When */
    const model = officeModelOf(workforce, []);

    /* Then */
    assert.deepEqual(model.break, {on: true, reason: 'battery', until: null});
});

// ── Earned walks ──

test('the first look at the office earns no walks', () => {
    /* Given */
    const next = office([worker('pax', 'merge', 'note')]);

    /* When */
    const walks = earnedWalks(null, next);

    /* Then */
    assert.deepEqual(walks, []);
});

test('a worker that puts a note up walks it to the board, and a new hire comes in from the door', () => {
    /* Given */
    const before = office([worker('pax', 'merge'), worker('patrick', 'bug', 'note')]);
    const after = office([
        worker('pax', 'merge', 'note'),
        worker('patrick', 'bug', 'note'),
        worker('patricia', 'reviewer'),
    ]);

    /* When */
    const walks = earnedWalks(before, after);
    const talking = earnedWalks(before, after, new Set(['pax']));

    /* Then */
    assert.deepEqual(walks, [{workerId: 'pax', kind: 'board'}]);
    assert.deepEqual(talking, []);
    assert.deepEqual(newcomers(before, after), ['patricia']);
    assert.deepEqual(newcomers(null, after), []);
});

test('nothing is earned during a break', () => {
    /* Given */
    const before = office([worker('pax', 'merge')]);
    const after = office([worker('pax', 'merge', 'note')], {break: {on: true, reason: 'hand', until: 0}});

    /* When */
    const walks = earnedWalks(before, after);

    /* Then */
    assert.deepEqual(walks, []);
});

test('the worker idle longest goes for water once it has sat long enough', () => {
    /* Given */
    const workers = [worker('a', 'bug'), worker('b', 'issue'), worker('c', 'merge', 'busy')];
    const idleSince = new Map([
        ['a', 0],
        ['b', 5_000],
        ['c', -100_000],
    ]);

    /* When */
    const early = thirstiest(workers, idleSince, 9_000, 10_000);
    const later = thirstiest(workers, idleSince, 12_000, 10_000);

    /* Then */
    assert.equal(early, null);
    assert.equal(later, 'a');
});

test('at most two walk at once, one walk each, in the order asked', () => {
    /* Given */
    const queue = [
        {workerId: 'a', kind: 'board' as const},
        {workerId: 'a', kind: 'water' as const},
        {workerId: 'b', kind: 'water' as const},
        {workerId: 'c', kind: 'board' as const},
    ];

    /* When */
    const fresh = admitWalks(queue, new Set());
    const oneOut = admitWalks(queue, new Set(['b']));

    /* Then */
    assert.equal(MAX_WALKERS, 2);
    assert.deepEqual(
        fresh.start.map((r) => r.workerId),
        ['a', 'b'],
    );
    assert.deepEqual(
        fresh.waiting.map((r) => r.workerId),
        ['c'],
    );
    assert.deepEqual(
        oneOut.start.map((r) => r.workerId),
        ['a'],
    );
    assert.deepEqual(
        oneOut.waiting.map((r) => r.workerId),
        ['b', 'c'],
    );
});
