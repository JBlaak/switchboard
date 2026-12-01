import {test} from 'node:test';
import assert from 'node:assert/strict';

import {
    startIssueSessionWith,
    type StartIssueSessionSteps,
} from '../src/application/services/plan-start/start-issue-session';
import type {IssueWorktreeResult} from '../src/domain/plan/issue-session';
import type {Plan} from '../src/domain/plan/model';
import type {SessionOptions} from '../src/domain/launch/session-options';

const REPO = 'JBlaak/switchboard';
const PLAN: Plan = {repository: REPO, number: 112, title: 'Epic', parent: null, issues: [], outside: []};
const REQUEST = {projectPath: '/dev/switchboard', issue: {repository: REPO, number: 114}, plan: PLAN};
const PREPARED: IssueWorktreeResult = {
    ok: true,
    worktreePath: '/dev/switchboard/.claude/worktrees/114-stage',
    branch: '114-stage',
    prompt: 'Work on #114',
};

function steps(prepared: IssueWorktreeResult, defaults: SessionOptions = {}) {
    const launches: {projectPath: string; options: SessionOptions}[] = [];
    const shown: boolean[] = [];
    const asked: string[] = [];
    const fake: StartIssueSessionSteps = {
        prepare: async () => prepared,
        defaultOptions: async (projectPath) => {
            asked.push(projectPath);
            return defaults;
        },
        launch: async (projectPath, options, how) => {
            launches.push({projectPath, options});
            shown.push(how.show);
            return {ok: true, sessionId: 'new-session'};
        },
    };
    return {fake, launches, asked, shown};
}

test("a prepared worktree gets a session with the project's options and the prompt as its first prompt", async () => {
    /* Given */
    const {fake, launches, asked} = steps(PREPARED, {permissionMode: 'auto', worktree: true, chrome: true});

    /* When */
    const result = await startIssueSessionWith(fake, REQUEST);

    /* Then */
    assert.deepEqual(result, {ok: true, sessionId: 'new-session'});
    assert.deepEqual(asked, ['/dev/switchboard']);
    assert.deepEqual(launches, [
        {
            projectPath: '/dev/switchboard/.claude/worktrees/114-stage',
            options: {permissionMode: 'auto', chrome: true, initialPrompt: 'Work on #114'},
        },
    ]);
});

test("an issue of another repository's project starts with that project's options", async () => {
    /* Given */
    const {fake, launches, asked} = steps({
        ok: true,
        worktreePath: '/dev/james/.claude/worktrees/22-share-list',
        branch: '22-share-list',
        prompt: 'Work on JBlaak/James#22',
        projectPath: '/dev/james',
    });

    /* When */
    const result = await startIssueSessionWith(fake, REQUEST);

    /* Then */
    assert.deepEqual(result, {ok: true, sessionId: 'new-session'});
    assert.deepEqual(asked, ['/dev/james']);
    assert.equal(launches[0]!.projectPath, '/dev/james/.claude/worktrees/22-share-list');
});

test('a warning from main is passed on with the new session', async () => {
    /* Given */
    const {fake} = steps({...PREPARED, warning: 'No open PR to stack on'});

    /* When */
    const result = await startIssueSessionWith(fake, REQUEST);

    /* Then */
    assert.deepEqual(result, {ok: true, sessionId: 'new-session', warning: 'No open PR to stack on'});
});

test('a refusal from main starts nothing and answers its reason', async () => {
    /* Given */
    const {fake, launches} = steps({ok: false, reason: 'Branch 114-stage already exists'});

    /* When */
    const result = await startIssueSessionWith(fake, REQUEST);

    /* Then */
    assert.deepEqual(result, {ok: false, reason: 'Branch 114-stage already exists'});
    assert.deepEqual(launches, []);
});

test('a session that fails to start answers why', async () => {
    /* Given */
    const {fake} = steps(PREPARED);
    fake.launch = async () => ({ok: false, reason: 'Directory does not exist'});

    /* When */
    const result = await startIssueSessionWith(fake, REQUEST);

    /* Then */
    assert.deepEqual(result, {ok: false, reason: 'Directory does not exist'});
});

test('a start puts its session on screen unless asked not to', async () => {
    /* Given */
    const {fake, shown} = steps(PREPARED);

    /* When */
    await startIssueSessionWith(fake, REQUEST);
    const hidden = await startIssueSessionWith(fake, {...REQUEST, show: false});

    /* Then */
    assert.deepEqual(shown, [true, false]);
    assert.deepEqual(hidden, {ok: true, sessionId: 'new-session'});
});

test('a refusal over an existing branch passes on what is there, and the choice made about it reaches main', async () => {
    /* Given */
    const existing = {
        branch: '114-stage',
        worktreePath: null,
        main: false,
        changedFiles: 0,
        ahead: 0,
        sessionId: 'earlier',
    };
    const requests: unknown[] = [];
    const {fake} = steps({ok: false, reason: 'Branch 114-stage already exists', existing});
    const prepare = fake.prepare;
    fake.prepare = async (request) => {
        requests.push(request.existing);
        return prepare(request);
    };

    /* When */
    const refused = await startIssueSessionWith(fake, REQUEST);
    await startIssueSessionWith(fake, {...REQUEST, existing: 'reuse'});

    /* Then */
    assert.deepEqual(refused, {ok: false, reason: 'Branch 114-stage already exists', existing});
    assert.deepEqual(requests, [undefined, 'reuse']);
});
