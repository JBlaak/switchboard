/** Patricia · Reviewer (#575): what she picks up, how deep, when a note is settled or stale, and what is posted. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {GhCli} from '../src/infrastructure/github/gh-cli';
import type {GhResult} from '../src/infrastructure/github/gh-cli';
import {
    AUTOMATED_REVIEW,
    REVIEW_REQUESTS_SEARCH,
    isReviewDraft,
    isSettled,
    needsDeepReview,
    requestGone,
    reviewSource,
    stackBottoms,
    storyNoteInput,
} from '../src/domain/workforce/reviewer';
import type {ReviewRequest, ReviewRequests, StackedPullRequest} from '../src/domain/workforce/reviewer';
import type {StoryNote} from '../src/domain/workforce/review-story';
import {
    postedReviewUrl,
    preparationQuery,
    reviewPath,
    reviewPayload,
    toPreparationFacts,
    toReviewRequests,
} from '../src/infrastructure/github/gh-reviews';
import type {Note} from '../src/domain/workforce/notes';

const NOW = 1_700_000_000_000;

function request(number: number, fields: Partial<ReviewRequest> = {}): ReviewRequest {
    return {
        repository: 'acme/web',
        number,
        title: `Change ${number}`,
        url: `https://github.com/acme/web/pull/${number}`,
        author: 'jane',
        headSha: `head${number}`,
        isDraft: false,
        headRef: `branch-${number}`,
        baseRef: 'main',
        crossRepository: false,
        updatedAt: NOW,
        ...fields,
    };
}

function note(source: {key: string; version: string | null}, fields: Partial<Note> = {}): Note {
    return {
        id: 'n1',
        worker: 'reviewer',
        kind: 'prepared',
        title: 'Review ready · #12',
        detail: '',
        draft: null,
        source,
        sessionId: null,
        createdAt: NOW - 60_000,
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

function search(requests: ReviewRequest[], complete = true, readAt = NOW): ReviewRequests & {readAt: number} {
    return {requests, complete, readAt};
}

function storyNote(fields: Partial<StoryNote> = {}): StoryNote {
    return {
        kind: 'story',
        owner: 'colleague',
        repository: 'acme/web',
        number: 12,
        prTitle: 'Dark mode',
        url: 'https://github.com/acme/web/pull/12',
        author: 'jane',
        headSha: 'head12',
        baseSha: null,
        checks: 'success',
        above: 0,
        worktree: null,
        story: {
            headline: 'The page follows the system theme.',
            quick: null,
            answers: [],
            behaviours: [],
            decisions: [],
            findings: [],
            diagram: null,
        },
        notPrepared: null,
        screenshots: [],
        ...fields,
    };
}

// ── Picking up ──

test('a PR is one source at its head commit, whatever the case of its repository', () => {
    /* Given */
    const pr = request(12, {repository: 'Acme/Web'});

    /* When */
    const source = reviewSource(pr);

    /* Then */
    assert.deepEqual(source, {key: 'review:acme/web#12', version: 'head12'});
});

test('a stack is its bottom PR with the number above it; a fork with the same branch name is no stack', () => {
    /* Given */
    const pr = (number: number, headRef: string, baseRef: string, extra: Partial<StackedPullRequest> = {}) => ({
        repository: 'acme/web',
        number,
        headRef,
        baseRef,
        crossRepository: false,
        ...extra,
    });
    const prs = [
        pr(3, 'c', 'b'),
        pr(1, 'a', 'main'),
        pr(2, 'b', 'a'),
        pr(4, 'main', 'main', {crossRepository: true}),
        pr(5, 'e', 'a', {repository: 'acme/api'}),
    ];

    /* When */
    const bottoms = stackBottoms(prs);

    /* Then */
    assert.deepEqual(
        bottoms.map(({pr: bottom, above}) => [bottom.number, above]),
        [
            [1, 2],
            [4, 0],
            [5, 0],
        ],
    );
});

test('a PR from a long-lived branch is not a step of a stack: the PRs into that branch stand on their own', () => {
    /* Given */
    const onto = (number: number, headRef: string, baseRef: string) => ({
        ...{repository: 'acme/web', crossRepository: false},
        ...{number, headRef, baseRef},
    });
    const prs = [
        onto(1, 'develop', 'main'),
        onto(2, 'feature', 'develop'),
        onto(3, 'more', 'feature'),
        onto(4, 'release/2.0', 'main'),
        onto(5, 'fix', 'release/2.0'),
        onto(6, 'develop-login', 'main'),
        onto(7, 'login-tests', 'develop-login'),
    ];

    /* When */
    const bottoms = stackBottoms(prs);

    /* Then */
    assert.deepEqual(
        bottoms.map(({pr: bottom, above}) => [bottom.number, above]),
        [
            [1, 0],
            [2, 1],
            [4, 0],
            [5, 0],
            [6, 1],
        ],
    );
});

test('large changes and ones to sign-in, payments, migrations or Bluetooth are reviewed in full', () => {
    /* Given */
    const files = (...paths: string[]) => ({
        changedFiles: paths.length,
        files: paths.map((path) => ({path, lines: 5})),
    });

    /* When */
    const deep = [
        files('app/Http/Controllers/SignInController.php'),
        files('src/billing/total.ts'),
        files('database/migrations/2026_add_plan.php'),
        files('core/ble/GattQueue.kt'),
        {changedFiles: 1, files: [{path: 'src/a.ts', lines: 5_000}]},
        {changedFiles: 90, files: [{path: 'src/a.ts', lines: 5}]},
    ].map(needsDeepReview);
    const normal = [
        files('src/Designing.ts', 'src/author.ts'),
        files('docs/login.md', 'tests/Feature/LoginTest.php'),
        {changedFiles: 1, files: [{path: 'package-lock.json', lines: 9_000}]},
    ].map(needsDeepReview);

    /* Then */
    assert.deepEqual(deep, [true, true, true, true, true, true]);
    assert.deepEqual(normal, [false, false, false]);
});

test("the search's answer maps onto review requests, and says when it was all of them", () => {
    /* Given */
    const data = {
        search: {
            issueCount: 2,
            nodes: [
                {
                    number: 12,
                    title: 'Add dark mode',
                    url: 'https://github.com/acme/web/pull/12',
                    isDraft: false,
                    headRefOid: 'abc123',
                    headRefName: 'dark',
                    baseRefName: 'main',
                    isCrossRepository: true,
                    updatedAt: '2026-12-20T10:00:00Z',
                    repository: {nameWithOwner: 'acme/web'},
                    author: {login: 'jane'},
                },
                {
                    number: 13,
                    title: 'Ghost',
                    isDraft: true,
                    headRefOid: 'def456',
                    repository: {nameWithOwner: 'acme/api'},
                    author: null,
                },
                {},
            ],
        },
    };

    /* When */
    const read = toReviewRequests(data);

    /* Then */
    assert.deepEqual(read, {
        complete: true,
        requests: [
            {
                repository: 'acme/web',
                number: 12,
                title: 'Add dark mode',
                url: 'https://github.com/acme/web/pull/12',
                author: 'jane',
                headSha: 'abc123',
                isDraft: false,
                headRef: 'dark',
                baseRef: 'main',
                crossRepository: true,
                updatedAt: Date.parse('2026-12-20T10:00:00Z'),
            },
            {
                repository: 'acme/api',
                number: 13,
                title: 'Ghost',
                url: 'https://github.com/acme/api/pull/13',
                author: null,
                headSha: 'def456',
                isDraft: true,
                headRef: '',
                baseRef: '',
                crossRepository: false,
                updatedAt: 0,
            },
        ],
    });
    assert.equal(toReviewRequests({search: {issueCount: 40, nodes: []}})?.complete, false);
    assert.equal(toReviewRequests({}), null);
});

const SHA = 'a'.repeat(40);

/** A PR as `preparationQuery` reads it. */
function read(fields: Record<string, unknown> = {}) {
    return {
        nameWithOwner: 'acme/web',
        pullRequest: {
            number: 12,
            title: 'Dark mode',
            url: 'https://github.com/acme/web/pull/12',
            state: 'OPEN',
            isDraft: false,
            headRefOid: SHA,
            baseRefOid: 'b'.repeat(40),
            mergeable: 'MERGEABLE',
            reviewDecision: null,
            changedFiles: 1,
            author: {login: 'jane', organization: null},
            commits: {
                nodes: [{commit: {committedDate: '2026-12-20T10:00:00Z', statusCheckRollup: {state: 'SUCCESS'}}}],
            },
            reviewThreads: {nodes: []},
            reviews: {nodes: []},
            files: {nodes: [{path: 'src/a.ts', additions: 3, deletions: 1}]},
            ...fields,
        },
    };
}

test('the facts say whose PR it is: the user, a member of the organisation, or someone from outside', () => {
    /* Given */
    const data = {
        viewer: {login: 'Joris'},
        p0: read({author: {login: 'joris', organization: null}}),
        p1: read({author: {login: 'jane', organization: {login: 'MoveLab-Studio'}}}),
        p2: read({author: {login: 'eve', organization: null}}),
        p3: read({author: {login: 'dependabot'}}),
        p4: read({author: null}),
        p5: null,
        p6: read({headRefOid: '--upload-pack=x'}),
    };

    /* When */
    const facts = toPreparationFacts(data);

    /* Then */
    assert.deepEqual(
        facts.map((pr) => [pr.author, pr.own, pr.trusted]),
        [
            ['joris', true, true],
            ['jane', false, true],
            ['eve', false, false],
            ['dependabot', false, false],
            [null, false, false],
        ],
    );
});

test("open threads leave out the author's own unanswered notes, and an earlier automated review is seen", () => {
    /* Given */
    const thread = (isResolved: boolean, totalCount: number, body: string) => ({
        isResolved,
        comments: {totalCount, nodes: [{body}]},
    });
    const data = {
        viewer: {login: 'joris'},
        p0: read({
            reviewThreads: {
                nodes: [
                    thread(false, 1, 'Why not reuse it?'),
                    thread(true, 2, 'Solved.'),
                    thread(false, 1, "> 🤖 **Claude Code** · author's note"),
                ],
            },
            reviews: {nodes: [{body: 'Fine'}, {body: `${AUTOMATED_REVIEW}\n\nTwo problems.`}]},
        }),
    };

    /* When */
    const [facts] = toPreparationFacts(data);

    /* Then */
    assert.equal(facts.openThreads, 1);
    assert.equal(facts.automatedReview, true);
    assert.deepEqual(
        [facts.checks, facts.lastCommitAt, facts.files],
        ['success', Date.parse('2026-12-20T10:00:00Z'), [{path: 'src/a.ts', lines: 4}]],
    );
});

test('the facts of several PRs are one request, and a name that is not a repository is never put in it', () => {
    /* When */
    const query = preparationQuery([
        {repository: 'acme/web', number: 12},
        {repository: 'acme/web") { x }', number: 13},
        {repository: 'acme/api', number: 4},
    ]);

    /* Then */
    assert.match(query!, /p0: repository\(owner: "acme", name: "web"\).*pullRequest\(number: 12\)/);
    assert.match(query!, /p2: repository\(owner: "acme", name: "api"\).*pullRequest\(number: 4\)/);
    assert.ok(!query!.includes('p1:'));
    assert.equal(preparationQuery([{repository: 'nope', number: 1}]), null);
});

// ── Notes ──

test('a note says what the PR does and what is left, or why there is no story', () => {
    /* When */
    const told = storyNoteInput(storyNote(), 's1');
    const external = storyNoteInput(
        storyNote({story: null, checks: null, notPrepared: {why: 'external', detail: null}}),
        null,
    );

    /* Then */
    assert.deepEqual(
        [told.title, told.detail, told.source, told.sessionId],
        [
            '#12 · Dark mode',
            'The page follows the system theme. · CI green',
            {key: 'review:acme/web#12', version: 'head12'},
            's1',
        ],
    );
    assert.equal(external.detail, 'External author, not prepared');
});

test('a PR is settled by a story, a failed run, an external author or an answer, not by waiting', () => {
    /* Given */
    const source = {key: 'review:acme/web#12', version: 'head12'};
    const without = (why: 'failed' | 'external' | 'idle' | 'out-of-share') =>
        note(source, {draft: storyNote({story: null, notPrepared: {why, detail: null}})});

    /* When */
    const settled = [
        note(source, {draft: storyNote()}),
        without('failed'),
        without('external'),
        note(source, {state: 'done', outcome: 'dismissed'}),
    ].map((n) => isSettled(n, 'head12'));
    const open = [without('idle'), without('out-of-share'), note(source, {draft: {kind: 'review'}}), undefined].map(
        (n) => isSettled(n, 'head12'),
    );

    /* Then */
    assert.deepEqual(settled, [true, true, true, true]);
    assert.deepEqual(open, [false, false, false, false]);
    assert.equal(isSettled(note(source, {draft: storyNote()}), 'pushed'), false);
    assert.equal(isSettled(note(source, {state: 'done', outcome: 'stale'}), 'head12'), false);
});

test('a review request is gone once a full search after the note no longer has it; a push is not gone', () => {
    /* Given */
    const mine = note(reviewSource(request(12)));

    /* When */
    const gone = requestGone(mine, search([request(13)]));
    const kept = [
        requestGone(mine, search([request(12, {headSha: 'pushed'})])),
        requestGone(mine, null),
        requestGone(mine, search([], true, mine.createdAt - 1)),
        requestGone(mine, search([request(13)], false)),
    ];

    /* Then */
    assert.equal(gone, true);
    assert.deepEqual(kept, [false, false, false, false]);
});

// ── Posting ──

test('the posted review is exactly the draft: its summary, verdict and comments, on the commit it reviewed', () => {
    /* When */
    const payload = JSON.parse(
        reviewPayload({
            summary: 'Two problems.',
            verdict: 'REQUEST_CHANGES',
            comments: [{path: 'src/a.ts', line: 4, side: 'RIGHT', body: 'Off by one.'}],
            headSha: 'abc123',
        }),
    );

    /* Then */
    assert.equal(reviewPath('acme/web', 12), 'repos/acme/web/pulls/12/reviews');
    assert.deepEqual(payload, {
        commit_id: 'abc123',
        body: 'Two problems.',
        event: 'REQUEST_CHANGES',
        comments: [{path: 'src/a.ts', line: 4, side: 'RIGHT', body: 'Off by one.'}],
    });
    assert.equal(
        postedReviewUrl('{"html_url": "https://github.com/acme/web/pull/12#r1"}'),
        'https://github.com/acme/web/pull/12#r1',
    );
    assert.equal(postedReviewUrl('nope'), null);
});

test('only a review with a known verdict counts as a review draft', () => {
    /* Given */
    const draft = {
        kind: 'review',
        repository: 'acme/web',
        number: 12,
        url: 'u',
        author: null,
        headSha: 'abc',
        worktree: null,
        summary: 's',
        verdict: 'COMMENT',
        comments: [],
    };

    /* Then */
    assert.equal(isReviewDraft(draft), true);
    assert.equal(isReviewDraft({...draft, verdict: 'APPROVE'}), false);
    assert.equal(isReviewDraft({}), false);
    assert.equal(isReviewDraft(null), false);
});

test("gh is asked once, with the search for PRs waiting on the user's own review", async () => {
    /* Given */
    const calls: string[][] = [];
    const gh = new GhCli({
        run: async (args) => {
            calls.push([...args]);
            return {
                missing: false,
                code: 0,
                stdout: JSON.stringify({data: {search: {issueCount: 0, nodes: []}}}),
                stderr: '',
            };
        },
    });

    /* When */
    const read = await gh.reviewRequests();

    /* Then */
    assert.deepEqual(read, {requests: [], complete: true});
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('search=' + REVIEW_REQUESTS_SEARCH));
    assert.match(REVIEW_REQUESTS_SEARCH, /user-review-requested:@me/);
});

test('gh posts the review in one REST request from a private file it removes afterwards', async () => {
    /* Given */
    let seen: {args: string[]; body: unknown; file: string} | null = null;
    const gh = new GhCli({
        run: async (args): Promise<GhResult> => {
            const file = args[args.indexOf('--input') + 1];
            seen = {args: [...args], body: JSON.parse(readFileSync(file, 'utf8')), file};
            return {
                missing: false,
                code: 0,
                stdout: '{"html_url": "https://github.com/acme/web/pull/12#pullrequestreview-1"}',
                stderr: '',
            };
        },
    });

    /* When */
    const posted = await gh.postReview('acme/web', 12, {
        summary: 'One problem.',
        verdict: 'COMMENT',
        comments: [{path: 'src/a.ts', line: 4, side: 'RIGHT', body: '-f is not a flag here'}],
        headSha: 'abc1234',
    });

    /* Then */
    assert.deepEqual(posted, {ok: true, url: 'https://github.com/acme/web/pull/12#pullrequestreview-1'});
    assert.deepEqual(seen!.args.slice(0, 4), ['api', '--method', 'POST', 'repos/acme/web/pulls/12/reviews']);
    assert.deepEqual(seen!.body, {
        commit_id: 'abc1234',
        body: 'One problem.',
        event: 'COMMENT',
        comments: [{path: 'src/a.ts', line: 4, side: 'RIGHT', body: '-f is not a flag here'}],
    });
    assert.equal(existsSync(seen!.file), false);
});

test('gh posts no approval and nothing for a bad repository, and passes on why GitHub refused', async () => {
    /* Given */
    const calls: string[][] = [];
    const gh = new GhCli({
        run: async (args) => {
            calls.push([...args]);
            return {
                missing: false,
                code: 1,
                stdout: '{"message": "Validation Failed"}',
                stderr: 'gh: Validation Failed (HTTP 422)',
            };
        },
    });
    const review = {summary: 's', comments: [], headSha: 'abc1234'};

    /* When */
    const approve = await gh.postReview('acme/web', 12, {...review, verdict: 'APPROVE' as never});
    const bad = await gh.postReview('not a repo', 12, {...review, verdict: 'COMMENT'});
    const refused = await gh.postReview('acme/web', 12, {...review, verdict: 'COMMENT'});

    /* Then */
    assert.equal(approve.ok, false);
    assert.equal(bad.ok, false);
    assert.equal(calls.length, 1);
    assert.deepEqual(refused, {ok: false, reason: 'Validation Failed'});
});
