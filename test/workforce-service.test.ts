/** The workforce service (#568): hiring, notes and their answers, workers' sessions, pushes; fake ports and clock. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {WorkforceService} from '../src/application/services/workforce/workforce-service';
import {WorkerJobRegistry} from '../src/application/services/workforce/worker-job-registry';
import {ALL_SWITCHES_OFF, WORKFORCE_HIRED_KEY} from '../src/domain/workforce/hire';
import {fakeRenderer, fakeTimers, silentLog} from './support/fakes';
import {MemoryWorkforceStore, RecordingJob, memorySettings} from './support/workforce';
import type {LearnEvent} from '../src/application/services/workforce/workforce-service';
import type {ManagerSwitches} from '../src/domain/workforce/hire';
import type {WorkErrand} from '../src/domain/workforce/finish-work';
import type {Note, NoteInput, NoteResult} from '../src/domain/workforce/notes';
import type {WorkforceView} from '../src/domain/workforce/view';

/** 20 December 2026, 10:00 local time. */
const MORNING = new Date(2026, 11, 20, 10, 0).getTime();

function world({
    hired = ['reviewer'] as unknown,
    switches = ALL_SWITCHES_OFF as ManagerSwitches,
    store = new MemoryWorkforceStore(),
    jobs = ['reviewer'] as const as readonly ('reviewer' | 'merge')[],
} = {}) {
    const clock = {at: MORNING, now: () => clock.at};
    const settings = memorySettings(hired === null ? {} : {[WORKFORCE_HIRED_KEY]: hired});
    const registry = new WorkerJobRegistry();
    const recording = new Map<string, RecordingJob>();
    for (const job of jobs) {
        const recorder = new RecordingJob(job);
        recording.set(job, recorder);
        registry.register(recorder);
    }
    const renderer = fakeRenderer();
    const timers = fakeTimers();
    const archived: string[] = [];
    const state = {switches};
    let next = 0;
    const service = new WorkforceService({
        store,
        settings,
        switches: () => state.switches,
        jobs: registry,
        archive: (sessionId) => archived.push(sessionId),
        renderer,
        clock,
        timers,
        ids: {newId: () => `n${++next}`},
        log: silentLog,
    });
    const learned: LearnEvent[] = [];
    service.onLearn((event) => learned.push(event));
    const pushes = () => renderer.only('workforceChanged').map(([, view]) => view as WorkforceView);
    return {service, clock, timers, settings, store, job: recording.get('reviewer')!, archived, learned, pushes, state};
}

function input(extra: Partial<NoteInput> = {}): NoteInput {
    return {
        worker: 'reviewer',
        kind: 'prepared',
        title: 'Review #12',
        detail: 'Two comments',
        draft: {verdict: 'comment', comments: ['Rename this']},
        source: {key: 'pr:owner/repo#12', version: 'oid-1'},
        sessionId: 'worker-session',
        ...extra,
    };
}

function ok(result: NoteResult): Note {
    if ('error' in result) assert.fail(result.error);
    return result.note;
}

// ── Hired ──

test('with no new job hired the office stays away and nothing is pushed', () => {
    /* Given */
    const {service, pushes} = world({hired: null});

    /* When */
    const view = service.view();
    service.managersChanged();

    /* Then */
    assert.equal(view.officeShown, false);
    assert.deepEqual(
        view.workers.map((worker) => worker.job),
        ['merge'],
    );
    assert.equal(view.notesCount, 0);
    assert.deepEqual(pushes(), []);
});

test("a manager's switch coming on hires it, and that is pushed once", () => {
    /* Given */
    const {service, state, pushes} = world({hired: null});

    /* When */
    state.switches = {...ALL_SWITCHES_OFF, bug: true};
    service.managersChanged();
    service.managersChanged();

    /* Then */
    assert.equal(pushes().length, 1);
    assert.deepEqual(
        pushes()[0].workers.map((worker) => worker.job),
        ['bug', 'merge'],
    );
    assert.equal(pushes()[0].officeShown, false);
});

test('hiring a new job stores it and brings the office', () => {
    /* Given */
    const {service, settings, pushes} = world({hired: null});

    /* When */
    service.hire('secretary');

    /* Then */
    assert.deepEqual(settings.values[WORKFORCE_HIRED_KEY], ['secretary']);
    assert.equal(pushes().at(-1)?.officeShown, true);
    assert.ok(service.isHired('secretary'));
});

test('letting go of the last new job takes the office away again', () => {
    /* Given */
    const {service, pushes} = world({hired: ['runner']});

    /* When */
    service.letGo('runner');

    /* Then */
    assert.equal(pushes().at(-1)?.officeShown, false);
    assert.ok(!service.isHired('runner'));
});

// ── Putting up ──

test("a hired worker puts a note up; its session is the worker's from then on", () => {
    /* Given */
    const {service, pushes} = world();

    /* When */
    const note = ok(service.putUp(input()));

    /* Then */
    assert.equal(note.state, 'for-you');
    assert.equal(service.workerOf('worker-session'), 'reviewer');
    const view = pushes().at(-1)!;
    assert.equal(view.notesCount, 1);
    assert.deepEqual(view.workerSessions, ['worker-session']);
    assert.equal(view.workers.find((worker) => worker.job === 'reviewer')?.status, '1 note for you');
});

test('a worker that is not hired puts nothing up', () => {
    /* Given */
    const {service, store} = world({hired: []});

    /* When */
    const result = service.putUp(input());

    /* Then */
    assert.deepEqual(result, {error: 'Patricia is not hired.'});
    assert.equal(store.notes.size, 0);
});

// ── Yes ──

test('Yes hands the job exactly the stored draft, then the note is done with its link and its session archives', async () => {
    /* Given */
    const {service, job, archived, clock, store} = world();
    const note = ok(service.putUp(input()));
    clock.at += 60_000;

    /* When */
    const done = ok(await service.yes(note.id));

    /* Then */
    assert.equal(job.sent.length, 1);
    assert.deepEqual(job.sent[0].draft, {verdict: 'comment', comments: ['Rename this']});
    assert.equal(job.sent[0].draft, note.draft);
    assert.equal(done.outcome, 'sent');
    assert.equal(done.sentLink, 'https://example.com/sent');
    assert.equal(done.answeredAt, MORNING + 60_000);
    assert.deepEqual(archived, ['worker-session']);
    assert.equal(store.notes.get(note.id)?.outcome, 'sent');
    assert.deepEqual(
        service.view().doneToday.map((n) => n.id),
        [note.id],
    );
});

test('a refused send leaves the note for you and archives nothing', async () => {
    /* Given */
    const {service, job, archived} = world();
    const note = ok(service.putUp(input()));
    job.sendResult = {error: 'GitHub said no'};

    /* When */
    const result = await service.yes(note.id);

    /* Then */
    assert.deepEqual(result, {error: 'GitHub said no'});
    assert.equal(service.note(note.id)?.state, 'for-you');
    assert.deepEqual(archived, []);
});

test('Yes for a worker without a job sends nothing', async () => {
    /* Given */
    const {service} = world({jobs: []});
    const note = ok(service.putUp(input()));

    /* When */
    const result = await service.yes(note.id);

    /* Then */
    assert.deepEqual(result, {error: 'Patricia cannot send anything yet.'});
});

test('a second Yes while the first is sending sends nothing twice', async () => {
    /* Given */
    const {service, job} = world();
    const note = ok(service.putUp(input()));

    /* When */
    const [first, second] = await Promise.all([service.yes(note.id), service.yes(note.id)]);

    /* Then */
    assert.equal(job.sent.length, 1);
    assert.ok('ok' in first);
    assert.ok('error' in second);
});

// ── Change, No, Take over, Dismiss, stale ──

test('Change keeps the note, hands the instruction to the job and teaches the worker', () => {
    /* Given */
    const {service, job, learned} = world();
    const note = ok(service.putUp(input()));

    /* When */
    const asked = ok(service.change(note.id, 'Be kinder'));

    /* Then */
    assert.equal(asked.state, 'for-you');
    assert.equal(asked.redrafting, true);
    assert.equal(job.redrafts.length, 1);
    assert.equal(job.redrafts[0].instruction, 'Be kinder');
    assert.deepEqual(learned, [{worker: 'reviewer', noteId: note.id, cause: 'changed', said: 'Be kinder'}]);
    assert.equal(service.view().workers.find((w) => w.job === 'reviewer')?.status, 'Redrafting a note');
});

test('the redraft comes back on the same note', () => {
    /* Given */
    const {service} = world();
    const note = ok(service.putUp(input()));
    service.change(note.id, 'Shorter');

    /* When */
    const back = ok(service.redrafted(note.id, {verdict: 'comment', comments: []}, 'No comments'));

    /* Then */
    assert.equal(back.id, note.id);
    assert.equal(back.redrafting, false);
    assert.equal(back.detail, 'No comments');
});

test('No, because drops the note and the reason goes to the memory', () => {
    /* Given */
    const {service, learned, archived} = world();
    const note = ok(service.putUp(input()));

    /* When */
    const done = ok(service.no(note.id, 'Not my area'));

    /* Then */
    assert.equal(done.outcome, 'dropped');
    assert.deepEqual(learned, [{worker: 'reviewer', noteId: note.id, cause: 'dropped', said: 'Not my area'}]);
    assert.deepEqual(archived, []);
    assert.equal(service.view().notesCount, 0);
});

test("Take over ends the note and gives the session back to the user's list", () => {
    /* Given */
    const {service, store, pushes, learned} = world();
    const note = ok(service.putUp(input()));

    /* When */
    const done = ok(service.takeOver(note.id));

    /* Then */
    assert.equal(done.outcome, 'taken-over');
    assert.equal(service.workerOf('worker-session'), null);
    assert.equal(store.sessions.has('worker-session'), false);
    assert.deepEqual(pushes().at(-1)?.workerSessions, []);
    assert.equal(learned[0]?.cause, 'taken-over');
});

test('Dismiss puts a Needs you note away until its source changes', () => {
    /* Given */
    const {service} = world();
    const stuck = ok(service.putUp(input({kind: 'needs-you'})));

    /* When */
    const away = ok(service.dismiss(stuck.id));
    const again = ok(service.putUp(input({kind: 'needs-you'})));
    const changedSource = ok(
        service.putUp(input({kind: 'needs-you', source: {key: 'pr:owner/repo#12', version: 'oid-2'}})),
    );

    /* Then */
    assert.equal(away.outcome, 'dismissed');
    assert.equal(again.state, 'done');
    assert.equal(changedSource.id, stuck.id);
    assert.equal(changedSource.state, 'for-you');
});

test('the stale sweep drops the notes whose source moved on', async () => {
    /* Given */
    const {service, job} = world();
    const moved = ok(service.putUp(input()));
    const kept = ok(service.putUp(input({source: {key: 'pr:owner/repo#13', version: 'x'}})));
    job.stale.add(moved.id);

    /* When */
    await service.sweepStale();

    /* Then */
    assert.equal(service.note(moved.id)?.outcome, 'stale');
    assert.equal(service.note(moved.id)?.reason, 'No longer needed');
    assert.equal(service.note(kept.id)?.state, 'for-you');
});

// ── Restart and Done today ──

test("notes and workers' sessions survive a restart", () => {
    /* Given */
    const store = new MemoryWorkforceStore();
    const before = world({store});
    const open = ok(before.service.putUp(input()));
    const answered = ok(
        before.service.putUp(input({source: {key: 'pr:owner/repo#13', version: 'x'}, sessionId: 'other'})),
    );
    before.service.no(answered.id, 'no');

    /* When */
    const after = world({store});

    /* Then */
    const view = after.service.view();
    assert.deepEqual(
        view.forYou.map((note) => note.id),
        [open.id],
    );
    assert.deepEqual(
        view.doneToday.map((note) => note.id),
        [answered.id],
    );
    assert.deepEqual(view.workerSessions, ['other', 'worker-session']);
});

test('Done today clears after midnight, and the history keeps the note', () => {
    /* Given */
    const {service, clock} = world();
    const note = ok(service.putUp(input()));
    clock.at = new Date(2026, 11, 20, 23, 55).getTime();
    service.no(note.id, 'no');

    /* When */
    const lateNight = service.view().doneToday.length;
    clock.at = new Date(2026, 11, 21, 0, 5).getTime();
    const nextMorning = service.view().doneToday.length;

    /* Then */
    assert.equal(lateNight, 1);
    assert.equal(nextMorning, 0);
    assert.deepEqual(
        service.history('reviewer').map((n) => n.id),
        [note.id],
    );
});

test('notes of a worker let go leave the board', () => {
    /* Given */
    const {service} = world({hired: ['reviewer', 'runner']});
    ok(service.putUp(input()));

    /* When */
    service.letGo('reviewer');

    /* Then */
    assert.equal(service.view().notesCount, 0);
});

test('Let go takes its notes off the board as no longer needed and archives its sessions, and only its own', () => {
    /* Given */
    const {service, archived} = world({hired: ['reviewer', 'runner']});
    const review = ok(service.putUp(input()));
    const task = ok(
        service.putUp(input({worker: 'runner', sessionId: 'runner-session', source: {key: 'task:1', version: 'a'}})),
    );
    service.tagSession('older-draft', 'reviewer');

    /* When */
    service.letGo('reviewer');

    /* Then */
    assert.equal(service.isHired('reviewer'), false);
    assert.equal(service.note(review.id)!.state, 'done');
    assert.equal(service.note(review.id)!.outcome, 'stale');
    assert.equal(service.note(task.id)!.state, 'for-you');
    assert.deepEqual(archived.sort(), ['older-draft', 'worker-session']);
});

test('the view carries the break, and a change of break is pushed and told to listeners', () => {
    /* Given */
    const store = new MemoryWorkforceStore();
    const clock = {now: () => MORNING};
    const renderer = fakeRenderer();
    const state = {breakOn: false};
    const service = new WorkforceService({
        store,
        settings: memorySettings({[WORKFORCE_HIRED_KEY]: ['reviewer']}),
        switches: () => ALL_SWITCHES_OFF,
        jobs: new WorkerJobRegistry(),
        archive: () => {},
        renderer,
        clock,
        ids: {newId: () => 'n1'},
        log: silentLog,
        breaks: () =>
            state.breakOn ? {on: true, reason: 'battery', until: null} : {on: false, reason: null, until: null},
    });
    const told: WorkforceView[] = [];
    service.onChanged((view) => told.push(view));

    /* When */
    state.breakOn = true;
    service.breakChanged();
    service.breakChanged();

    /* Then */
    const pushed = renderer.only('workforceChanged').map(([, view]) => (view as WorkforceView).break);
    assert.deepEqual(pushed, [{on: true, reason: 'battery', until: null}]);
    assert.equal(told.length, 1);
});

test('a work errand that finished is pushed with its closing note and link', () => {
    /* Given */
    const renderer = fakeRenderer();
    const running: WorkErrand = {
        id: 'e1',
        worker: 'runner',
        sessionId: 's1',
        currentId: 's1',
        worktree: '/w',
        noteId: null,
        title: 'Rename the flag',
        startedAt: MORNING - 1000,
        finished: null,
        stoppedAt: null,
        stoppedWhy: null,
    };
    const state = {errand: running};
    const service = new WorkforceService({
        store: new MemoryWorkforceStore(),
        settings: memorySettings({[WORKFORCE_HIRED_KEY]: ['runner']}),
        switches: () => ALL_SWITCHES_OFF,
        jobs: new WorkerJobRegistry(),
        archive: () => {},
        renderer,
        clock: {now: () => MORNING},
        ids: {newId: () => 'n1'},
        log: silentLog,
        work: () => [state.errand],
    });

    /* When */
    const link = 'https://github.com/acme/web/pull/214';
    state.errand = {...running, finished: {outcome: 'done', note: 'All tests pass.', link, at: MORNING}};
    service.workChanged();

    /* Then */
    const [push] = renderer.only('workforceChanged').map(([, view]) => view as WorkforceView);
    assert.deepEqual(
        push!.work!.map((work) => [work.state, work.said, work.link]),
        [['finished', 'All tests pass.', link]],
    );
});

// ── Snooze ──

const AFTERNOON = new Date(2026, 11, 20, 15, 0);

test('a snoozed note leaves the count and comes back by itself at its time', () => {
    /* Given */
    const {service, clock, timers, pushes} = world();
    const note = ok(service.putUp(input()));

    /* When */
    service.snooze(note.id, AFTERNOON.toISOString());

    /* Then */
    assert.equal(pushes().at(-1)?.notesCount, 0);
    assert.deepEqual(
        pushes()
            .at(-1)
            ?.snoozed?.map((entry) => entry.id),
        [note.id],
    );

    /* When: a check before its time wakes nothing */
    const before = pushes().length;
    timers.tick();

    /* Then */
    assert.equal(pushes().length, before);
    assert.equal(timers.pending, 1);

    /* When */
    clock.at = AFTERNOON.getTime();
    timers.tick();

    /* Then */
    assert.equal(pushes().at(-1)?.notesCount, 1);
    assert.equal(pushes().at(-1)?.snoozed, undefined);
    assert.equal(timers.pending, 0);
});

test('a snooze outlives a restart, and the timer waits for it again', () => {
    /* Given */
    const store = new MemoryWorkforceStore();
    const first = world({store});
    const note = ok(first.service.putUp(input()));
    first.service.snooze(note.id, AFTERNOON.toISOString());

    /* When */
    const again = world({store});

    /* Then */
    assert.equal(again.service.view().notesCount, 0);
    assert.equal(again.service.view().snoozed?.length, 1);
    assert.equal(again.timers.pending, 1);
});

test('Wake puts a snoozed note back and stops waiting', () => {
    /* Given */
    const {service, timers} = world();
    const note = ok(service.putUp(input()));
    service.snooze(note.id, AFTERNOON.toISOString());

    /* When */
    service.snooze(note.id, null);

    /* Then */
    assert.equal(service.view().notesCount, 1);
    assert.equal(timers.pending, 0);
});
