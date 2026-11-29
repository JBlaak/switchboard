/**
 * Ship status's back end: what it reads, which ladder it picks, which merged
 * PRs each environment holds (and how few compares that takes), and what it
 * answers when GitHub does not. The rules themselves are faked: this tests
 * the input they get.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SHIP_READS_MS, ShipStatusService, releaseDates} from '../src/application/services/ship-status-service';
import type {RepositoryReads} from '../src/application/services/project-overview-service';
import type {CommitsAhead, DeploymentEnvironment, GitHubAvailability} from '../src/application/ports/github-cli';
import type {Plan} from '../src/domain/plan/model';
import type {RepositoryIssue, RepositoryPullRequest} from '../src/domain/project/overview';
import type {MergedPullRequest, ShipInput, ShipStatus} from '../src/domain/ship/model';

const REPO = 'JBlaak/switchboard';
const PROJECT = '/code/switchboard';
const START = Date.parse('2026-11-29T12:00:00Z');

function issue(number: number, overrides: Partial<RepositoryIssue> = {}): RepositoryIssue {
    return {
        repository: REPO,
        number,
        title: '#' + number,
        state: 'open',
        labels: [],
        updatedAt: '2026-11-01T00:00:00Z',
        parent: null,
        subIssues: 0,
        ...overrides,
    };
}

function plan(number: number, issues: number[]): Plan {
    return {
        repository: REPO,
        number,
        title: 'Plan ' + number,
        parent: null,
        outside: [],
        issues: issues.map((n) => ({
            repository: REPO,
            number: n,
            title: '#' + n,
            state: 'open',
            closedAs: null,
            updatedAt: '2026-11-01T00:00:00Z',
            blockedBy: [],
            pullRequests: [],
            summary: '',
            acceptance: [],
        })),
    };
}

function openPr(number: number, state: RepositoryPullRequest['state'] = 'open'): RepositoryPullRequest {
    return {state, number} as RepositoryPullRequest;
}

function merged(number: number, mergedAt: string, commit: string | null = 'c' + number): MergedPullRequest {
    return {repository: REPO, number, title: 'PR ' + number, mergedAt, mergeCommit: commit, closes: []};
}

function environment(
    name: string,
    success: {sha: string; at: string} | null,
    latest?: DeploymentEnvironment['latest'],
): DeploymentEnvironment {
    return {
        name,
        latest: latest ?? {sha: success?.sha ?? 'x', state: 'success', at: success?.at ?? ''},
        latestSuccess: success,
    };
}

interface World {
    reads: RepositoryReads;
    merged: MergedPullRequest[] | null;
    environments: DeploymentEnvironment[] | null;
    tags: {name: string; at: string}[] | null;
    tagged: boolean;
    owners: Record<string, string>;
    /** `ref|commit` pairs GitHub's compare says are contained; anything else is not. */
    contained: Set<string>;
    /**
     * `commitsAhead` answers by `base|head`. Without one, it lists the merged
     * PRs' commits that `contained` does not put in `base`, complete.
     */
    ahead: Record<string, CommitsAhead | null>;
    /** Compares that cannot be made (null). */
    unreachableCompares: boolean;
    availability: GitHubAvailability;
    /** The environments `orderEnvironments` shows; all of them when unset. */
    shown?: string[];
}

function setUp(overrides: Partial<World> = {}) {
    const world: World = {
        reads: {ok: true, repository: REPO, fetchedAt: START, stale: false, plans: [], issues: [], pullRequests: []},
        merged: [],
        environments: [],
        tags: [],
        tagged: false,
        owners: {},
        contained: new Set(),
        ahead: {},
        unreachableCompares: false,
        availability: 'ok',
        ...overrides,
    };
    let now = START;
    const clock = {now: () => now};
    const calls: string[] = [];
    let input: ShipInput | null = null;

    const service = new ShipStatusService({
        reads: {repositoryReads: async () => world.reads},
        owners: {issueSessions: async () => world.owners},
        github: {
            available: async () => world.availability,
            async mergedPullRequests(repo, since) {
                calls.push(`merged ${repo} since ${since.slice(0, 10)}`);
                return world.merged;
            },
            async deploymentEnvironments(repo) {
                calls.push(`deployments ${repo}`);
                return world.environments;
            },
            async recentTags(repo) {
                calls.push(`tags ${repo}`);
                return world.tags;
            },
            async commitsAhead(_repo, base, head) {
                calls.push(`ahead ${base}...${head}`);
                if (world.unreachableCompares) return null;
                if (`${base}|${head}` in world.ahead) return world.ahead[`${base}|${head}`];
                const shas = (world.merged ?? [])
                    .map((pr) => pr.mergeCommit)
                    .filter((sha): sha is string => sha !== null && !world.contained.has(`${base}|${sha}`));
                return {shas, complete: true};
            },
            async refContains(_repo, ref, sha) {
                calls.push(`compare ${ref} ${sha}`);
                if (world.unreachableCompares) return null;
                return world.contained.has(`${ref}|${sha}`);
            },
        },
        releasesTagged: async () => world.tagged,
        clock,
        shipStatusOf: (given): ShipStatus => {
            input = given;
            return {repository: given.repository, source: given.source, ladder: [], features: []};
        },
        orderEnvironments: (names) =>
            names
                .filter((name) => !world.shown || world.shown.includes(name))
                .map((name) => ({name, label: name.toUpperCase()})),
    });

    return {
        world,
        calls,
        service,
        input: () => {
            assert.ok(input, 'expected the rules to be asked');
            return input;
        },
        advance: (ms: number) => {
            now += ms;
        },
    };
}

const compares = (calls: string[]) => calls.filter((call) => call.startsWith('compare') || call.startsWith('ahead'));

// ── What the rules are handed ──

test('the rules get the open plans, the loose issues, the open PRs, the merged PRs and what is being built', async () => {
    /* Given */
    const {service, input, calls} = setUp({
        reads: {
            ok: true,
            repository: REPO,
            fetchedAt: START - 10_000,
            stale: false,
            plans: [
                {plan: plan(112, [113]), state: 'open', updatedAt: ''},
                {plan: plan(90, [91]), state: 'closed', updatedAt: ''},
            ],
            issues: [
                issue(112, {subIssues: 1}),
                issue(113, {parent: {repository: REPO, number: 112}}),
                issue(140, {subIssues: 3}),
                issue(141, {parent: {repository: REPO, number: 140}}),
                issue(150),
                issue(151, {parent: {repository: 'JBlaak/Patch', number: 4}}),
            ],
            pullRequests: [openPr(160), openPr(161, 'merged')],
        },
        merged: [merged(161, '2026-11-28T00:00:00Z')],
        owners: {[REPO + '#150']: 'session-1', 'jblaak/switchboard#113': 'session-2'},
    });

    /* When */
    const answer = await service.status(PROJECT);

    /* Then */
    assert.ok(answer.ok);
    assert.equal(answer.fetchedAt, START - 10_000);
    assert.equal(answer.stale, false);
    const given = input();
    assert.equal(given.repository, REPO);
    assert.equal(given.now, START);
    assert.equal(given.source, 'none');
    assert.deepEqual(
        given.plans.map((read) => read.number),
        [112],
    );
    assert.deepEqual(
        given.looseIssues.map((read) => read.number),
        [150, 151],
    );
    assert.deepEqual(
        given.openPullRequests.map((pr) => pr.number),
        [160],
    );
    assert.deepEqual(
        given.mergedPullRequests.map((pr) => pr.number),
        [161],
    );
    assert.deepEqual(given.building, [
        {repository: REPO, number: 150},
        {repository: 'jblaak/switchboard', number: 113},
    ]);
    assert.deepEqual(given.environments, []);
    assert.ok(calls.includes(`merged ${REPO} since 2026-10-30`));
});

test('no GitHub repository, or an ssh project without an agent, answers why and reads nothing', async () => {
    /* Given */
    const none = setUp({reads: {ok: false, reason: 'no-repository'}});
    const remote = setUp({reads: {ok: false, reason: 'remote'}});

    /* When */
    const noRepository = await none.service.status(PROJECT);
    const onRemote = await remote.service.status('ssh://joris@box/srv/app');

    /* Then */
    assert.deepEqual(noRepository, {ok: false, reason: 'no-repository'});
    assert.deepEqual(onRemote, {ok: false, reason: 'remote'});
    assert.deepEqual([...none.calls, ...remote.calls], []);
});

// ── The ladder's source ──

test('a repository with a shown deployment environment gets a deployments ladder, in the shown order', async () => {
    /* Given */
    const {service, input, calls} = setUp({
        environments: [
            environment('production', {sha: 'p1', at: '2026-11-28T00:00:00Z'}),
            environment('staging', {sha: 's1', at: '2026-11-28T00:00:00Z'}),
        ],
        tagged: true,
    });

    /* When */
    await service.status(PROJECT);

    /* Then */
    const given = input();
    assert.equal(given.source, 'deployments');
    assert.deepEqual(
        given.environments.map((reach) => [reach.name, reach.label, reach.latestSuccessAt]),
        [
            ['production', 'PRODUCTION', '2026-11-28T00:00:00Z'],
            ['staging', 'STAGING', '2026-11-28T00:00:00Z'],
        ],
    );
    assert.equal(
        calls.some((call) => call.startsWith('tags')),
        false,
    );
});

test('environments that are not shown leave a tagged project on its release rung', async () => {
    /* Given */
    const {service, input} = setUp({
        environments: [environment('github-pages', {sha: 'g', at: '2026-11-28T00:00:00Z'})],
        shown: [],
        tagged: true,
        tags: [
            {name: 'v2.19.2', at: '2026-11-27T00:00:00Z'},
            {name: 'v2.19.1', at: '2026-11-20T00:00:00Z'},
        ],
    });

    /* When */
    await service.status(PROJECT);

    /* Then */
    const given = input();
    assert.equal(given.source, 'tags');
    assert.deepEqual(given.environments, [
        {
            name: 'release',
            label: 'Released',
            latestSuccessAt: '2026-11-27T00:00:00Z',
            failedAt: null,
            reached: [],
            reachedAt: {},
        },
    ]);
});

test('a project without deployments whose releases are not tagged has no rungs after Merged', async () => {
    /* Given */
    const {service, input, calls} = setUp({tagged: false, tags: [{name: 'v1', at: '2026-11-27T00:00:00Z'}]});

    /* When */
    await service.status(PROJECT);

    /* Then */
    assert.equal(input().source, 'none');
    assert.deepEqual(input().environments, []);
    assert.equal(
        calls.some((call) => call.startsWith('tags')),
        false,
    );
});

test('a deployment that failed after the last good one says when', async () => {
    /* Given */
    const {service, input} = setUp({
        environments: [
            environment(
                'production',
                {sha: 'p1', at: '2026-11-27T00:00:00Z'},
                {sha: 'p2', state: 'failure', at: '2026-11-28T00:00:00Z'},
            ),
            environment('staging', null, {sha: 's2', state: 'error', at: '2026-11-28T01:00:00Z'}),
        ],
    });

    /* When */
    await service.status(PROJECT);

    /* Then */
    assert.deepEqual(
        input().environments.map((reach) => [reach.name, reach.latestSuccessAt, reach.failedAt, reach.reached]),
        [
            ['production', '2026-11-27T00:00:00Z', '2026-11-28T00:00:00Z', []],
            ['staging', null, '2026-11-28T01:00:00Z', []],
        ],
    );
});

// ── Which merged PRs an environment holds ──

test('one compare per environment, against the newest merge, settles every merged PR', async () => {
    /* Given */
    const {service, input, calls} = setUp({
        merged: [
            merged(3, '2026-11-26T00:00:00Z'),
            merged(2, '2026-11-25T00:00:00Z'),
            merged(1, '2026-11-24T00:00:00Z'),
        ],
        environments: [
            environment('production', {sha: 'p1', at: '2026-11-27T00:00:00Z'}),
            environment('staging', {sha: 's1', at: '2026-11-27T00:00:00Z'}),
        ],
        contained: new Set(['p1|c1', 's1|c1', 's1|c2', 's1|c3']),
    });

    /* When */
    await service.status(PROJECT);

    /* Then */
    assert.deepEqual(compares(calls), ['ahead p1...c3', 'ahead s1...c3']);
    assert.deepEqual(
        input().environments.map((reach) => [reach.name, reach.reached]),
        [
            ['production', [1]],
            ['staging', [3, 2, 1]],
        ],
    );
});

test('a merge commit among the commits ahead of the deployment is not deployed; any other is', async () => {
    /* Given */
    const {service, input} = setUp({
        merged: [
            merged(3, '2026-11-26T00:00:00Z'),
            merged(2, '2026-11-25T00:00:00Z'),
            merged(1, '2026-11-24T00:00:00Z'),
        ],
        environments: [environment('production', {sha: 'p1', at: '2026-11-27T00:00:00Z'})],
        ahead: {'p1|c3': {shas: ['C3', 'x9', 'c2'], complete: true}},
    });

    /* When */
    await service.status(PROJECT);

    /* Then */
    assert.deepEqual(input().environments[0].reached, [1]);
});

test('a PR merged after the deployment, or without a merge commit, is never reached', async () => {
    /* Given */
    const {service, input, calls} = setUp({
        merged: [
            merged(4, '2026-11-28T00:00:00Z'),
            merged(3, '2026-11-26T00:00:00Z', null),
            merged(1, '2026-11-24T00:00:00Z'),
        ],
        environments: [environment('production', {sha: 'p1', at: '2026-11-27T00:00:00Z'})],
        ahead: {'p1|c4': {shas: [], complete: true}},
    });

    /* When */
    await service.status(PROJECT);

    /* Then */
    assert.deepEqual(input().environments[0].reached, [1]);
    assert.deepEqual(compares(calls), ['ahead p1...c4']);
});

test('the release rung holds the merged PRs the newest tag contains, by one compare from the tag', async () => {
    /* Given */
    const {service, input, calls} = setUp({
        tagged: true,
        tags: [{name: 'v2.19.2', at: '2026-11-27T00:00:00Z'}],
        merged: [merged(2, '2026-11-28T00:00:00Z'), merged(1, '2026-11-24T00:00:00Z')],
        contained: new Set(['v2.19.2|c1']),
    });

    /* When */
    await service.status(PROJECT);

    /* Then */
    assert.deepEqual(input().environments[0].reached, [1]);
    assert.deepEqual(compares(calls), ['ahead v2.19.2...c2']);
});

test('more commits ahead than were read: a PR not among them is asked about alone', async () => {
    /* Given */
    const {service, input, calls} = setUp({
        merged: [
            merged(3, '2026-11-26T00:00:00Z'),
            merged(2, '2026-11-25T00:00:00Z'),
            merged(1, '2026-11-24T00:00:00Z'),
        ],
        environments: [environment('production', {sha: 'p1', at: '2026-11-27T00:00:00Z'})],
        ahead: {'p1|c3': {shas: ['c3'], complete: false}},
        contained: new Set(['p1|c1']),
    });

    /* When */
    await service.status(PROJECT);

    /* Then */
    assert.deepEqual(input().environments[0].reached, [1]);
    assert.deepEqual(compares(calls), ['ahead p1...c3', 'compare p1 c2', 'compare p1 c1']);
});

test('a compare is kept by its deployment and newest merge: environments on the same commit share it', async () => {
    /* Given */
    const {service, world, calls, advance} = setUp({
        merged: [merged(2, '2026-11-25T00:00:00Z'), merged(1, '2026-11-24T00:00:00Z')],
        environments: [
            environment('production', {sha: 'p1', at: '2026-11-27T00:00:00Z'}),
            environment('staging', {sha: 'p1', at: '2026-11-27T00:00:00Z'}),
        ],
        contained: new Set(['p1|c1']),
    });
    await service.status(PROJECT);

    /* When */
    advance(SHIP_READS_MS);
    world.environments = [environment('production', {sha: 'p2', at: '2026-11-28T00:00:00Z'})];
    await service.status(PROJECT);

    /* Then */
    assert.deepEqual(compares(calls), ['ahead p1...c2', 'ahead p2...c2']);
});

test('a PR found in an environment is not asked about again, even after a newer deployment', async () => {
    /* Given */
    const {service, world, calls, advance, input} = setUp({
        merged: [merged(1, '2026-11-24T00:00:00Z')],
        environments: [environment('production', {sha: 'p1', at: '2026-11-27T00:00:00Z'})],
        contained: new Set(['p1|c1']),
    });
    await service.status(PROJECT);
    world.environments = [environment('production', {sha: 'p2', at: '2026-11-29T00:00:00Z'})];

    /* When */
    advance(SHIP_READS_MS);
    await service.status(PROJECT);

    /* Then */
    assert.deepEqual(compares(calls), ['ahead p1...c1']);
    assert.deepEqual(input().environments[0].reached, [1]);
});

test('a compare that could not be made counts as not reached, is not kept, and is asked again next time', async () => {
    /* Given */
    const {service, world, calls, input} = setUp({
        merged: [merged(1, '2026-11-24T00:00:00Z')],
        environments: [environment('production', {sha: 'p1', at: '2026-11-27T00:00:00Z'})],
        contained: new Set(['p1|c1']),
        unreachableCompares: true,
    });
    await service.status(PROJECT);
    assert.deepEqual(input().environments[0].reached, []);
    world.unreachableCompares = false;

    /* When */
    await service.status(PROJECT);

    /* Then */
    assert.deepEqual(compares(calls), ['ahead p1...c1', 'ahead p1...c1']);
    assert.deepEqual(input().environments[0].reached, [1]);
});

// ── Keeping the reads ──

test('the merged PRs and deployments are kept for five minutes per repository', async () => {
    /* Given */
    const {service, calls, advance} = setUp();
    await service.status(PROJECT);

    /* When */
    advance(SHIP_READS_MS - 1);
    await service.status(PROJECT);
    const within = calls.length;
    advance(1);
    await service.status(PROJECT);

    /* Then */
    assert.equal(within, 2);
    assert.deepEqual(calls.slice(within), [`merged ${REPO} since 2026-10-30`, `deployments ${REPO}`]);
});

test('a failed refresh serves the last good reads, marked stale, with when they were read', async () => {
    /* Given */
    const {service, world, advance, input} = setUp({merged: [merged(1, '2026-11-24T00:00:00Z')]});
    await service.status(PROJECT);
    world.merged = null;

    /* When */
    advance(SHIP_READS_MS);
    const answer = await service.status(PROJECT);

    /* Then */
    assert.ok(answer.ok);
    assert.equal(answer.stale, true);
    assert.equal(answer.fetchedAt, START);
    assert.deepEqual(
        input().mergedPullRequests.map((pr) => pr.number),
        [1],
    );
});

test('the project page’s stale reads make the answer stale too', async () => {
    /* Given */
    const {service} = setUp({
        reads: {
            ok: true,
            repository: REPO,
            fetchedAt: START - 60_000,
            stale: true,
            plans: [],
            issues: [],
            pullRequests: [],
        },
    });

    /* When */
    const answer = await service.status(PROJECT);

    /* Then */
    assert.ok(answer.ok);
    assert.equal(answer.stale, true);
    assert.equal(answer.fetchedAt, START - 60_000);
});

test('with nothing kept, a failed read answers why: no gh, signed out, or unreachable', async () => {
    /* Given */
    const missing = setUp({environments: null, availability: 'missing'});
    const signedOut = setUp({merged: null, availability: 'unauthenticated'});
    const down = setUp({merged: null, availability: 'ok'});

    /* When */
    const answers = await Promise.all([
        missing.service.status(PROJECT),
        signedOut.service.status(PROJECT),
        down.service.status(PROJECT),
    ]);

    /* Then */
    assert.deepEqual(answers, [
        {ok: false, reason: 'no-gh'},
        {ok: false, reason: 'signed-out'},
        {ok: false, reason: 'unreachable'},
    ]);
});

test('a failed read is not kept: the next ask reads again at once', async () => {
    /* Given */
    const {service, world, calls} = setUp({merged: null});
    await service.status(PROJECT);
    world.merged = [];

    /* When */
    const answer = await service.status(PROJECT);

    /* Then */
    assert.ok(answer.ok);
    assert.equal(answer.stale, false);
    assert.equal(calls.filter((call) => call.startsWith('merged')).length, 2);
});

test('each released PR is dated by the first tag made after it merged', () => {
    /* Given */
    const tags = [
        {name: 'v2.19.4', at: '2026-11-28T10:00:00Z'},
        {name: 'v2.19.0', at: '2026-11-23T10:00:00Z'},
        {name: 'v2.18.4', at: '2026-11-17T10:00:00Z'},
    ];
    const prs = [
        merged(530, '2026-11-28T09:00:00Z'),
        merged(520, '2026-11-23T08:00:00Z'),
        merged(500, '2026-11-16T08:00:00Z'),
        merged(531, '2026-11-28T12:00:00Z'),
    ];

    /* When */
    const dates = releaseDates(tags, prs, [530, 520, 500]);

    /* Then */
    assert.deepEqual(dates, {
        530: '2026-11-28T10:00:00Z',
        520: '2026-11-23T10:00:00Z',
        500: '2026-11-17T10:00:00Z',
    });
});
