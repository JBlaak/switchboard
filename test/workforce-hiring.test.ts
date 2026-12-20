/** Hiring (#579): the hiring answers as memory seeds, when a hire is refused, the office line, and the managers' switches. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    MAX_ANSWER_LENGTH,
    hireBringsOffice,
    hireRefusal,
    jobDoes,
    jobNeeds,
    managerSwitch,
    officeLine,
    seedAnswers,
    switchesOf,
} from '../src/domain/workforce/hiring';
import {JOBS} from '../src/domain/workforce/catalogue';
import {ALL_SWITCHES_OFF} from '../src/domain/workforce/hire';
import {generalHeader, seedQuestions, seeded} from '../src/domain/workforce/memory';
import {hireWorker} from '../src/application/services/workforce/hiring';
import type {JobId, NewJob} from '../src/domain/workforce/catalogue';
import type {SeedAnswer} from '../src/domain/workforce/memory';

// ── Seeds ──

test('each answer goes with its question, trimmed', () => {
    /* Given */
    const questions = seedQuestions('reviewer');

    /* When */
    const seeds = seedAnswers('reviewer', ['  Generated files  ', 'Tests', 'Kind but direct']);

    /* Then */
    assert.deepEqual(seeds, [
        {question: questions[0], answer: 'Generated files'},
        {question: questions[1], answer: 'Tests'},
        {question: questions[2], answer: 'Kind but direct'},
    ]);
});

test('a blank or missing answer is skipped, and extra ones are ignored', () => {
    /* When */
    const seeds = seedAnswers('secretary', ['   ', null]);
    const longer = seedAnswers('secretary', ['a', 'b', 'c', 'd']);

    /* Then */
    assert.deepEqual(
        seeds.map((seed) => seed.answer),
        [null, null, null],
    );
    assert.equal(longer.length, 3);
});

test('a very long answer is cut to the limit', () => {
    /* When */
    const [seed] = seedAnswers('runner', ['x'.repeat(MAX_ANSWER_LENGTH + 50)]);

    /* Then */
    assert.equal(seed.answer?.length, MAX_ANSWER_LENGTH);
});

test('the answers given reach general.md, the skipped ones do not', () => {
    /* Given */
    const seeds = seedAnswers('reviewer', ['Never nitpick formatting', '', 'Blunt']);

    /* When */
    const text = seeded(generalHeader('reviewer'), seeds);

    /* Then */
    assert.match(text, /## From hiring/);
    assert.match(text, /Never nitpick formatting/);
    assert.match(text, /Blunt/);
    assert.doesNotMatch(text, new RegExp(seedQuestions('reviewer')[1].replace('?', '\\?')));
});

// ── Refusals and the office ──

test('a new job not yet hired may be hired', () => {
    /* When */
    const refused = hireRefusal('reviewer', ['merge']);

    /* Then */
    assert.equal(refused, null);
});

test('a manager is never hired here, and nobody twice', () => {
    /* When */
    const manager = hireRefusal('bug', []);
    const twice = hireRefusal('secretary', ['merge', 'secretary']);

    /* Then */
    assert.equal(manager, 'Patrick is hired by its own switch.');
    assert.equal(twice, 'Patsy is already hired.');
});

test('only the first new hire brings the office, and its confirm says so', () => {
    /* When */
    const first = officeLine('runner', ['merge', 'bug']);
    const second = officeLine('runner', ['merge', 'reviewer']);

    /* Then */
    assert.equal(hireBringsOffice(['merge', 'bug']), true);
    assert.match(first ?? '', /first new hire, so the office takes the empty screen's place/);
    assert.equal(hireBringsOffice(['merge', 'reviewer']), false);
    assert.equal(second, null);
});

// ── What the rows say ──

test('every job says what it does and what it reads; connector jobs name their connectors', () => {
    /* When */
    const lines = JOBS.map((job) => [jobDoes(job), jobNeeds(job)]);

    /* Then */
    for (const [does, needs] of lines) {
        assert.ok(does.length > 0);
        assert.ok(needs.length > 0);
    }
    assert.equal(jobNeeds('correspondent'), 'Slack and Gmail, through your claude.ai connectors');
    assert.equal(jobNeeds('secretary'), 'Google Calendar, through your claude.ai connectors');
});

test("a manager's row follows its switch and links to where it is", () => {
    /* When */
    const off = managerSwitch('bug', ALL_SWITCHES_OFF);
    const on = managerSwitch('schedule', switchesOf(['merge', 'schedule']));
    const merge = managerSwitch('merge', ALL_SWITCHES_OFF);

    /* Then */
    assert.deepEqual(off, {
        place: 'bugsnag-settings',
        link: 'Bugsnag settings',
        line: 'Off until a Bugsnag project is linked',
    });
    assert.equal(on.line, 'Hired: a schedule is on');
    assert.equal(on.place, 'schedule-manager');
    assert.equal(merge.line, 'Hired: always on');
});

// ── The hire itself ──

function fakes(hired: JobId[] = ['merge']) {
    const calls: string[] = [];
    const seeds: Array<{worker: JobId; answers: readonly SeedAnswer[]}> = [];
    const deps = {
        workforce: {
            hired: () => hired,
            hire: (job: NewJob) => {
                calls.push(`hire ${job}`);
                hired.push(job);
            },
        },
        memory: {
            hire: (worker: JobId, answers: readonly SeedAnswer[]) => {
                calls.push(`memory ${worker}`);
                seeds.push({worker, answers});
            },
        },
    };
    return {deps, calls, seeds};
}

test('hiring seeds the memory first, then hires', () => {
    /* Given */
    const {deps, calls, seeds} = fakes();

    /* When */
    const result = hireWorker(deps, 'correspondent', ['My team first', null, '']);

    /* Then */
    assert.deepEqual(result, {ok: true});
    assert.deepEqual(calls, ['memory correspondent', 'hire correspondent']);
    assert.deepEqual(
        seeds[0].answers.map((seed) => seed.answer),
        ['My team first', null, null],
    );
});

test('a refused hire touches neither memory nor the hired list', () => {
    /* Given */
    const {deps, calls} = fakes(['merge', 'reviewer']);

    /* When */
    const again = hireWorker(deps, 'reviewer', []);
    const manager = hireWorker(deps, 'issue', []);

    /* Then */
    assert.deepEqual(again, {error: 'Patricia is already hired.'});
    assert.deepEqual(manager, {error: 'Patience is hired by its own switch.'});
    assert.deepEqual(calls, []);
});

test('a memory that cannot be written leaves the job unhired', () => {
    /* Given */
    const {deps, calls} = fakes();
    deps.memory.hire = () => {
        throw new Error('disk full');
    };

    /* When */
    const result = hireWorker(deps, 'runner', ['x']);

    /* Then */
    assert.deepEqual(result, {error: "Paz's memory could not be written: disk full"});
    assert.deepEqual(calls, []);
});
