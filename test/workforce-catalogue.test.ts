/** The workforce's jobs (#568): names, shares, never-lists and who is hired. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    JOBS,
    MANAGER_JOBS,
    NEW_JOBS,
    catalogue,
    isJobId,
    isNewJob,
    jobSpec,
    workerLabel,
} from '../src/domain/workforce/catalogue';
import {
    ALL_SWITCHES_OFF,
    WORKFORCE_HIRED_KEY,
    hiredJobs,
    managerHired,
    officeShown,
    storedHires,
    withHire,
} from '../src/domain/workforce/hire';

test('every job has its Patch name, in catalogue order', () => {
    /* When */
    const names = catalogue().map((spec) => [spec.job, spec.name]);

    /* Then */
    assert.deepEqual(names, [
        ['bug', 'Patrick'],
        ['issue', 'Patience'],
        ['merge', 'Pax'],
        ['schedule', 'Pa'],
        ['reviewer', 'Patricia'],
        ['correspondent', 'Pattie'],
        ['secretary', 'Patsy'],
        ['runner', 'Paz'],
    ]);
});

test('the new jobs get their default shares and the Merge manager has no limit', () => {
    /* When */
    const shares = Object.fromEntries(JOBS.map((job) => [job, jobSpec(job).defaultShare]));

    /* Then */
    assert.deepEqual(shares, {
        bug: {kind: 'today'},
        issue: {kind: 'today'},
        merge: {kind: 'no-limit'},
        schedule: {kind: 'today'},
        reviewer: {kind: 'percent', percent: 5},
        correspondent: {kind: 'percent', percent: 2},
        secretary: {kind: 'percent', percent: 2},
        runner: {kind: 'percent', percent: 8},
    });
});

test('managers are managers, the new jobs are not', () => {
    /* When */
    const managers = catalogue()
        .filter((spec) => spec.manager)
        .map((spec) => spec.job);

    /* Then */
    assert.deepEqual(managers, MANAGER_JOBS);
    assert.ok(NEW_JOBS.every(isNewJob));
    assert.ok(!MANAGER_JOBS.some(isNewJob));
});

test('every new job says what it never does, and its run gets read tools only', () => {
    for (const job of NEW_JOBS) {
        /* When */
        const spec = jobSpec(job);

        /* Then */
        assert.ok(spec.never.length > 0, job);
        assert.ok(spec.allowedTools.includes('Read'), job);
        assert.ok(!spec.allowedTools.some((tool) => /^(Edit|Write|Bash)$/.test(tool)), job);
    }
});

test('the Reviewer never approves and the Correspondent never starts a thread', () => {
    /* When */
    const reviewer = jobSpec('reviewer').never;
    const correspondent = jobSpec('correspondent').never;

    /* Then */
    assert.ok(reviewer.includes('Never approves a pull request'));
    assert.ok(correspondent.includes('Never starts a new thread'));
    assert.ok(correspondent.includes('Never archives without your yes'));
});

test('only the Correspondent and the Secretary work without projects', () => {
    /* When */
    const projectless = catalogue()
        .filter((spec) => !spec.hasProjects)
        .map((spec) => spec.job);

    /* Then */
    assert.deepEqual(projectless, ['correspondent', 'secretary']);
});

test('a worker label is its name and its job', () => {
    /* When */
    const label = workerLabel('reviewer');

    /* Then */
    assert.equal(label, 'Patricia · Reviewer');
});

test('only known job ids are jobs', () => {
    /* Then */
    assert.ok(isJobId('runner'));
    assert.ok(!isJobId('mayor'));
    assert.ok(!isJobId(3));
});

// ── Hired ──

test('with every switch off only the Merge manager is hired', () => {
    /* When */
    const hired = hiredJobs(ALL_SWITCHES_OFF, null);

    /* Then */
    assert.deepEqual(hired, ['merge']);
});

test('a manager is hired exactly when its switch is on', () => {
    /* Given */
    const cases: Array<[keyof typeof ALL_SWITCHES_OFF, 'bug' | 'issue' | 'schedule']> = [
        ['bug', 'bug'],
        ['issue', 'issue'],
        ['schedule', 'schedule'],
    ];

    for (const [switchName, job] of cases) {
        /* When */
        const on = managerHired(job, {...ALL_SWITCHES_OFF, [switchName]: true});
        const off = managerHired(job, ALL_SWITCHES_OFF);

        /* Then */
        assert.equal(on, true, job);
        assert.equal(off, false, job);
    }
});

test('new jobs are hired from the stored list, after the managers', () => {
    /* When */
    const hired = hiredJobs({bug: true, issue: false, schedule: true}, ['runner', 'reviewer']);

    /* Then */
    assert.deepEqual(hired, ['bug', 'merge', 'schedule', 'reviewer', 'runner']);
});

test('a stored list keeps only new jobs, each once', () => {
    /* When */
    const stored = storedHires(['bug', 'reviewer', 'reviewer', 'mayor', 7]);

    /* Then */
    assert.deepEqual(stored, ['reviewer']);
    assert.deepEqual(storedHires('reviewer'), []);
});

test('managers alone never bring the office; a new hire does', () => {
    /* Then */
    assert.equal(officeShown(['bug', 'issue', 'merge', 'schedule']), false);
    assert.equal(officeShown(['merge', 'secretary']), true);
});

test('hiring and letting go rewrite the stored list', () => {
    /* Given */
    const stored = withHire(null, 'runner', true);

    /* When */
    const more = withHire(stored, 'reviewer', true);
    const fewer = withHire(more, 'runner', false);

    /* Then */
    assert.deepEqual(more, ['reviewer', 'runner']);
    assert.deepEqual(fewer, ['reviewer']);
    assert.equal(WORKFORCE_HIRED_KEY, 'workforce.hired');
});

test('the Secretary looks with calendar read tools and responds with only respond_to_event', () => {
    /* When */
    const spec = jobSpec('secretary');

    /* Then */
    assert.ok(spec.allowedTools.includes('mcp__claude_ai_Google_Calendar__list_events'));
    assert.ok(spec.allowedTools.includes('mcp__claude_ai_Google_Calendar__get_event'));
    assert.ok(!spec.allowedTools.some((tool) => /respond_to_event|create_event|update_event|delete_event/.test(tool)));
    assert.deepEqual(spec.sendTools, ['mcp__claude_ai_Google_Calendar__respond_to_event']);
});
