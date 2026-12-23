/** Paz, the Task runner (#578): what he picks up, proposes and starts, and when a proposal went stale; fake tasks, runs and errands. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RunnerJob} from '../src/application/services/workforce/runner-job';
import type {WorkRequest, WorkStartResult} from '../src/application/services/workforce/work-errands';
import type {WorkerLookRequest, WorkerLookResult} from '../src/application/ports/worker-look';
import {jobSpec} from '../src/domain/workforce/catalogue';
import {
    errandTask,
    parseProposal,
    proposalStale,
    runnerCandidates,
    taskSource,
    taskVersion,
} from '../src/domain/workforce/runner';
import type {RunnerProposal} from '../src/domain/workforce/runner';
import type {BlaakTasksResult, TaskDetail, TaskRow, TaskView} from '../src/domain/tasks/model';
import type {Note, NoteResult} from '../src/domain/workforce/notes';
import {silentLog} from './support/fakes';
import {huddlesWith} from './support/workforce';

const PROJECTS = [{projectPath: '/code/acme-web'}, {projectPath: '/code/acme-api'}];

function row(id: string, fields: Partial<TaskRow> = {}): TaskRow {
    return {
        id,
        context: 'work',
        title: `Rename the config flag ${id}`,
        summary: null,
        status: 'Not started',
        deadline: null,
        dueLabel: null,
        today: false,
        effort: null,
        bucket: null,
        client: null,
        topic: null,
        waitingOn: null,
        snoozedUntil: null,
        lastUpdate: null,
        pullRequests: [],
        ...fields,
    };
}

function detail(id: string, fields: Partial<TaskRow> = {}): TaskDetail {
    return {
        ...row(id, fields),
        notes: null,
        url: 'https://example.com/task',
        brief: 'The flag is in config.ts.',
        progress: [],
    };
}

function proposal(fields: Partial<RunnerProposal> = {}): RunnerProposal {
    return {
        taskId: 't1',
        taskTitle: 'Rename the config flag t1',
        projectPath: '/code/acme-web',
        what: 'Rename the flag and its uses',
        plan: ['Rename it in config.ts', 'Update the tests'],
        ...fields,
    };
}

function note(fields: Partial<Note> = {}): Note {
    return {
        id: 'n1',
        worker: 'runner',
        kind: 'prepared',
        title: 'I can do this: Rename the config flag t1',
        detail: 'Rename the flag and its uses (in acme-web)',
        draft: proposal(),
        source: taskSource(row('t1')),
        sessionId: null,
        createdAt: 1,
        answeredAt: null,
        state: 'for-you',
        outcome: null,
        sentLink: null,
        reason: null,
        changes: [],
        redrafting: false,
        memoryDiff: null,
        ...fields,
    };
}

const DOABLE = JSON.stringify({
    doable: true,
    projectPath: '/code/acme-web',
    what: 'Rename the flag and its uses',
    plan: ['Rename it in config.ts', 'Update the tests'],
});

function harness(
    options: {
        lists?: Partial<Record<TaskView, BlaakTasksResult<TaskRow[]>>>;
        task?: BlaakTasksResult<TaskDetail>;
        started?: string[];
        look?: WorkerLookResult;
        start?: WorkStartResult;
        history?: Note[];
        projects?: {projectPath: string}[];
    } = {},
    huddles = huddlesWith().huddles,
) {
    const looks: WorkerLookRequest[] = [];
    const starts: WorkRequest[] = [];
    const linked: Array<[string, string, string]> = [];
    const redrafts: Array<{id: string; draft: unknown; detail: string | null | undefined}> = [];
    const job = new RunnerJob({
        tasks: {
            list: async ({view}) => options.lists?.[view] ?? {kind: 'ok', value: []},
            get: async () => options.task ?? {kind: 'ok', value: detail('t1')},
            started: (taskId) => (options.started ?? []).includes(taskId),
            repoOf: () => null,
            sessionStarted: (taskId, sessionId, projectPath) => linked.push([taskId, sessionId, projectPath]),
        },
        projects: () => options.projects ?? PROJECTS,
        runs: {
            look: async (request) => {
                looks.push(request);
                return options.look ?? {ok: true, text: DOABLE, costUsd: 0.01};
            },
        },
        errands: {
            start: async (request) => {
                starts.push(request);
                return (
                    options.start ?? {
                        ok: true,
                        errand: {
                            id: 'e1',
                            worker: 'runner',
                            sessionId: 's1',
                            currentId: 's1',
                            worktree: '/code/acme-web/.claude/worktrees/worker-runner-1',
                            noteId: request.noteId ?? null,
                            title: request.title,
                            startedAt: 1,
                            finished: null,
                            stoppedAt: null,
                            stoppedWhy: null,
                        },
                    }
                );
            },
        },
        workforce: {
            redrafted: (id, draft, detailText): NoteResult => {
                redrafts.push({id, draft, detail: detailText});
                return {ok: true, note: note({id, draft})};
            },
            history: () => options.history ?? [],
        },
        huddles,
        clock: {now: () => 1_766_700_000_000},
        log: silentLog,
    });
    return {job, looks, starts, linked, redrafts};
}

// ── Picking up ──

test('only open tasks nobody started are picked up, once each', () => {
    /* Given */
    const rows = [
        row('open'),
        row('done', {status: 'Done'}),
        row('going', {status: 'In progress'}),
        row('pr', {pullRequests: ['https://github.com/acme/web/pull/1']}),
        row('waiting', {waitingOn: 'Someone'}),
        row('session'),
        row('open'),
    ];

    /* When */
    const candidates = runnerCandidates(rows, {
        projects: PROJECTS,
        started: (id) => id === 'session',
        skip: () => false,
    });

    /* Then */
    assert.deepEqual(
        candidates.map((c) => c.source.key),
        ['task:open'],
    );
    assert.deepEqual(candidates[0].context, {taskId: 'open', title: 'Rename the config flag open'});
});

test('nothing is picked up without a known project', () => {
    /* When */
    const candidates = runnerCandidates([row('open')], {projects: [], started: () => false, skip: () => false});

    /* Then */
    assert.deepEqual(candidates, []);
});

test("a task's version follows its title", () => {
    /* Then */
    assert.equal(taskVersion(row('a')), taskVersion(row('b', {title: 'Rename the config flag a'})));
    assert.notEqual(taskVersion(row('a')), taskVersion(row('a', {title: 'Something else'})));
});

test('the look answers unknown when no task list is set', async () => {
    /* Given */
    const h = harness({lists: {today: {kind: 'off'}, due: {kind: 'off'}, quick: {kind: 'off'}}});

    /* When */
    const result = await h.job.look();

    /* Then */
    assert.deepEqual(result, {kind: 'unknown', reason: 'no task list is set up'});
});

test('the look reads today, due and quick, and skips tasks answered at the same version', async () => {
    /* Given */
    const answered = note({state: 'done', outcome: 'dropped', source: taskSource(row('t1'))});
    const h = harness({
        lists: {
            today: {kind: 'ok', value: [row('t1'), row('t2')]},
            due: {kind: 'unreachable', reason: 'offline'},
            quick: {kind: 'ok', value: [row('t3'), row('t2')]},
        },
        history: [answered],
    });

    /* When */
    const result = await h.job.look();

    /* Then */
    assert.equal(result.kind, 'found');
    assert.deepEqual(result.kind === 'found' ? result.candidates.map((c) => c.source.key) : [], ['task:t2', 'task:t3']);
});

// ── Proposing ──

test('a doable chore becomes an "I can do this" note with the project and plan', async () => {
    /* Given */
    const h = harness();
    const [candidate] = runnerCandidates([row('t1')], {projects: PROJECTS, started: () => false, skip: () => false});

    /* When */
    const input = await h.job.draft(candidate);

    /* Then */
    assert.ok(input);
    assert.equal(input.kind, 'prepared');
    assert.equal(input.title, 'I can do this: Rename the config flag t1');
    assert.equal(input.detail, 'Rename the flag and its uses (in acme-web)');
    assert.deepEqual(input.draft, proposal());
    assert.deepEqual(input.source, candidate.source);
    assert.equal(h.looks[0].worker, 'runner');
    assert.match(h.looks[0].prompt, /- \/code\/acme-web\n- \/code\/acme-api/);
    assert.match(h.looks[0].prompt, /start nothing/);
    assert.match(h.looks[0].data ?? '', /The flag is in config\.ts\./);
    assert.doesNotMatch(h.looks[0].prompt, /config\.ts/);
});

test('a task that is not a chore is not proposed, nor looked at again at that version', async () => {
    /* Given */
    const h = harness({
        look: {ok: true, text: '{"doable": false}', costUsd: 0},
        lists: {today: {kind: 'ok', value: [row('t1')]}},
    });
    const [candidate] = runnerCandidates([row('t1')], {projects: PROJECTS, started: () => false, skip: () => false});

    /* When */
    const input = await h.job.draft(candidate);
    const again = await h.job.look();

    /* Then */
    assert.equal(input, null);
    assert.deepEqual(again, {kind: 'found', candidates: []});
});

test('a proposal in a project he does not know is not kept', () => {
    /* Given */
    const text = 'Here you go:\n```json\n{"doable": true, "projectPath": "/elsewhere", "what": "x", "plan": []}\n```';

    /* When */
    const parsed = parseProposal(text, {taskId: 't1', title: 'T'}, PROJECTS);

    /* Then */
    assert.equal(parsed, null);
});

test('a proposal keeps at most six one-line steps', () => {
    /* Given */
    const steps = Array.from({length: 9}, (_, i) => `step\n${i}`);
    const text = JSON.stringify({doable: true, projectPath: '/code/acme-api/', what: 'Do it', plan: steps});

    /* When */
    const parsed = parseProposal(text, {taskId: 't1', title: 'T'}, PROJECTS);

    /* Then */
    assert.equal(parsed?.projectPath, '/code/acme-api');
    assert.deepEqual(parsed?.plan, ['step 0', 'step 1', 'step 2', 'step 3', 'step 4', 'step 5']);
});

// ── Yes ──

test('Start begins a work errand in the project, and the task is linked to its session', async () => {
    /* Given */
    const h = harness();

    /* When */
    const result = await h.job.send(note());

    /* Then */
    assert.deepEqual(result, {ok: true, link: null});
    assert.equal(h.starts.length, 1);
    assert.equal(h.starts[0].worker, 'runner');
    assert.equal(h.starts[0].projectPath, '/code/acme-web');
    assert.equal(h.starts[0].title, 'Rename the config flag t1');
    assert.equal(h.starts[0].noteId, 'n1');
    assert.match(h.starts[0].data ?? '', /The flag is in config\.ts\./);
    assert.deepEqual(h.linked, [['t1', 's1', '/code/acme-web']]);
});

test('the errand is told: his own branch only, a draft PR with nobody requested, finish_work', () => {
    /* When */
    const task = errandTask(proposal());

    /* Then */
    assert.match(task, /Rename the flag and its uses/);
    assert.match(task, /1\. Rename it in config\.ts\n2\. Update the tests/);
    assert.match(task, /`git push -u origin HEAD`/);
    assert.match(task, /`gh pr create --draft`/);
    assert.match(task, /Request nobody: no reviewers and no assignees/);
    assert.match(task, /never mark the pull request ready, never merge or land it/);
    assert.match(task, /finish_work/);
});

test('Start is refused when the task moved on meanwhile', async () => {
    /* Given */
    const h = harness({task: {kind: 'ok', value: detail('t1', {status: 'Done'})}});

    /* When */
    const result = await h.job.send(note());

    /* Then */
    assert.ok('error' in result);
    assert.equal(h.starts.length, 0);
});

test('a failed start says why and links nothing', async () => {
    /* Given */
    const h = harness({start: {ok: false, reason: 'Out of his share until Monday'}});

    /* When */
    const result = await h.job.send(note());

    /* Then */
    assert.deepEqual(result, {error: 'Out of his share until Monday'});
    assert.deepEqual(h.linked, []);
});

test("his work errand's tools push only his branch and open only draft PRs", () => {
    /* When */
    const spec = jobSpec('runner');

    /* Then */
    assert.ok(spec.workTools?.includes('Bash(git push -u origin HEAD)'));
    assert.ok(spec.workTools?.includes('Bash(gh pr create --draft:*)'));
    assert.ok(!spec.workTools?.some((tool) => /git push:\*|gh pr (ready|merge)|gh:\*|^Bash$/.test(tool)));
    assert.ok(!spec.allowedTools.some((tool) => /^(Edit|Write)$|^Bash/.test(tool)));
});

// ── Change ──

test('Change redrafts with the instruction and brings the new proposal back', async () => {
    /* Given */
    const changedPlan = JSON.stringify({
        doable: true,
        projectPath: '/code/acme-api',
        what: 'Do it in the API',
        plan: [],
    });
    const h = harness({look: {ok: true, text: changedPlan, costUsd: 0}});

    /* When */
    await h.job.redraft(note(), 'Do it in the API instead');

    /* Then */
    assert.match(h.looks[0].prompt, /Do it in the API instead/);
    assert.equal(h.redrafts.length, 1);
    assert.equal((h.redrafts[0].draft as RunnerProposal).projectPath, '/code/acme-api');
    assert.equal(h.redrafts[0].detail, 'Do it in the API (in acme-api)');
});

test('a redraft that fails keeps the proposal it had', async () => {
    /* Given */
    const h = harness({look: {error: 'out of share'}});

    /* When */
    await h.job.redraft(note(), 'Shorter');

    /* Then */
    assert.deepEqual(h.redrafts, [{id: 'n1', draft: proposal(), detail: note().detail}]);
});

// ── Stale ──

test('a proposal goes stale when the task is done, dropped, started, changed or removed', () => {
    /* Given */
    const source = taskSource(row('t1'));
    const answer = (fields: Partial<TaskRow>): BlaakTasksResult<TaskRow> => ({kind: 'ok', value: row('t1', fields)});

    /* Then */
    assert.equal(proposalStale(source, answer({}), false), false);
    assert.equal(proposalStale(source, answer({status: 'Done'}), false), true);
    assert.equal(proposalStale(source, answer({status: 'Dropped'}), false), true);
    assert.equal(proposalStale(source, answer({status: 'In progress'}), false), true);
    assert.equal(proposalStale(source, answer({pullRequests: ['https://example.com/pr']}), false), true);
    assert.equal(proposalStale(source, answer({}), true), true);
    assert.equal(proposalStale(source, answer({title: 'Rename both flags'}), false), true);
    assert.equal(proposalStale(source, {kind: 'failed', reason: 'Task not found'}, false), true);
});

test('a proposal is not stale when the task list cannot be read', () => {
    /* Given */
    const source = taskSource(row('t1'));

    /* Then */
    assert.equal(proposalStale(source, {kind: 'off'}, false), false);
    assert.equal(proposalStale(source, {kind: 'notSetUp'}, false), false);
    assert.equal(proposalStale(source, {kind: 'unreachable', reason: 'offline'}, false), false);
    assert.equal(proposalStale(source, {kind: 'failed', reason: 'token refused'}, false), false);
});

test("isStale asks the task list about the note's task", async () => {
    /* Given */
    const h = harness({task: {kind: 'ok', value: detail('t1', {status: 'Done'})}});

    /* When */
    const stale = await h.job.isStale(note());
    const other = await h.job.isStale(note({source: {key: 'pr:acme/web#1', version: null}}));

    /* Then */
    assert.equal(stale, true);
    assert.equal(other, false);
});

// ── A colleague's question ──

test('a question is answered from his open tasks, as data and with no tools', async () => {
    /* Given */
    const {job, looks} = harness({
        lists: {due: {kind: 'ok', value: [row('t1'), {...row('t2'), title: 'Old thing', status: 'Done'}]}},
        look: {ok: true, text: JSON.stringify({answer: 'One chore is open.'}), costUsd: 0.01},
    });

    /* When */
    const answer = await job.answer({from: 'secretary', question: 'What is due Friday?', said: [], mayAsk: []});

    /* Then */
    assert.deepEqual(answer, {answer: 'One chore is open.'});
    assert.deepEqual(looks[0]!.tools, []);
    assert.ok(looks[0]!.data!.includes(row('t1').title) && looks[0]!.data!.includes('What is due Friday?'));
    assert.ok(!looks[0]!.data!.includes('Old thing'));
});

test('with no task list to read he says so, without a run', async () => {
    /* Given */
    const off = {kind: 'off'} as const;
    const {job, looks} = harness({lists: {today: off, due: off, quick: off}});

    /* When */
    const answer = await job.answer({from: 'secretary', question: 'q', said: [], mayAsk: []});

    /* Then */
    assert.deepEqual(answer, {error: 'no task list is set up'});
    assert.equal(looks.length, 0);
});
