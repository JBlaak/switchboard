/** The review page's service: what it keeps, sends, lands and posts. Nothing here reaches GitHub. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ReviewPageService} from '../src/application/services/workforce/review-page-service';
import {WorkforceService} from '../src/application/services/workforce/workforce-service';
import {WorkerJobRegistry} from '../src/application/services/workforce/worker-job-registry';
import type {LandResult} from '../src/application/services/merge-manager-service';
import type {PullRequestFix, PullRequestMessage} from '../src/application/services/workforce/pull-request-session';
import type {WorkerDraftRequest, WorkerDraftResult} from '../src/application/services/workforce/worker-runs';
import type {ReviewActionResult, ReviewPageView} from '../src/domain/workforce/review-page';
import type {StoryNote} from '../src/domain/workforce/review-story';
import {silentLog} from './support/fakes';
import {MemoryWorkforceStore, memorySettings} from './support/workforce';
import {
    BASE,
    FakeUserReviews,
    HEAD,
    MemoryReviewStore,
    NEWER,
    changedFile,
    noteWith,
    raiseOf,
    storyNote,
} from './support/review-page';

const NOW = 1_700_000_000_000;
const PATCH = '@@ -1,3 +1,4 @@\n one\n+two\n three\n four';

function setup(fields: Partial<StoryNote> = {}) {
    const notes = new MemoryWorkforceStore();
    notes.save(noteWith(storyNote(fields)));
    const archived: string[] = [];
    const workforce = new WorkforceService({
        store: notes,
        settings: memorySettings({'workforce.hired': ['reviewer']}),
        switches: () => ({bug: false, issue: false, merge: false, schedule: false}),
        jobs: new WorkerJobRegistry(),
        archive: (sessionId) => archived.push(sessionId),
        renderer: {workforceChanged: () => {}},
        clock: {now: () => NOW},
        ids: {newId: () => 'id'},
        log: silentLog,
    });
    const store = new MemoryReviewStore();
    const github = new FakeUserReviews();
    github.files.set(HEAD, [changedFile('src/a.ts', PATCH)]);
    const messages: PullRequestMessage[] = [];
    const fixes: PullRequestFix[] = [];
    const lands: unknown[][] = [];
    const drafts: WorkerDraftRequest[] = [];
    const answers = {
        send: {ok: true} as ReviewActionResult,
        fix: {ok: true} as ReviewActionResult,
        land: {ok: true, landed: {} as never} as LandResult,
        draft: {ok: true, text: ' Because. '} as unknown as WorkerDraftResult,
    };
    const prepared: unknown[][] = [];
    const service = new ReviewPageService({
        store,
        github,
        workforce,
        session: {
            send: (message) => {
                messages.push(message);
                return Promise.resolve(answers.send);
            },
            fix: (request) => {
                fixes.push(request);
                return Promise.resolve(answers.fix);
            },
        },
        merging: {
            land: (...args) => {
                lands.push(args);
                return Promise.resolve(answers.land);
            },
        },
        runs: {
            draft: (request) => {
                drafts.push(request);
                return Promise.resolve(answers.draft);
            },
        },
        memory: {promptBlock: () => 'memory'},
        checkoutOf: () => Promise.resolve('/code/web'),
        git: {
            blob: (_root, revision, path) =>
                Promise.resolve(revision === HEAD && path === 'src/a.ts' ? new TextEncoder().encode('one\n') : null),
        },
        exists: () => true,
        screenshots: {read: (folder, name) => (name === 'settings.png' ? new TextEncoder().encode(folder) : null)},
        prepare: (...args) => {
            prepared.push(args);
            return Promise.resolve({ok: true});
        },
        prepareEnded: (repository, number) => Promise.resolve({error: `${repository}#${number}: its 60 min limit`}),
        clock: {now: () => NOW},
        log: silentLog,
    });
    const page = async (): Promise<ReviewPageView> => {
        const view = await service.reviewPage('n1');
        assert.ok(!('error' in view), JSON.stringify(view));
        return view;
    };
    return {
        service,
        page,
        notes,
        workforce,
        store,
        github,
        messages,
        fixes,
        lands,
        drafts,
        answers,
        prepared,
        archived,
    };
}

const colleague = {owner: 'colleague'} as const;

function errorOf(result: object): string {
    assert.ok('error' in result, JSON.stringify(result));
    return String(result.error);
}

// ── Reading and keeping ──

test('what the user agreed to and raised is on the page the next time', async () => {
    /* Given */
    const {service, page} = setup();

    /* When */
    const agreed = await service.reviewAgree('n1', 'd1', true);
    const raised = await service.reviewRaise('n1', raiseOf());
    const view = await page();

    /* Then */
    assert.deepEqual([agreed, raised], [{ok: true}, {ok: true}]);
    assert.deepEqual(view.state.agreed, [`${HEAD}:d1`]);
    assert.deepEqual(view.state.raises, [raiseOf()]);
    assert.equal(view.newerHead, null);
    assert.deepEqual(view.files, [{...changedFile('src/a.ts', PATCH), changedSinceSeen: []}]);
});

test('the page has the issues its own pull request closes', async () => {
    /* Given */
    const {page, github} = setup();
    const issue = {repository: 'acme/planning', number: 12};
    github.closes = [
        {number: 8, closes: [{repository: 'acme/web', number: 99}]},
        {number: 7, closes: [issue]},
    ];

    /* When */
    const view = await page();

    /* Then */
    assert.deepEqual(view.issues, [issue]);
});

test('issues that cannot be read leave the rest of the page as it is', async () => {
    for (const closes of [null, new Error('rate limited')]) {
        /* Given */
        const {page, github} = setup();
        github.closes = closes;

        /* When */
        const view = await page();

        /* Then */
        assert.deepEqual(view.issues, []);
        assert.equal(view.files?.length, 1);
    }
});

test('a stored state that cannot be read is left alone by every action', async () => {
    /* Given */
    const {service, store, github, messages} = setup();
    store.rows.set('acme/web#7', 'damaged');

    /* When */
    const results = [
        await service.reviewPage('n1'),
        await service.reviewAgree('n1', 'd1', true),
        await service.reviewRaise('n1', raiseOf()),
        await service.reviewSendToSession('n1', HEAD, 'Please.'),
    ];
    service.closed([{repository: 'acme/web', number: 7}]);

    /* Then */
    for (const result of results) assert.match(errorOf(result), /could not be read/);
    assert.equal(store.rows.get('acme/web#7'), 'damaged');
    assert.equal(messages.length + github.submitted.length, 0);
});

test('after a push the hunks that changed since the user acted are marked, also once they act on it', async () => {
    /* Given */
    const {service, page, notes, workforce, github} = setup();
    await service.reviewAgree('n1', 'd1', true);
    github.now = {...github.now!, headSha: NEWER};
    github.files.set(NEWER, [changedFile('src/a.ts', PATCH.replace('+two', '+2'))]);

    /* When */
    const before = await page();
    workforce.putUp({...notes.notes.get('n1')!, draft: storyNote({headSha: NEWER})});
    const after = await page();
    await service.reviewAgree('n1', 'd1', true);
    const acted = await page();

    /* Then */
    assert.equal(before.newerHead, NEWER);
    assert.deepEqual(after.files?.[0].changedSinceSeen, [1]);
    assert.equal(after.newerHead, null);
    assert.equal(acted.state.lastSeenSha, HEAD);
    assert.deepEqual(acted.files?.[0].changedSinceSeen, [1]);
});

test('GitHub that cannot be read leaves the page without files, not without the story', async () => {
    /* Given */
    const {github, page} = setup();
    github.now = null;
    github.files.clear();

    /* When */
    const view = await page();

    /* Then */
    assert.equal(view.files, null);
    assert.equal(view.newerHead, null);
    assert.equal(view.note.prTitle, 'Dark mode');
});

test('a raise written on another head is refused, but an older one can still be reworded', async () => {
    /* Given */
    const {service, notes, workforce, page} = setup();
    await service.reviewRaise('n1', raiseOf());
    workforce.putUp({...notes.notes.get('n1')!, draft: storyNote({headSha: NEWER})});

    /* When */
    const late = await service.reviewRaise('n1', raiseOf({id: 'r2'}));
    const reworded = await service.reviewRaise('n1', raiseOf({body: 'Rename it.'}));

    /* Then */
    assert.match(errorOf(late), /moved on/);
    assert.deepEqual(reworded, {ok: true});
    assert.deepEqual((await page()).state.raises, [raiseOf({body: 'Rename it.'})]);
});

test('what the user does while the earlier diff is read is on the page that comes back', async () => {
    /* Given */
    const {service, page, notes, workforce, github} = setup();
    await service.reviewAgree('n1', 'd1', true);
    workforce.putUp({...notes.notes.get('n1')!, draft: storyNote({headSha: NEWER})});
    github.now = {...github.now!, headSha: NEWER};
    github.files.set(NEWER, []);
    const compared = github.comparedFiles.bind(github);
    github.comparedFiles = async (repository, base, head) => {
        if (head === HEAD) await service.reviewAgree('n1', 'd1', true);
        return compared(repository, base, head);
    };

    /* When */
    const view = await page();

    /* Then */
    assert.deepEqual(view.state.agreed, [`${HEAD}:d1`, `${NEWER}:d1`]);
});

test('files and screenshots are served by name, never by a way out', async () => {
    /* Given */
    const {service} = setup();

    /* When */
    const text = await service.reviewFileText('n1', 'src/a.ts');
    const out = await service.reviewFileText('n1', '../src/a.ts');
    const picture = await service.reviewScreenshot('n1', 'settings.png');
    const other = await service.reviewScreenshot('n1', '../settings.png');

    /* Then */
    assert.equal(text, 'one\n');
    assert.equal(out, null);
    assert.equal(picture, 'data:image/png;base64,' + Buffer.from(`acme-web-7/${HEAD}`).toString('base64'));
    assert.equal(other, null);
});

// ── The user's own PR ──

test('sending gives the session every raise at once and takes them off the page', async () => {
    /* Given */
    const {service, page, messages} = setup();
    await service.reviewRaise('n1', raiseOf());

    /* When */
    const sent = await service.reviewSendToSession('n1', HEAD, 'Thanks.');

    /* Then */
    assert.deepEqual(sent, {ok: true});
    assert.equal(messages.length, 1);
    assert.match(messages[0].text, /src\/a\.ts:2\n {3}Rename this\.\n\nThanks\.$/);
    assert.deepEqual((await page()).state.raises, []);
});

test('a message that did not arrive keeps the raises', async () => {
    /* Given */
    const {service, page, answers} = setup();
    await service.reviewRaise('n1', raiseOf());
    answers.send = {error: 'Its session is working.'};

    /* When */
    const sent = await service.reviewSendToSession('n1', HEAD, '');

    /* Then */
    assert.deepEqual(sent, {error: 'Its session is working.'});
    assert.equal((await page()).state.raises.length, 1);
});

test('landing hands the own PR to the Merge manager and ends the note with its link', async () => {
    /* Given */
    const {service, lands, workforce, archived} = setup();

    /* When */
    const landed = await service.reviewLand('n1', HEAD);

    /* Then */
    assert.deepEqual(landed, {ok: true});
    assert.deepEqual(lands, [['acme/web', 7, {ownOnly: true}]]);
    const note = workforce.note('n1')!;
    assert.deepEqual([note.state, note.outcome, note.sentLink], ['done', 'sent', 'https://github.com/acme/web/pull/7']);
    assert.deepEqual(archived, ['patricia-1']);
});

test('landing stops when the head on GitHub is not the one the user read, or cannot be read', async () => {
    /* Given */
    const {service, github, lands, workforce} = setup();
    github.next.push({...github.now!, headSha: NEWER}, null);

    /* When */
    const pushed = await service.reviewLand('n1', HEAD);
    const unread = await service.reviewLand('n1', HEAD);

    /* Then */
    assert.match(errorOf(pushed), /New commits came in/);
    assert.match(errorOf(unread), /could not be read/);
    assert.deepEqual(lands, []);
    assert.equal(workforce.note('n1')!.state, 'for-you');
});

test('nothing is landed, sent or posted for a story that came in after the one the user read', async () => {
    /* Given */
    const own = setup({headSha: NEWER});
    const other = setup({...colleague, headSha: NEWER});
    for (const {github} of [own, other]) github.now = {...github.now!, headSha: NEWER};
    other.github.files.set(NEWER, []);

    /* When */
    const results = [
        await own.service.reviewLand('n1', HEAD),
        await own.service.reviewSendToSession('n1', HEAD, 'Hi.'),
        await other.service.reviewPost('n1', HEAD, 'APPROVE', ''),
    ];

    /* Then */
    for (const result of results) assert.match(errorOf(result), /New commits came in since you read it/);
    assert.equal(own.lands.length + own.messages.length + other.github.submitted.length, 0);
});

test('a refused land leaves the note for the user', async () => {
    /* Given */
    const {service, answers, workforce} = setup();
    answers.land = {ok: false, reason: 'Mark it ready for review first'};

    /* When */
    const landed = await service.reviewLand('n1', HEAD);

    /* Then */
    assert.deepEqual(landed, {error: 'Mark it ready for review first'});
    assert.equal(workforce.note('n1')!.state, 'for-you');
});

test("own and colleagues' pull requests each take only their own actions", async () => {
    /* Given */
    const own = setup();
    const other = setup(colleague);

    /* When */
    const posted = await own.service.reviewPost('n1', HEAD, 'APPROVE', '');
    const landed = await other.service.reviewLand('n1', HEAD);
    const sent = await other.service.reviewSendToSession('n1', HEAD, 'Hi.');

    /* Then */
    for (const result of [posted, landed, sent]) assert.match(errorOf(result), /your own pull request/);
    assert.equal(own.github.submitted.length + other.lands.length + other.messages.length, 0);
});

// ── Posting ──

test('one review goes out on the head the user read, with every comment, and ends the note', async () => {
    /* Given */
    const {service, github, workforce, store} = setup(colleague);
    await service.reviewRaise('n1', raiseOf());
    await service.reviewRaise(
        'n1',
        raiseOf({id: 'r2', anchor: {path: 'src/z.ts', startLine: 9, endLine: 9}, body: 'And here.'}),
    );

    /* When */
    const posted = await service.reviewPost('n1', HEAD, 'REQUEST_CHANGES', 'Two things.');

    /* Then */
    assert.deepEqual(posted, {ok: true});
    assert.deepEqual(github.submitted, [
        {
            headSha: HEAD,
            verdict: 'REQUEST_CHANGES',
            body: 'Two things.\n\n`src/z.ts:9`\n\nAnd here.',
            comments: [{path: 'src/a.ts', line: 2, startLine: null, body: 'Rename this.'}],
        },
    ]);
    assert.equal(workforce.note('n1')!.sentLink, 'https://github.com/acme/web/pull/7#review-1');
    const kept = store.read({repository: 'acme/web', number: 7});
    assert.ok(kept.kind === 'found');
    assert.deepEqual([kept.review.state.raises, kept.review.state.unconfirmedPost], [[], null]);
});

test('a head that moves right before the request posts nothing', async () => {
    /* Given */
    const {service, github, page} = setup(colleague);
    github.next.push(github.now, {...github.now!, headSha: NEWER});

    /* When */
    const posted = await service.reviewPost('n1', HEAD, 'APPROVE', 'Good.');

    /* Then */
    assert.match(errorOf(posted), /newer commits/);
    assert.equal(github.submitted.length, 0);
    assert.equal((await page()).state.unconfirmedPost, null);
});

test('a comment written on another head stops the review', async () => {
    /* Given */
    const {service, github, notes, workforce} = setup(colleague);
    await service.reviewRaise('n1', raiseOf());
    workforce.putUp({...notes.notes.get('n1')!, draft: storyNote({...colleague, headSha: NEWER})});
    github.now = {...github.now!, headSha: NEWER};
    github.files.set(NEWER, []);

    /* When */
    const posted = await service.reviewPost('n1', NEWER, 'COMMENT', 'Hi.');

    /* Then */
    assert.match(errorOf(posted), /^1 comment was written on an older commit/);
    assert.equal(github.submitted.length, 0);
});

test('a review GitHub never answered for is written down first and not posted again', async () => {
    /* Given */
    const {service, github, page, store, workforce} = setup(colleague);
    await service.reviewRaise('n1', raiseOf());
    let during = '';
    github.whileSubmitting = () => (during = store.rows.get('acme/web#7') ?? '');
    github.answer = {kind: 'unanswered', reason: 'timed out'};

    /* When */
    const posted = await service.reviewPost('n1', HEAD, 'COMMENT', '');
    const again = await service.reviewPost('n1', HEAD, 'COMMENT', '');

    /* Then */
    assert.match(during, /"unconfirmedPost":\{"headSha"/);
    assert.match(errorOf(posted), /did not answer/);
    assert.match(errorOf(again), /Say whether it arrived/);
    assert.equal(github.submitted.length, 1);
    assert.deepEqual((await page()).state.unconfirmedPost, {headSha: HEAD, at: NOW});
    assert.equal(workforce.note('n1')!.state, 'for-you');
});

test("the user's answer settles it: arrived ends the note, not arrived lets them post again", async () => {
    /* Given */
    const arrived = setup(colleague);
    const lost = setup(colleague);
    for (const {service, github} of [arrived, lost]) {
        await service.reviewRaise('n1', raiseOf());
        github.answer = {kind: 'unanswered', reason: 'timed out'};
        await service.reviewPost('n1', HEAD, 'COMMENT', '');
        github.answer = {kind: 'posted', url: null};
    }

    /* When */
    const yes = await arrived.service.reviewPostArrived('n1', true);
    const no = await lost.service.reviewPostArrived('n1', false);
    const kept = (await lost.page()).state.raises.length;
    const again = await lost.service.reviewPost('n1', HEAD, 'COMMENT', '');

    /* Then */
    assert.deepEqual([yes, no, again], [{ok: true}, {ok: true}, {ok: true}]);
    assert.equal(arrived.workforce.note('n1')!.state, 'done');
    assert.deepEqual((await arrived.page()).state.raises, []);
    assert.equal(kept, 1);
    assert.equal(lost.github.submitted.length, 2);
    assert.equal(arrived.github.submitted.length, 1);
});

test('a review GitHub refused keeps the comments and can be posted again', async () => {
    /* Given */
    const {service, github, page} = setup(colleague);
    await service.reviewRaise('n1', raiseOf());
    github.answer = {kind: 'refused', reason: 'Unprocessable'};

    /* When */
    const posted = await service.reviewPost('n1', HEAD, 'COMMENT', '');

    /* Then */
    assert.match(errorOf(posted), /Unprocessable/);
    const {state} = await page();
    assert.deepEqual([state.raises.length, state.unconfirmedPost], [1, null]);
});

test('pressing Post twice posts once', async () => {
    /* Given */
    const {service, github} = setup(colleague);

    /* When */
    const [first, second] = await Promise.all([
        service.reviewPost('n1', HEAD, 'APPROVE', ''),
        service.reviewPost('n1', HEAD, 'APPROVE', ''),
    ]);

    /* Then */
    assert.deepEqual(first, {ok: true});
    assert.match(errorOf(second), /still on its way/);
    assert.equal(github.submitted.length, 1);
});

// ── Patricia ──

test('a question continues her session with read-only tools and only the user settings', async () => {
    /* Given */
    const {service, drafts} = setup();

    /* When */
    const answer = await service.reviewExplain('n1', 'Why?', {path: 'src/a.ts', startLine: 2, endLine: 2});

    /* Then */
    assert.deepEqual(answer, {answer: 'Because.'});
    assert.deepEqual(drafts[0].start, {
        kind: 'continue',
        sessionId: 'patricia-1',
        cwd: '/code/web/.claude/worktrees/worker-reviewer-1',
    });
    assert.deepEqual(drafts[0].onlyTools, ['Read', 'Grep', 'Glob']);
});

test('there is nobody to ask about a PR she did not prepare, but it can be prepared', async () => {
    /* Given */
    const {service, drafts, prepared} = setup({story: null, notPrepared: {why: 'idle', detail: null}});

    /* When */
    const answer = await service.reviewExplain('n1', 'Why?', null);
    const asked = await service.reviewPrepare('n1', true);
    const ended = await service.reviewPrepareEnded('n1');

    /* Then */
    assert.match(errorOf(answer), /has not read/);
    assert.equal(drafts.length, 0);
    assert.deepEqual(asked, {ok: true});
    assert.deepEqual(prepared, [['n1', {deep: true}]]);
    assert.deepEqual(ended, {error: 'acme/web#7: its 60 min limit'});
});

// ── Forgetting ──

test('what was kept of a PR goes when it closed, and stays when GitHub cannot say', async () => {
    /* Given */
    const {service, store, github} = setup();
    await service.reviewAgree('n1', 'd1', true);
    const open = github.now!;

    /* When */
    github.now = null;
    await service.sweepClosed();
    const unknown = store.rows.size;
    github.now = {...open, state: 'closed', baseSha: BASE};
    await service.sweepClosed();

    /* Then */
    assert.equal(unknown, 1);
    assert.equal(store.rows.size, 0);
});

// ── Fix ──

test("a Fix goes to a new session with the PR and the user's words, on a colleague's PR too, and the note stays", async () => {
    for (const owner of ['own', 'colleague'] as const) {
        /* Given */
        const {service, workforce, fixes, messages} = setup({owner});

        /* When */
        const result = await service.reviewFix('n1', HEAD, 'Add a test.');

        /* Then */
        assert.deepEqual(result, {ok: true});
        assert.deepEqual(
            fixes.map(({story, instructions}) => [story.repository, story.number, story.owner, instructions]),
            [['acme/web', 7, owner, 'Add a test.']],
        );
        assert.deepEqual(messages, []);
        assert.equal(workforce.note('n1')!.state, 'for-you');
    }
});

test('a Fix without instructions, on another head, or while one is starting is refused', async () => {
    /* Given */
    const {service, fixes} = setup();

    /* When */
    const empty = await service.reviewFix('n1', HEAD, '  ');
    const moved = await service.reviewFix('n1', NEWER, 'Add a test.');
    const [first, second] = await Promise.all([
        service.reviewFix('n1', HEAD, 'Add a test.'),
        service.reviewFix('n1', HEAD, 'Add a test.'),
    ]);

    /* Then */
    assert.match(errorOf(empty), /Say what should change/);
    assert.match(errorOf(moved), /New commits came in/);
    assert.deepEqual(first, {ok: true});
    assert.match(errorOf(second), /still on its way/);
    assert.equal(fixes.length, 1);
});
