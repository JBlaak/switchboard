import {test} from 'node:test';
import assert from 'node:assert/strict';

import type {RepositoryPullRequest} from '../src/domain/project/overview';
import type {EnvironmentReach, ShipPiece} from '../src/domain/ship/model';
import {issueStage, pieceOf, pullRequestStage, type IssueFacts, type PieceStage} from '../src/domain/ship/pieces';

const REPO = 'JBlaak/switchboard';

const STAGING: EnvironmentReach = {
    name: 'staging',
    label: 'Staging',
    latestSuccessAt: '2026-11-26T12:00:00Z',
    failedAt: null,
    reached: [],
};
const PRODUCTION: EnvironmentReach = {
    name: 'production',
    label: 'Production',
    latestSuccessAt: '2026-11-25T12:00:00Z',
    failedAt: null,
    reached: [],
};
const RELEASE: EnvironmentReach = {
    name: 'release',
    label: 'Released',
    latestSuccessAt: '2026-11-25T12:00:00Z',
    failedAt: null,
    reached: [],
};

/** d done, N now, S stopped, . to do. */
function track(piece: ShipPiece): string {
    return piece.marks.map((mark) => ({done: 'd', now: 'N', stopped: 'S', todo: '.'})[mark]).join('');
}

function facts(fields: Partial<IssueFacts> = {}): IssueFacts {
    return {
        state: 'open',
        closedAs: null,
        updatedAt: '2026-11-20T12:00:00Z',
        planned: false,
        locked: false,
        blockedBy: null,
        session: false,
        claimed: false,
        openPullRequests: [],
        mergedPullRequests: [],
        ...fields,
    };
}

function pr(number: number, fields: Partial<RepositoryPullRequest> = {}, wait = {}): RepositoryPullRequest {
    return {
        repository: REPO,
        number,
        title: 'PR ' + number,
        state: 'open',
        draft: false,
        mine: true,
        headRef: 'branch-' + number,
        updatedAt: '2026-11-20T12:00:00Z',
        checks: {state: 'passing', failing: 0},
        review: 'approved',
        closes: [{repository: REPO, number: 1}],
        wait: {
            closedAt: null,
            failedChecks: [],
            cancelledChecks: [],
            reviewRequestedFromYou: false,
            reviewRequestedFromOthers: false,
            unresolvedThreads: 0,
            mergeable: 'mergeable',
            behindBase: null,
            ...wait,
        },
        queue: {
            url: '',
            baseRef: 'main',
            labels: [],
            automerge: null,
            requestedReviewers: [],
            approvedBy: [],
            checks: [],
        },
        ...fields,
    };
}

function issuePiece(issueFacts: IssueFacts, environments: EnvironmentReach[] = [STAGING, PRODUCTION]): ShipPiece {
    const stage = issueStage(issueFacts);
    assert.ok(stage, 'expected a stage');
    return pieceOf({kind: 'issue', repository: REPO, number: 1, title: 'Issue 1', stage}, environments);
}

function stagePiece(stage: PieceStage, environments: EnvironmentReach[] = [STAGING, PRODUCTION]): ShipPiece {
    return pieceOf({kind: 'issue', repository: REPO, number: 1, title: 'Issue 1', stage}, environments);
}

// ── Before a PR ──

test('an open issue in no plan and unlabelled is an idea', () => {
    /* Given */
    const issue = facts();

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'N........');
    assert.equal(piece.at, 0);
    assert.equal(piece.state, 'moving');
    assert.equal(piece.now, 'No plan yet');
    assert.equal(piece.key, REPO + '#1');
    assert.equal(piece.pullRequest, null);
});

test('an issue in a plan, or labelled ready-for-agent, is planned', () => {
    /* Given */
    const issue = facts({planned: true});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'dN.......');
    assert.equal(piece.at, 1);
    assert.equal(piece.now, 'Planned');
});

test('a locked plan issue is stopped at Planned, blocked by its blocker', () => {
    /* Given */
    const issue = facts({planned: true, locked: true, blockedBy: 216});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'dS.......');
    assert.equal(piece.state, 'stopped');
    assert.equal(piece.stop, 'blocked');
    assert.equal(piece.now, 'Blocked by #216');
});

test('an issue a session runs on is building', () => {
    /* Given */
    const issue = facts({planned: true, session: true});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'ddN......');
    assert.equal(piece.now, 'Session running');
});

test('an issue with a draft PR is building, and carries the draft', () => {
    /* Given */
    const issue = facts({openPullRequests: [pr(262, {draft: true})]});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'ddN......');
    assert.equal(piece.now, 'Draft PR #262');
    assert.equal(piece.pullRequest, 262);
});

test('a claimed map ticket is building', () => {
    /* Given */
    const issue = facts({planned: true, claimed: true});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(piece.at, 2);
    assert.equal(piece.state, 'moving');
});

// ── With an open PR ──

test('an approved, green PR waits at Merged', () => {
    /* Given */
    const issue = facts({openPullRequests: [pr(10)]});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'ddddddN..');
    assert.equal(piece.at, 6);
    assert.equal(piece.now, 'Approved and green, ready to merge');
    assert.equal(piece.pullRequest, 10);
});

test('the newest open non-draft PR is the one that counts', () => {
    /* Given */
    const older = pr(10, {checks: {state: 'failing', failing: 1}});
    const newer = pr(12, {checks: {state: 'running', failing: 0}});
    const draft = pr(14, {draft: true});
    const issue = facts({openPullRequests: [older, draft, newer]});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(piece.pullRequest, 12);
    assert.equal(piece.now, 'Checks running');
});

test('running checks and a review still required are both now', () => {
    /* Given */
    const issue = facts({
        openPullRequests: [pr(10, {checks: {state: 'running', failing: 0}, review: 'review_required'})],
    });

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'ddddNN...');
    assert.equal(piece.at, 4);
    assert.equal(piece.state, 'moving');
    assert.equal(piece.now, 'Checks running');
});

test('a PR waiting only on review says so', () => {
    /* Given */
    const issue = facts({openPullRequests: [pr(10, {review: 'review_required'})]});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'dddddN...');
    assert.equal(piece.now, 'Waiting for review');
});

test('failing checks stop the piece at Checks and name two of them', () => {
    /* Given */
    const failing = pr(
        10,
        {checks: {state: 'failing', failing: 4}},
        {failedChecks: ['lint', 'e2e', 'unit', 'build', 'flaky'], cancelledChecks: ['flaky']},
    );
    const issue = facts({openPullRequests: [failing]});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'ddddSd...');
    assert.equal(piece.state, 'stopped');
    assert.equal(piece.stop, 'checks-failed');
    assert.equal(piece.now, 'Checks failed: lint, e2e +2');
});

test('failing checks with no names just say they failed', () => {
    /* Given */
    const issue = facts({openPullRequests: [pr(10, {checks: {state: 'failing', failing: 1}})]});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(piece.now, 'Checks failed');
});

test('changes requested stop the piece at Approved', () => {
    /* Given */
    const issue = facts({openPullRequests: [pr(10, {review: 'changes_requested'})]});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'dddddS...');
    assert.equal(piece.at, 5);
    assert.equal(piece.stop, 'changes-requested');
    assert.equal(piece.now, 'Changes requested');
});

test('checks and review can both be stopped at once', () => {
    /* Given */
    const issue = facts({
        openPullRequests: [
            pr(10, {checks: {state: 'failing', failing: 1}, review: 'changes_requested'}, {failedChecks: ['lint']}),
        ],
    });

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'ddddSS...');
    assert.equal(piece.at, 4);
    assert.equal(piece.stop, 'checks-failed');
    assert.equal(piece.now, 'Checks failed: lint');
});

test('a PR that conflicts with its base is stopped at PR', () => {
    /* Given */
    const conflicting = pr(10, {}, {mergeable: 'conflicting'});
    const issue = facts({openPullRequests: [{...conflicting, queue: {...conflicting.queue, baseRef: 'develop'}}]});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'dddSdd...');
    assert.equal(piece.at, 3);
    assert.equal(piece.stop, 'conflict');
    assert.equal(piece.now, 'Conflicts with develop');
});

test('no checks and no review required count as done', () => {
    /* Given */
    const issue = facts({openPullRequests: [pr(10, {checks: {state: 'none', failing: 0}, review: null})]});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'ddddddN..');
});

// ── Merged and after ──

test('a merged PR no deployment holds yet is now on the first environment', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [{number: 10, mergedAt: '2026-11-24T12:00:00Z'}],
    });

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'dddddddN.');
    assert.equal(piece.at, 7);
    assert.equal(piece.now, 'Merged, not on Staging yet');
    assert.equal(piece.pullRequest, 10);
});

test('a PR on staging but not production says so', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [{number: 10, mergedAt: '2026-11-24T12:00:00Z'}],
    });

    /* When */
    const piece = issuePiece(issue, [{...STAGING, reached: [10]}, PRODUCTION]);

    /* Then */
    assert.equal(track(piece), 'ddddddddN');
    assert.equal(piece.now, 'On Staging, not Production');
});

test('a deployment that failed after the merge stops the piece there', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [{number: 10, mergedAt: '2026-11-24T12:00:00Z'}],
    });

    /* When */
    const piece = issuePiece(issue, [{...STAGING, failedAt: '2026-11-24T13:00:00Z'}, PRODUCTION]);

    /* Then */
    assert.equal(track(piece), 'dddddddS.');
    assert.equal(piece.state, 'stopped');
    assert.equal(piece.stop, 'deploy-failed');
    assert.equal(piece.now, 'Staging deploy failed');
});

test('a deployment that failed before the merge does not stop it', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [{number: 10, mergedAt: '2026-11-24T12:00:00Z'}],
    });

    /* When */
    const piece = issuePiece(issue, [{...STAGING, failedAt: '2026-11-23T13:00:00Z'}, PRODUCTION]);

    /* Then */
    assert.equal(piece.state, 'moving');
    assert.equal(piece.now, 'Merged, not on Staging yet');
});

test('a PR in production is done, live since the production deployment', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [{number: 10, mergedAt: '2026-11-24T12:00:00Z'}],
    });

    /* When */
    const piece = issuePiece(issue, [
        {...STAGING, reached: [10]},
        {...PRODUCTION, reached: [10]},
    ]);

    /* Then */
    assert.equal(track(piece), 'ddddddddd');
    assert.equal(piece.at, 8);
    assert.equal(piece.state, 'done');
    assert.equal(piece.now, 'Live since 25 Nov');
    assert.equal(piece.shippedAt, '2026-11-25T12:00:00Z');
});

test('a PR production holds is done even when staging was skipped', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [{number: 10, mergedAt: '2026-11-24T12:00:00Z'}],
    });

    /* When */
    const piece = issuePiece(issue, [STAGING, {...PRODUCTION, reached: [10]}]);

    /* Then */
    assert.equal(piece.state, 'done');
});

test('on a tags ladder a tagged PR is released', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [{number: 10, mergedAt: '2026-11-24T12:00:00Z'}],
    });

    /* When */
    const piece = issuePiece(issue, [{...RELEASE, reached: [10]}]);

    /* Then */
    assert.equal(track(piece), 'dddddddd');
    assert.equal(piece.now, 'Released 25 Nov');
});

test('on a tags ladder a tagged PR is dated by the release it went out in, not the newest tag', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [{number: 10, mergedAt: '2026-11-16T12:00:00Z'}],
    });
    const release = {...RELEASE, reached: [10], reachedAt: {10: '2026-11-17T10:00:00Z'}};

    /* When */
    const piece = issuePiece(issue, [release]);

    /* Then */
    assert.equal(piece.now, 'Released 17 Nov');
    assert.equal(piece.shippedAt, '2026-11-17T10:00:00Z');
});

test('on a tags ladder an untagged PR is not released yet', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [{number: 10, mergedAt: '2026-11-24T12:00:00Z'}],
    });

    /* When */
    const piece = issuePiece(issue, [RELEASE]);

    /* Then */
    assert.equal(track(piece), 'dddddddN');
    assert.equal(piece.now, 'Merged, not released yet');
});

test('on a none ladder a merged PR is done at Merged', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [{number: 10, mergedAt: '2026-11-24T12:00:00Z'}],
    });

    /* When */
    const piece = issuePiece(issue, []);

    /* Then */
    assert.equal(track(piece), 'ddddddd');
    assert.equal(piece.at, 6);
    assert.equal(piece.state, 'done');
    assert.equal(piece.now, 'Merged 24 Nov');
    assert.equal(piece.shippedAt, '2026-11-24T12:00:00Z');
});

test('the newest merged PR is the one that counts', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        mergedPullRequests: [
            {number: 10, mergedAt: '2026-11-20T12:00:00Z'},
            {number: 8, mergedAt: '2026-11-24T12:00:00Z'},
        ],
    });

    /* When */
    const piece = issuePiece(issue, []);

    /* Then */
    assert.equal(piece.pullRequest, 8);
});

test('a PR merged before the window is taken as all the way up', () => {
    /* Given */
    const issue = facts({
        state: 'closed',
        closedAs: 'completed',
        updatedAt: '2026-09-01T12:00:00Z',
        mergedPullRequests: [{number: 10, mergedAt: null}],
    });

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(piece.state, 'done');
});

test('an issue completed without a PR is done at the top', () => {
    /* Given */
    const issue = facts({state: 'closed', closedAs: 'completed', updatedAt: '2026-11-22T12:00:00Z'});

    /* When */
    const piece = issuePiece(issue);

    /* Then */
    assert.equal(track(piece), 'ddddddddd');
    assert.equal(piece.at, 8);
    assert.equal(piece.state, 'done');
    assert.equal(piece.shippedAt, '2026-11-22T12:00:00Z');
    assert.equal(piece.now, 'Done 22 Nov');
});

test('an issue closed as not planned has no stage', () => {
    /* Given */
    const issue = facts({state: 'closed', closedAs: 'not_planned'});

    /* When */
    const stage = issueStage(issue);

    /* Then */
    assert.equal(stage, null);
});

// ── Loose PRs ──

test('a loose PR has Idea, Planned and Building done', () => {
    /* Given */
    const loose = pr(30, {review: 'review_required', closes: []});

    /* When */
    const piece = pieceOf(
        {kind: 'pull-request', repository: REPO, number: 30, title: loose.title, stage: pullRequestStage(loose)},
        [],
    );

    /* Then */
    assert.equal(track(piece), 'dddddN.');
    assert.equal(piece.kind, 'pull-request');
    assert.equal(piece.pullRequest, 30);
});

test('a loose draft PR is building', () => {
    /* Given */
    const loose = pr(30, {draft: true, closes: []});

    /* When */
    const piece = pieceOf(
        {kind: 'pull-request', repository: REPO, number: 30, title: loose.title, stage: pullRequestStage(loose)},
        [],
    );

    /* Then */
    assert.equal(track(piece), 'ddN....');
    assert.equal(piece.now, 'Draft PR #30');
});

test('a done piece on a non-production top rung says where it is', () => {
    /* Given */
    const stage: PieceStage = {kind: 'merged', pullRequest: 10, mergedAt: '2026-11-24T12:00:00Z', fallbackAt: ''};

    /* When */
    const piece = stagePiece(stage, [{...STAGING, reached: [10]}]);

    /* Then */
    assert.equal(piece.now, 'On Staging since 26 Nov');
});
