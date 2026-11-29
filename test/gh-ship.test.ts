/**
 * Ship status's GitHub reads, mapped from recorded answers: the merged PRs
 * search, and the walk through a repository's deployments.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    comparePath,
    deploymentPaths,
    readCommitsAhead,
    mergedSearch,
    readDeploymentEnvironments,
    toMergedPullRequests,
} from '../src/infrastructure/github/gh-ship';

const REPO = 'JBlaak/switchboard';
const NOW = Date.parse('2026-11-29T12:00:00Z');

// ── Merged pull requests ──

test('the search asks for the PRs merged on or after the window’s first day', () => {
    /* When */
    const search = mergedSearch(REPO, '2026-10-30T12:34:56.000Z');

    /* Then */
    assert.equal(search, 'repo:JBlaak/switchboard is:pr is:merged merged:>=2026-10-30 sort:updated-desc');
});

test('merged PRs map with their merge commit and closing issues, newest merge first', () => {
    /* Given: recorded from `gh api graphql`, 2026-11-29 */
    const data = {
        search: {
            nodes: [
                {
                    number: 535,
                    title: 'Ask the login shell for its PATH again after a failed read',
                    mergedAt: '2026-11-29T07:47:56Z',
                    mergeCommit: {oid: '44d7975ad42323f74e374ae24e3b80f877daaaff'},
                    closingIssuesReferences: {nodes: []},
                },
                {
                    number: 534,
                    title: 'Loop the Land it loading sweep without a jump back',
                    mergedAt: '2026-11-29T07:49:03Z',
                    mergeCommit: {oid: '3f5288c4fbb6351cb730b8c611fdbd3adc04d43e'},
                    closingIssuesReferences: {
                        nodes: [
                            {number: 530, repository: {nameWithOwner: 'JBlaak/switchboard'}},
                            {number: 12, repository: {nameWithOwner: 'JBlaak/Patch'}},
                        ],
                    },
                },
            ],
        },
    };

    /* When */
    const merged = toMergedPullRequests(data, REPO);

    /* Then */
    assert.deepEqual(merged, [
        {
            repository: REPO,
            number: 534,
            title: 'Loop the Land it loading sweep without a jump back',
            mergedAt: '2026-11-29T07:49:03Z',
            mergeCommit: '3f5288c4fbb6351cb730b8c611fdbd3adc04d43e',
            closes: [
                {repository: 'JBlaak/switchboard', number: 530},
                {repository: 'JBlaak/Patch', number: 12},
            ],
        },
        {
            repository: REPO,
            number: 535,
            title: 'Ask the login shell for its PATH again after a failed read',
            mergedAt: '2026-11-29T07:47:56Z',
            mergeCommit: '44d7975ad42323f74e374ae24e3b80f877daaaff',
            closes: [],
        },
    ]);
});

test('a merged PR without a merge commit keeps it as null, and a node that is no PR is left out', () => {
    /* Given */
    const data = {
        search: {nodes: [{}, {number: 7, title: 'Old', mergedAt: '2026-11-01T00:00:00Z', mergeCommit: null}]},
    };

    /* When */
    const merged = toMergedPullRequests(data, REPO);

    /* Then */
    assert.deepEqual(
        merged?.map((pr) => [pr.number, pr.mergeCommit, pr.closes]),
        [[7, null, []]],
    );
});

test('an answer without the search is no answer', () => {
    /* When */
    const merged = toMergedPullRequests({}, REPO);

    /* Then */
    assert.equal(merged, null);
});

// ── Deployment environments ──

function deployment(id: number, environment: string, sha: string, createdAt: string) {
    return {id, sha, ref: 'main', environment, created_at: createdAt, updated_at: createdAt, task: 'deploy'};
}

function status(state: string, createdAt: string) {
    return [{id: 1, state, environment: 'x', created_at: createdAt, updated_at: createdAt}];
}

/** A REST reader over recorded answers by path; every path asked is noted. */
function recorded(answers: Record<string, unknown>) {
    const asked: string[] = [];
    return {
        asked,
        getJson: async (path: string) => {
            asked.push(path);
            return path in answers ? answers[path] : null;
        },
    };
}

test('each environment answers its newest deployment, which is its newest success when it succeeded', async () => {
    /* Given */
    const rest = recorded({
        [deploymentPaths.deployments(REPO)]: [
            deployment(30, 'production', 'ccc', '2026-11-28T10:00:00Z'),
            deployment(20, 'staging', 'bbb', '2026-11-28T09:00:00Z'),
            deployment(10, 'production', 'aaa', '2026-11-20T09:00:00Z'),
        ],
        [deploymentPaths.newestStatus(REPO, 30)]: status('success', '2026-11-28T10:05:00Z'),
        [deploymentPaths.newestStatus(REPO, 20)]: status('success', '2026-11-28T09:03:00Z'),
    });

    /* When */
    const environments = await readDeploymentEnvironments(REPO, rest.getJson, NOW);

    /* Then */
    assert.deepEqual(environments, [
        {
            name: 'production',
            latest: {sha: 'ccc', state: 'success', at: '2026-11-28T10:05:00Z'},
            latestSuccess: {sha: 'ccc', at: '2026-11-28T10:05:00Z'},
        },
        {
            name: 'staging',
            latest: {sha: 'bbb', state: 'success', at: '2026-11-28T09:03:00Z'},
            latestSuccess: {sha: 'bbb', at: '2026-11-28T09:03:00Z'},
        },
    ]);
    assert.equal(rest.asked.includes(deploymentPaths.newestStatus(REPO, 10)), false);
});

test('a failed newest deployment walks back to the newest one that succeeded', async () => {
    /* Given */
    const rest = recorded({
        [deploymentPaths.deployments(REPO)]: [
            deployment(30, 'production', 'ccc', '2026-11-28T10:00:00Z'),
            deployment(20, 'production', 'bbb', '2026-11-27T10:00:00Z'),
            deployment(10, 'production', 'aaa', '2026-11-26T10:00:00Z'),
        ],
        [deploymentPaths.newestStatus(REPO, 30)]: status('failure', '2026-11-28T10:04:00Z'),
        [deploymentPaths.newestStatus(REPO, 20)]: status('error', '2026-11-27T10:04:00Z'),
        [deploymentPaths.newestStatus(REPO, 10)]: status('success', '2026-11-26T10:04:00Z'),
    });

    /* When */
    const environments = await readDeploymentEnvironments(REPO, rest.getJson, NOW);

    /* Then */
    assert.deepEqual(environments, [
        {
            name: 'production',
            latest: {sha: 'ccc', state: 'failure', at: '2026-11-28T10:04:00Z'},
            latestSuccess: {sha: 'aaa', at: '2026-11-26T10:04:00Z'},
        },
    ]);
});

test('the walk back stops after five older deployments', async () => {
    /* Given */
    const list = Array.from({length: 8}, (_, at) =>
        deployment(100 - at, 'production', 'sha' + at, `2026-11-2${8 - at}T10:00:00Z`),
    );
    const answers: Record<string, unknown> = {[deploymentPaths.deployments(REPO)]: list};
    for (const item of list) answers[deploymentPaths.newestStatus(REPO, item.id)] = status('failure', item.created_at);
    answers[deploymentPaths.newestStatus(REPO, list[7].id)] = status('success', list[7].created_at);
    const rest = recorded(answers);

    /* When */
    const environments = await readDeploymentEnvironments(REPO, rest.getJson, NOW);

    /* Then */
    assert.equal(environments?.[0].latestSuccess, null);
    assert.equal(rest.asked.length, 1 + 6);
});

test('a deployment without a status yet is pending, dated by its creation', async () => {
    /* Given */
    const rest = recorded({
        [deploymentPaths.deployments(REPO)]: [deployment(30, 'staging', 'ccc', '2026-11-28T10:00:00Z')],
        [deploymentPaths.newestStatus(REPO, 30)]: [],
    });

    /* When */
    const environments = await readDeploymentEnvironments(REPO, rest.getJson, NOW);

    /* Then */
    assert.deepEqual(environments, [
        {name: 'staging', latest: {sha: 'ccc', state: 'pending', at: '2026-11-28T10:00:00Z'}, latestSuccess: null},
    ]);
});

test('an environment not deployed to in 90 days is left out, without asking its status', async () => {
    /* Given */
    const rest = recorded({
        [deploymentPaths.deployments(REPO)]: [deployment(5, 'preview', 'old', '2026-08-01T10:00:00Z')],
    });

    /* When */
    const environments = await readDeploymentEnvironments(REPO, rest.getJson, NOW);

    /* Then */
    assert.deepEqual(environments, []);
    assert.deepEqual(rest.asked, [deploymentPaths.deployments(REPO)]);
});

test('a repository without deployments answers no environments', async () => {
    /* Given: recorded from `gh api repos/JBlaak/switchboard/deployments`, 2026-11-29 */
    const rest = recorded({[deploymentPaths.deployments(REPO)]: []});

    /* When */
    const environments = await readDeploymentEnvironments(REPO, rest.getJson, NOW);

    /* Then */
    assert.deepEqual(environments, []);
});

test('deployments or a newest status that could not be read is no answer', async () => {
    /* Given */
    const none = recorded({});
    const noStatus = recorded({
        [deploymentPaths.deployments(REPO)]: [deployment(30, 'production', 'ccc', '2026-11-28T10:00:00Z')],
    });

    /* When */
    const withoutDeployments = await readDeploymentEnvironments(REPO, none.getJson, NOW);
    const withoutStatus = await readDeploymentEnvironments(REPO, noStatus.getJson, NOW);

    /* Then */
    assert.equal(withoutDeployments, null);
    assert.equal(withoutStatus, null);
});

// ── Commits ahead ──

const HEAD = '3f5288c4fbb6351cb730b8c611fdbd3adc04d43e';

test('the commits the newest merge has that the tag lacks, from one compare page', async () => {
    /* Given: recorded from `gh api …/compare/v2.19.4...3f5288c4 --jq …`, 2026-11-29 */
    const rest = recorded({
        [comparePath(REPO, 'v2.19.4', HEAD, 1)]: {
            shas: [
                'a5ffefa5bd6361f147d693afd0797816b6eea71e',
                '96c0e92c53d21322b71b24bf0059293497a42d37',
                'c5ece75df2c6c6d32e47eb882591afe8b97e44f5',
                '44d7975ad42323f74e374ae24e3b80f877daaaff',
                HEAD,
            ],
            status: 'ahead',
            total: 5,
        },
    });

    /* When */
    const ahead = await readCommitsAhead(REPO, 'v2.19.4', HEAD, rest.getJson);

    /* Then */
    assert.equal(ahead?.complete, true);
    assert.equal(ahead?.shas.length, 5);
    assert.equal(ahead?.shas[4], HEAD);
    assert.deepEqual(rest.asked, [
        'repos/JBlaak/switchboard/compare/v2.19.4...3f5288c4fbb6351cb730b8c611fdbd3adc04d43e?per_page=100&page=1',
    ]);
});

test('a head behind or at the deployment has no commits ahead', async () => {
    /* Given: recorded the other way round, 2026-11-29 */
    const behind = recorded({[comparePath(REPO, 'p1', HEAD, 1)]: {shas: [], status: 'behind', total: 0}});
    const identical = recorded({[comparePath(REPO, 'p1', HEAD, 1)]: {shas: [], status: 'identical', total: 0}});

    /* When */
    const answers = [
        await readCommitsAhead(REPO, 'p1', HEAD, behind.getJson),
        await readCommitsAhead(REPO, 'p1', HEAD, identical.getJson),
    ];

    /* Then */
    assert.deepEqual(answers, [
        {shas: [], complete: true},
        {shas: [], complete: true},
    ]);
});

test('a diverged compare pages through its commits until the total is read', async () => {
    /* Given */
    const page = (from: number, count: number) => Array.from({length: count}, (_, at) => 'sha' + (from + at));
    const rest = recorded({
        [comparePath(REPO, 'p1', HEAD, 1)]: {status: 'diverged', total: 150, shas: page(0, 100)},
        [comparePath(REPO, 'p1', HEAD, 2)]: {status: 'diverged', total: 150, shas: page(100, 50)},
    });

    /* When */
    const ahead = await readCommitsAhead(REPO, 'p1', HEAD, rest.getJson);

    /* Then */
    assert.equal(ahead?.complete, true);
    assert.equal(ahead?.shas.length, 150);
    assert.equal(rest.asked.length, 2);
});

test('more commits ahead than three pages answers the first 300, incomplete', async () => {
    /* Given */
    const page = (from: number) => Array.from({length: 100}, (_, at) => 'sha' + (from + at));
    const rest = recorded({
        [comparePath(REPO, 'p1', HEAD, 1)]: {status: 'ahead', total: 420, shas: page(0)},
        [comparePath(REPO, 'p1', HEAD, 2)]: {status: 'ahead', total: 420, shas: page(100)},
        [comparePath(REPO, 'p1', HEAD, 3)]: {status: 'ahead', total: 420, shas: page(200)},
    });

    /* When */
    const ahead = await readCommitsAhead(REPO, 'p1', HEAD, rest.getJson);

    /* Then */
    assert.equal(ahead?.complete, false);
    assert.equal(ahead?.shas.length, 300);
    assert.equal(rest.asked.length, 3);
});

test('a compare page that could not be read is no answer', async () => {
    /* Given */
    const rest = recorded({});

    /* When */
    const ahead = await readCommitsAhead(REPO, 'p1', HEAD, rest.getJson);

    /* Then */
    assert.equal(ahead, null);
});
