import {test} from 'node:test';
import assert from 'node:assert/strict';

import type {Plan, PlanIssue, PlanPullRequest} from '../src/domain/plan/model';
import type {RepositoryIssue, RepositoryPullRequest} from '../src/domain/project/overview';
import {shipStatusOf} from '../src/domain/ship/features';
import type {EnvironmentReach, MergedPullRequest, ShipInput} from '../src/domain/ship/model';

const REPO = 'JBlaak/switchboard';
const NOW = Date.parse('2026-11-29T12:00:00Z');

const PRODUCTION: EnvironmentReach = {
    name: 'production',
    label: 'Production',
    latestSuccessAt: '2026-11-25T12:00:00Z',
    failedAt: null,
    reached: [],
};

function input(fields: Partial<ShipInput> = {}): ShipInput {
    return {
        repository: REPO,
        now: NOW,
        source: 'none',
        plans: [],
        looseIssues: [],
        openPullRequests: [],
        mergedPullRequests: [],
        building: [],
        environments: [],
        ...fields,
    };
}

function planPr(number: number, state: PlanPullRequest['state'], draft = false): PlanPullRequest {
    return {number, state, draft, additions: 1, deletions: 1, headRef: 'branch-' + number, baseRef: 'main'};
}

function planIssue(number: number, fields: Partial<PlanIssue> = {}): PlanIssue {
    return {
        repository: REPO,
        number,
        title: 'Issue ' + number,
        state: 'open',
        closedAs: null,
        updatedAt: '2026-11-20T12:00:00Z',
        blockedBy: [],
        pullRequests: [],
        summary: '',
        acceptance: [],
        ...fields,
    };
}

function plan(number: number, issues: PlanIssue[], fields: Partial<Plan> = {}): Plan {
    return {repository: REPO, number, title: 'Plan ' + number, parent: null, issues, outside: [], ...fields};
}

function looseIssue(number: number, labels: string[] = []): RepositoryIssue {
    return {
        repository: REPO,
        number,
        title: 'Loose ' + number,
        state: 'open',
        labels: labels.map((name) => ({name, color: '000000'})),
        updatedAt: '2026-11-20T12:00:00Z',
        parent: null,
        subIssues: 0,
    };
}

function openPr(number: number, closes: number[], fields: Partial<RepositoryPullRequest> = {}): RepositoryPullRequest {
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
        closes: closes.map((n) => ({repository: REPO, number: n})),
        wait: {
            closedAt: null,
            failedChecks: [],
            cancelledChecks: [],
            reviewRequestedFromYou: false,
            reviewRequestedFromOthers: false,
            unresolvedThreads: 0,
            mergeable: 'mergeable',
            behindBase: null,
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

function mergedPr(number: number, closes: number[], mergedAt = '2026-11-24T12:00:00Z'): MergedPullRequest {
    return {
        repository: REPO,
        number,
        title: 'Merged PR ' + number,
        mergedAt,
        mergeCommit: null,
        closes: closes.map((n) => ({repository: REPO, number: n})),
    };
}

test('the ladder follows the source and the environments', () => {
    /* Given */
    const deploying = input({source: 'deployments', environments: [PRODUCTION]});
    const tagging = input({source: 'tags'});

    /* When */
    const deployed = shipStatusOf(deploying);
    const tagged = shipStatusOf(tagging);

    /* Then */
    assert.equal(deployed.ladder.length, 8);
    assert.equal(deployed.ladder[7].label, 'Production');
    assert.equal(tagged.ladder[7].label, 'Released');
    assert.equal(deployed.repository, REPO);
    assert.equal(deployed.source, 'deployments');
});

test('a plan is a feature of its issues, standing on its slowest one', () => {
    /* Given */
    const status = input({
        plans: [
            plan(100, [
                planIssue(101, {state: 'closed', closedAs: 'completed', pullRequests: [planPr(110, 'merged')]}),
                planIssue(102, {pullRequests: [planPr(111, 'open')]}),
                planIssue(103),
            ]),
        ],
        openPullRequests: [openPr(111, [102], {checks: {state: 'running', failing: 0}})],
        mergedPullRequests: [mergedPr(110, [101])],
    });

    /* When */
    const [feature] = shipStatusOf(status).features;

    /* Then */
    assert.equal(feature.key, REPO + '#100');
    assert.equal(feature.kind, 'plan');
    assert.equal(feature.title, 'Plan 100');
    assert.deepEqual(
        feature.pieces.map((piece) => [piece.number, piece.at]),
        [
            [101, 6],
            [102, 4],
            [103, 1],
        ],
    );
    assert.equal(feature.at, 1);
    assert.equal(feature.state, 'moving');
    assert.equal(feature.now, 'Slowest: #103 planned');
});

test('a plan issue blocked by an unfinished one is stopped, and so is its plan', () => {
    /* Given */
    const status = input({
        plans: [plan(100, [planIssue(216), planIssue(218, {blockedBy: [{repository: REPO, number: 216}]})])],
    });

    /* When */
    const [feature] = shipStatusOf(status).features;

    /* Then */
    const blocked = feature.pieces.find((piece) => piece.number === 218)!;
    assert.equal(blocked.stop, 'blocked');
    assert.equal(blocked.now, 'Blocked by #216');
    assert.equal(feature.state, 'stopped');
    assert.equal(feature.now, '#218 blocked by #216');
});

test('issues closed as not planned are left out of their plan', () => {
    /* Given */
    const status = input({
        plans: [plan(100, [planIssue(101), planIssue(102, {state: 'closed', closedAs: 'not_planned'})])],
    });

    /* When */
    const [feature] = shipStatusOf(status).features;

    /* Then */
    assert.deepEqual(
        feature.pieces.map((piece) => piece.number),
        [101],
    );
    assert.equal(feature.now, 'Planned');
});

test('a wayfinder map is a map, and a claimed ticket is building', () => {
    /* Given */
    const status = input({plans: [plan(100, [planIssue(101, {claimed: true})], {wayfinder: true})]});

    /* When */
    const [feature] = shipStatusOf(status).features;

    /* Then */
    assert.equal(feature.kind, 'map');
    assert.equal(feature.pieces[0].at, 2);
});

test('an issue a session runs on is building', () => {
    /* Given */
    const status = input({looseIssues: [looseIssue(5)], building: [{repository: REPO.toLowerCase(), number: 5}]});

    /* When */
    const [feature] = shipStatusOf(status).features;

    /* Then */
    assert.equal(feature.pieces[0].now, 'Session running');
});

test('a loose issue is a feature of one piece, planned when labelled ready-for-agent', () => {
    /* Given */
    const status = input({looseIssues: [looseIssue(5), looseIssue(6, ['ready-for-agent'])]});

    /* When */
    const features = shipStatusOf(status).features;

    /* Then */
    assert.deepEqual(
        features.map((feature) => [feature.key, feature.kind, feature.at, feature.now]),
        [
            [REPO + '#5', 'issue', 0, 'No plan yet'],
            [REPO + '#6', 'issue', 1, 'Planned'],
        ],
    );
});

test('a loose issue carries the open PR that closes it', () => {
    /* Given */
    const status = input({
        looseIssues: [looseIssue(5)],
        openPullRequests: [openPr(20, [5], {review: 'changes_requested'})],
    });

    /* When */
    const features = shipStatusOf(status).features;

    /* Then */
    assert.equal(features.length, 1);
    assert.equal(features[0].pieces[0].pullRequest, 20);
    assert.equal(features[0].state, 'stopped');
    assert.equal(features[0].now, 'Changes requested');
});

test('an open PR that closes no issue is a loose PR feature', () => {
    /* Given */
    const status = input({openPullRequests: [openPr(30, [], {draft: true}), openPr(31, [99])]});

    /* When */
    const features = shipStatusOf(status).features;

    /* Then */
    assert.deepEqual(
        features.map((feature) => [feature.key, feature.kind, feature.pieces[0].kind, feature.at]),
        [
            [REPO + '#30', 'pull-request', 'pull-request', 2],
            [REPO + '#31', 'pull-request', 'pull-request', 6],
        ],
    );
    assert.equal(features[0].now, 'Draft PR #30');
});

test('a merged PR that closes no issue is a loose PR on the environments', () => {
    /* Given */
    const status = input({
        source: 'deployments',
        environments: [{...PRODUCTION, reached: [40]}],
        mergedPullRequests: [mergedPr(40, [])],
    });

    /* When */
    const [feature] = shipStatusOf(status).features;

    /* Then */
    assert.equal(feature.kind, 'pull-request');
    assert.equal(feature.state, 'done');
    assert.equal(feature.now, 'Live since 25 Nov');
    assert.equal(feature.shippedAt, '2026-11-25T12:00:00Z');
});

test('a closed loose issue comes back through the merged PR that closed it', () => {
    /* Given */
    const status = input({
        source: 'deployments',
        environments: [PRODUCTION],
        mergedPullRequests: [mergedPr(41, [7])],
    });

    /* When */
    const features = shipStatusOf(status).features;

    /* Then */
    assert.equal(features.length, 1);
    const [feature] = features;
    assert.equal(feature.key, REPO + '#7');
    assert.equal(feature.kind, 'issue');
    assert.equal(feature.title, 'Merged PR 41');
    assert.equal(feature.pieces[0].kind, 'issue');
    assert.equal(feature.pieces[0].pullRequest, 41);
    assert.equal(feature.now, 'Merged, not on Production yet');
});

test('a PR that is already a piece’s PR is not a loose PR too', () => {
    /* Given */
    const status = input({
        plans: [plan(100, [planIssue(101, {pullRequests: [planPr(50, 'open')]})])],
        openPullRequests: [openPr(50, [])],
        mergedPullRequests: [mergedPr(51, [101])],
    });

    /* When */
    const features = shipStatusOf(status).features;

    /* Then */
    assert.deepEqual(
        features.map((feature) => feature.key),
        [REPO + '#100'],
    );
    assert.equal(features[0].pieces[0].pullRequest, 50);
});

test('a plan whose pieces are all done is done, saying its newest piece’s sentence', () => {
    /* Given */
    const status = input({
        plans: [
            plan(100, [
                planIssue(101, {state: 'closed', closedAs: 'completed', pullRequests: [planPr(110, 'merged')]}),
                planIssue(102, {state: 'closed', closedAs: 'completed', pullRequests: [planPr(111, 'merged')]}),
            ]),
        ],
        mergedPullRequests: [
            mergedPr(110, [101], '2026-11-20T12:00:00Z'),
            mergedPr(111, [102], '2026-11-23T12:00:00Z'),
        ],
    });

    /* When */
    const [feature] = shipStatusOf(status).features;

    /* Then */
    assert.equal(feature.state, 'done');
    assert.equal(feature.at, 6);
    assert.equal(feature.now, 'Merged 23 Nov');
    assert.equal(feature.shippedAt, '2026-11-23T12:00:00Z');
});

test('features sort stopped first, then by rung, then done by when they shipped', () => {
    /* Given */
    const status = input({
        looseIssues: [looseIssue(1), looseIssue(2, ['ready-for-agent']), looseIssue(3)],
        openPullRequests: [openPr(60, [3], {checks: {state: 'failing', failing: 1}})],
        mergedPullRequests: [mergedPr(70, [], '2026-11-20T12:00:00Z'), mergedPr(71, [], '2026-11-22T12:00:00Z')],
    });

    /* When */
    const features = shipStatusOf(status).features;

    /* Then */
    assert.deepEqual(
        features.map((feature) => feature.number),
        [3, 1, 2, 71, 70],
    );
});

test('features on the same rung go newest number first', () => {
    /* Given */
    const status = input({looseIssues: [looseIssue(1), looseIssue(9), looseIssue(4)]});

    /* When */
    const features = shipStatusOf(status).features;

    /* Then */
    assert.deepEqual(
        features.map((feature) => feature.number),
        [9, 4, 1],
    );
});
