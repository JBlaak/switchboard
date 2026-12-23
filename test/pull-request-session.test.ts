/** Which session a message about a PR goes to, and how: typed, resumed, or a new one on its branch. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PullRequestSession} from '../src/application/services/workforce/pull-request-session';
import type {IssueSessionCandidate} from '../src/application/services/issue-session-service';
import type {OpenSessionRequest} from '../src/application/services/session-launcher';
import type {BranchWorktreeRequest, BranchWorktreeResult} from '../src/application/services/support/branch-worktrees';
import {fakeTimers, silentLog} from './support/fakes';
import {isReviewTitle} from '../src/domain/session/errand-shelf';
import {FakeUserReviews, storyNote} from './support/review-page';

const MESSAGE = {repository: 'acme/web', number: 7, url: 'https://github.com/acme/web/pull/7', text: 'Rename it.'};

function session(sessionId: string, fields: Partial<IssueSessionCandidate> = {}): IssueSessionCandidate {
    return {
        sessionId,
        projectPath: '/code/web',
        folder: '-code-web',
        activeAt: 1,
        pullRequests: [{number: 7, url: MESSAGE.url, repository: 'Acme/Web'}],
        ...fields,
    };
}

function setup(sessions: IssueSessionCandidate[], options: {branches?: Record<string, string[]>} = {}) {
    const running = new Map<string, 'idle' | 'busy'>();
    const sent: [string, string][] = [];
    const opened: OpenSessionRequest[] = [];
    const idle = new Set<() => void>();
    const exits = new Set<() => void>();
    const prepares: BranchWorktreeRequest[] = [];
    const worktree: {first: BranchWorktreeResult | null} = {first: null};
    const missing = new Set<string>();
    const rows: [string, string][] = [];
    const workers = new Set<string>();
    const github = new FakeUserReviews();
    const timers = fakeTimers();
    const service = new PullRequestSession({
        sessions: () => sessions,
        notTheirs: (id) => workers.has(id),
        prompter: {
            runningId: (id) => (running.has(id) ? id : null),
            isBusy: (id) => running.get(id) !== 'idle',
            onIdle: (_id, fn) => {
                idle.add(fn);
                return {dispose: () => idle.delete(fn)};
            },
            onExit: (_id, fn) => {
                exits.add(fn);
                return {dispose: () => exits.delete(fn)};
            },
            send: (id, text) => sent.push([id, text]),
        },
        launcher: {
            open: (request) => {
                opened.push(request);
                running.set(request.sessionId, 'busy');
                return Promise.resolve({ok: true as const, reattached: false});
            },
        },
        optionsFor: () => ({permissionMode: 'auto', worktree: true}),
        worktrees: {
            branchesOf: (candidate) => Promise.resolve(options.branches?.[candidate.sessionId] ?? []),
            prepare: (request) => {
                prepares.push(request);
                const first = prepares.length === 1 ? worktree.first : null;
                return Promise.resolve(
                    first ?? {ok: true, worktreePath: '/wt', branch: request.branch, reused: false, warnings: []},
                );
            },
        },
        checkoutOf: () => Promise.resolve('/code/web'),
        git: {fetchBranch: () => Promise.resolve({ok: true})},
        github,
        exists: (path) => !missing.has(path),
        agentlessRemote: () => true,
        renderer: {sessionStarted: (...row) => rows.push(row)},
        ids: {newId: () => 'new-1'},
        timers,
        log: silentLog,
    });
    return {service, running, sent, opened, rows, idle, prepares, worktree, missing, workers, github, timers};
}

/** Until the service waits for something the test has to do. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('the running session that worked on the branch gets it, not a newer one that only linked the PR', async () => {
    /* Given */
    const {service, running, sent, opened} = setup([session('wrote'), session('linked', {activeAt: 9})], {
        branches: {wrote: ['dark-mode'], linked: ['main']},
    });
    running.set('wrote', 'idle').set('linked', 'idle');

    /* When */
    const result = await service.send(MESSAGE);

    /* Then */
    assert.deepEqual(result, {ok: true});
    assert.deepEqual(sent, [['wrote', 'Rename it.']]);
    assert.equal(opened.length, 0);
});

test('a session in the middle of a turn is not typed to', async () => {
    /* Given */
    const {service, running, sent} = setup([session('wrote')]);
    running.set('wrote', 'busy');

    /* When */
    const result = await service.send(MESSAGE);

    /* Then */
    assert.ok('error' in result && /is working/.test(result.error));
    assert.deepEqual(sent, []);
});

test('one that ended is resumed, and typed to once it is at its prompt', async () => {
    /* Given */
    const {service, running, sent, opened, idle} = setup([session('wrote', {archived: true})]);

    /* When */
    const sending = service.send(MESSAGE);
    await settled();
    const before = sent.length;
    running.set('wrote', 'idle');
    for (const fn of [...idle]) fn();
    const result = await sending;

    /* Then */
    assert.equal(before, 0);
    assert.deepEqual(result, {ok: true});
    assert.deepEqual([opened[0].sessionId, opened[0].isNew], ['wrote', false]);
    assert.deepEqual(sent, [['wrote', 'Rename it.']]);
});

test('a resumed session that never gets to its prompt is sent nothing', async () => {
    /* Given */
    const {service, sent, timers} = setup([session('wrote')]);

    /* When */
    const sending = service.send(MESSAGE);
    await settled();
    timers.tick();
    const result = await sending;

    /* Then */
    assert.ok('error' in result && /Nothing was sent/.test(result.error));
    assert.deepEqual(sent, []);
});

test('without a session to reach, a new one starts on the branch with the message', async () => {
    /* Given */
    const {service, opened, prepares, missing, workers} = setup([
        session('gone', {projectPath: '/code/gone'}),
        session('patricia'),
    ]);
    missing.add('/code/gone');
    workers.add('patricia');

    /* When */
    const result = await service.send(MESSAGE);

    /* Then */
    assert.deepEqual(result, {ok: true});
    assert.deepEqual([prepares[0].root, prepares[0].branch], ['/code/web', 'dark-mode']);
    assert.deepEqual(await prepares[0].base!('main'), {base: 'origin/dark-mode', warnings: []});
    assert.deepEqual([opened[0].sessionId, opened[0].projectPath, opened[0].isNew], ['new-1', '/wt', true]);
    assert.equal(opened[0].options?.worktree, undefined);
    assert.match(String(opened[0].options?.initialPrompt), /origin\/dark-mode[\s\S]*\n\nRename it\.$/);
});

test('a session that worked on the branch without opening the PR gets it too', async () => {
    /* Given */
    const {service, running, sent, opened, worktree} = setup([session('by-hand', {pullRequests: []})]);
    running.set('by-hand', 'idle');
    worktree.first = {
        ok: false,
        reason: 'Branch dark-mode already exists',
        existing: {
            branch: 'dark-mode',
            worktreePath: null,
            main: false,
            changedFiles: 0,
            ahead: 1,
            sessionId: 'by-hand',
        },
    };

    /* When */
    const result = await service.send(MESSAGE);

    /* Then */
    assert.deepEqual(result, {ok: true});
    assert.deepEqual(sent, [['by-hand', 'Rename it.']]);
    assert.equal(opened.length, 0);
});

test('a branch in a fork starts nothing', async () => {
    /* Given */
    const {service, github, opened} = setup([]);
    github.now = {...github.now!, headRepository: 'someone/web'};

    /* When */
    const result = await service.send(MESSAGE);

    /* Then */
    assert.ok('error' in result && /fork/.test(result.error));
    assert.equal(opened.length, 0);
});

const FIX = {story: storyNote({owner: 'colleague'}), instructions: ' Rename it.\nAnd test it. '};

test('a Fix starts a new session on the branch, also when the one that wrote the PR is there, and gives it a row', async () => {
    /* Given */
    const {service, running, sent, opened, rows, prepares} = setup([session('wrote')]);
    running.set('wrote', 'idle');

    /* When */
    const result = await service.fix(FIX);

    /* Then */
    assert.deepEqual(result, {ok: true});
    assert.deepEqual(sent, []);
    assert.deepEqual([prepares[0].root, prepares[0].branch, prepares[0].existing], ['/code/web', 'dark-mode', 'reuse']);
    assert.deepEqual(await prepares[0].base!('main'), {base: 'origin/dark-mode', warnings: []});
    assert.deepEqual([opened[0].sessionId, opened[0].projectPath, opened[0].isNew], ['new-1', '/wt', true]);
    assert.equal(opened[0].options?.worktree, undefined);
    assert.deepEqual(rows, [['new-1', '/wt']]);
});

test("a Fix session starts on the PR and the user's words, under a title the sidebar does not take for a review", async () => {
    /* Given */
    const {service, opened} = setup([]);

    /* When */
    await service.fix(FIX);

    /* Then */
    const prompt = String(opened[0].options?.initialPrompt);
    assert.match(prompt, /^Fix pull request #7 of acme\/web\n/);
    assert.match(prompt, /a colleague's pull request: https:\/\/github\.com\/acme\/web\/pull\/7/);
    assert.match(prompt, /\n\nRename it\.\nAnd test it\.\n\n/);
    assert.match(prompt, /git push origin HEAD:dark-mode/);
    assert.equal(isReviewTitle(prompt), false);
});

test('a Fix waits for a session in the middle of a turn in that worktree, not for one at its prompt', async () => {
    /* Given */
    const {service, running, opened} = setup([session('there', {projectPath: '/wt/app'})]);
    running.set('there', 'busy');

    /* When */
    const busy = await service.fix(FIX);
    running.set('there', 'idle');
    const idle = await service.fix(FIX);

    /* Then */
    assert.ok('error' in busy && /is working in its worktree/.test(busy.error));
    assert.deepEqual(idle, {ok: true});
    assert.equal(opened.length, 1);
});

test('a Fix on a fork, a closed PR, or one GitHub cannot say anything of starts nothing', async () => {
    /* Given */
    const {service, github, opened, prepares} = setup([]);
    const now = github.now!;
    github.next.push({...now, headRepository: 'someone/web'}, {...now, state: 'merged'}, null);

    /* When */
    const results = [await service.fix(FIX), await service.fix(FIX), await service.fix(FIX)];

    /* Then */
    const why = results.map((result) => ('error' in result ? result.error : ''));
    assert.match(why[0], /fork/);
    assert.match(why[1], /is merged/);
    assert.match(why[2], /could not be read/);
    assert.deepEqual([opened.length, prepares.length], [0, 0]);
});
