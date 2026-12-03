import {test} from 'node:test';
import assert from 'node:assert/strict';

import {PlanService} from '../src/application/services/plan-service';
import {
    OVERVIEW_PLANS_MS,
    OVERVIEW_READS_MS,
    ProjectOverviewService,
    type RunningSession,
} from '../src/application/services/project-overview-service';
import type {GitHubAvailability} from '../src/application/ports/github-cli';
import type {GitWrite} from '../src/application/ports/git-workspace';
import type {Plan, PlanIssue, PlanSummary} from '../src/domain/plan/model';
import type {LaneKind} from '../src/domain/merge-manager/model';
import type {
    ProjectGitHubOverview,
    PullRequestQueueReads,
    RepositoryIssue,
    RepositoryPullRequest,
    WorktreeSummary,
} from '../src/domain/project/overview';
import {fakeProjectGitHub, fakeWorktrees} from './support/fakes';

const REPO = 'JBlaak/switchboard';
const PROJECT = '/code/switchboard';
const WORKTREE = PROJECT + '/.claude/worktrees/114-zoom-pan';

function planIssue(number: number, state: 'open' | 'closed' = 'open'): PlanIssue {
    return {
        repository: REPO,
        number,
        title: '#' + number,
        state,
        closedAs: null,
        updatedAt: '2026-10-01T00:00:00Z',
        blockedBy: [],
        pullRequests: [],
        summary: '',
        acceptance: [],
    };
}

function plan(number: number, issues: PlanIssue[]): Plan {
    return {repository: REPO, number, title: 'Plan ' + number, parent: null, issues, outside: []};
}

function summary(number: number, state: 'open' | 'closed' = 'open'): PlanSummary {
    return {
        repository: REPO,
        number,
        title: 'Plan ' + number,
        state,
        updatedAt: '2026-10-01T00:00:00Z',
        open: 1,
        total: 2,
        current: 1,
        levels: 1,
    };
}

function issue(number: number, overrides: Partial<RepositoryIssue> = {}): RepositoryIssue {
    return {
        repository: REPO,
        number,
        title: '#' + number,
        state: 'open',
        labels: [],
        updatedAt: '2026-10-01T00:00:00Z',
        parent: null,
        subIssues: 0,
        ...overrides,
    };
}

function pullRequest(
    number: number,
    closes: number[],
    state: 'open' | 'merged' | 'closed' = 'open',
    queue: Partial<PullRequestQueueReads> = {},
): RepositoryPullRequest {
    return {
        repository: REPO,
        number,
        title: 'PR ' + number,
        state,
        draft: false,
        mine: true,
        headRef: 'branch-' + number,
        updatedAt: '2026-10-01T00:00:00Z',
        checks: {state: 'passing', failing: 0},
        review: null,
        closes: closes.map((n) => ({repository: REPO, number: n})),
        wait: {
            closedAt: state === 'open' ? null : '2026-10-01T00:00:00Z',
            failedChecks: [],
            cancelledChecks: [],
            reviewRequestedFromYou: false,
            reviewRequestedFromOthers: false,
            unresolvedThreads: 0,
            mergeable: 'mergeable',
            behindBase: null,
        },
        queue: {
            url: `https://github.com/${REPO}/pull/${number}`,
            baseRef: 'main',
            labels: [],
            automerge: null,
            requestedReviewers: [],
            approvedBy: [],
            checks: [],
            ...queue,
        },
    };
}

/** An open PR the merge queue has placed: labelled, with the queue's status saying where. */
function queued(number: number, description: string): RepositoryPullRequest {
    return pullRequest(number, [], 'open', {
        labels: ['automerge:opt-in'],
        automerge: {state: 'pending', description},
    });
}

function checkout(path: string, main = false): WorktreeSummary {
    return {
        path,
        branch: main ? 'main' : 'branch',
        main,
        locked: false,
        changedFiles: 0,
        ahead: 0,
        merged: false,
        lastCommitAt: null,
    };
}

interface World {
    origin: string | null;
    isRepository: boolean;
    plans: Plan[];
    summaries: PlanSummary[];
    issues: RepositoryIssue[];
    pullRequests: RepositoryPullRequest[];
    /** The CI run durations `gh` answers, ms; null as when they could not be read. */
    runDurations: number[] | null;
    /** The repository's default branch, as git says. */
    defaultBranch: string;
    worktrees: WorktreeSummary[];
    owners: Record<string, string>;
    running: RunningSession[];
    /** False: every `gh` read answers null. */
    gh: boolean;
    availability: GitHubAvailability;
    /** The repository's lane kind (#434); undefined: none is given, null: it could not be read. */
    laneKind?: LaneKind | null;
}

function setUp(overrides: Partial<World> = {}) {
    const world: World = {
        origin: 'git@github.com:JBlaak/switchboard.git',
        isRepository: true,
        plans: [],
        summaries: [],
        issues: [],
        pullRequests: [],
        runDurations: [],
        defaultBranch: 'main',
        worktrees: [checkout(PROJECT, true)],
        owners: {},
        running: [],
        gh: true,
        availability: 'ok',
        ...overrides,
    };
    let now = 1_000_000;
    const clock = {now: () => now};
    /** Every `gh` request, in the order made. */
    const calls: string[] = [];

    const projectReads = fakeProjectGitHub();
    const github = {
        async available() {
            calls.push('available');
            return world.availability;
        },
        async issuesIn(repo: string, options: {closed: boolean}) {
            calls.push('issuesIn');
            projectReads.issues = world.gh ? world.issues : null;
            return projectReads.issuesIn(repo, options);
        },
        async pullRequestsIn(repo: string, options: {merged: boolean}) {
            calls.push('pullRequestsIn');
            projectReads.pullRequests = world.gh ? world.pullRequests : null;
            return projectReads.pullRequestsIn(repo, options);
        },
        async ciRunDurations(repo: string) {
            calls.push('ciRunDurations');
            projectReads.runDurations = world.gh ? world.runDurations : null;
            return projectReads.ciRunDurations(repo);
        },
        async plan(repo: string, number: number) {
            calls.push('plan #' + number);
            if (!world.gh) return null;
            return (
                world.plans.find((candidate) => candidate.repository === repo && candidate.number === number) ?? null
            );
        },
        async plansIn(_repo: string, {closed}: {closed: boolean}) {
            calls.push('plansIn');
            if (!world.gh) return null;
            return world.summaries.filter((candidate) => closed || candidate.state === 'open');
        },
        async plansOf() {
            return [];
        },
        async closingIssues() {
            return [];
        },
    };

    const git = {
        worktreeRoot: async (cwd: string) => (world.isRepository ? cwd : null),
        defaultBranch: async () => world.defaultBranch,
        ...fakeWorktrees(),
    };
    git.byRepository.set(PROJECT, world.worktrees);
    /** Clean's writes, in order; a path in `refused` is refused with git's reason. */
    const writes: string[] = [];
    const refused = new Map<string, string>();
    const worktreeWrites = {
        mainCheckout: async (cwd: string) => (world.isRepository ? PROJECT : cwd),
        async removeWorktree(repository: string, path: string, options?: {force?: boolean}): Promise<GitWrite> {
            writes.push(`${repository}: worktree remove ${options?.force ? '--force ' : ''}${path}`);
            const reason = refused.get(path);
            return reason ? {ok: false, reason} : {ok: true};
        },
        async pruneWorktrees(repository: string): Promise<GitWrite> {
            writes.push(`${repository}: worktree prune`);
            return {ok: true};
        },
    };
    const remotes = {originUrl: async () => world.origin};

    const plans = new PlanService({
        locate: () => null,
        transcripts: {locations: () => [], readSession: () => null},
        git,
        remotes,
        github,
        clock,
    });
    const service = new ProjectOverviewService({
        plans,
        owners: {issueSessions: async () => world.owners},
        running: () => world.running,
        git,
        worktreeWrites,
        remotes,
        github,
        laneKind: world.laneKind === undefined ? undefined : async () => world.laneKind ?? null,
        clock,
    });

    return {
        world,
        calls,
        git,
        writes,
        refused,
        service,
        advance: (ms: number) => {
            now += ms;
        },
    };
}

function answered(github: ProjectGitHubOverview | null) {
    assert.ok(github && github.ok, 'expected a GitHub answer');
    return github;
}

test('a project with a GitHub remote answers its plans, loose issues, PRs and worktrees in one call', async () => {
    /* Given */
    const {service} = setUp({
        summaries: [summary(112)],
        plans: [plan(112, [planIssue(113), planIssue(114)])],
        issues: [
            issue(112, {subIssues: 2}),
            issue(113, {parent: {repository: REPO, number: 112}}),
            issue(114, {parent: {repository: REPO, number: 112}}),
            issue(150),
        ],
        pullRequests: [pullRequest(119, [114])],
        worktrees: [checkout(PROJECT, true), checkout(WORKTREE)],
    });

    /* When */
    const answer = await service.overview(PROJECT);

    /* Then */
    assert.equal(answer.repository, REPO);
    assert.equal(answer.remote, false);
    const github = answered(answer.github);
    assert.equal(github.stale, false);
    assert.equal(github.plansPending, false);
    assert.equal(github.fetchedAt, 1_000_000);
    assert.deepEqual(
        github.plans.map((row) => row.plan.number),
        [112],
    );
    assert.deepEqual(
        github.plans[0].issues.map((row) => row.issue.number),
        [113, 114],
    );
    assert.deepEqual(
        github.loose.map((row) => row.issue.number),
        [150],
    );
    assert.deepEqual(
        github.pullRequests.map((row) => [row.pullRequest.number, row.plan?.number]),
        [[119, 112]],
    );
    assert.deepEqual(
        answer.worktrees.map((worktree) => worktree.path),
        [PROJECT, WORKTREE],
    );
});

test('an issue with a running session that owns it says so, and so does its worktree', async () => {
    /* Given */
    const {service} = setUp({
        issues: [issue(150)],
        worktrees: [checkout(PROJECT, true), checkout(WORKTREE)],
        owners: {[REPO + '#150']: 'session-1'},
        running: [
            {sessionId: 'session-1', projectPath: WORKTREE},
            {sessionId: 'session-2', projectPath: PROJECT},
            {sessionId: 'elsewhere', projectPath: '/code/other'},
        ],
    });

    /* When */
    const answer = await service.overview(PROJECT);

    /* Then */
    const github = answered(answer.github);
    assert.deepEqual(github.loose[0].status, {kind: 'running', sessionId: 'session-1'});
    assert.deepEqual(
        answer.worktrees.map((worktree) => worktree.running),
        [['session-2'], ['session-1']],
    );
    assert.deepEqual([...answer.running].sort(), ['session-1', 'session-2']);
});

test('a second call within three minutes does not touch gh', async () => {
    /* Given */
    const {service, calls, advance} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});
    await service.overview(PROJECT);
    const first = calls.length;

    /* When */
    advance(OVERVIEW_READS_MS - 1);
    const answer = await service.overview(PROJECT);

    /* Then */
    assert.equal(calls.length, first);
    assert.equal(answered(answer.github).stale, false);
});

test('a call after three minutes reads the issues and PRs again, but not the plans', async () => {
    /* Given */
    const {service, calls, advance} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});
    await service.overview(PROJECT);
    calls.length = 0;

    /* When */
    advance(OVERVIEW_READS_MS);
    const answer = await service.overview(PROJECT);

    /* Then */
    assert.deepEqual([...calls].sort(), ['issuesIn', 'pullRequestsIn']);
    const github = answered(answer.github);
    assert.equal(github.fetchedAt, 1_000_000 + OVERVIEW_READS_MS);
    assert.deepEqual(
        github.plans.map((row) => row.plan.number),
        [112],
    );
});

test('a poll a minute later, within five minutes, asks GitHub for the PRs and issues but not the plans', async () => {
    /* Given */
    const {world, service, calls, advance} = setUp({
        summaries: [summary(112)],
        plans: [plan(112, [planIssue(113)])],
        pullRequests: [pullRequest(119, [113])],
    });
    await service.overview(PROJECT);
    calls.length = 0;
    world.pullRequests = [pullRequest(119, [113]), pullRequest(120, [])];

    /* When */
    advance(OVERVIEW_PLANS_MS - 1);
    const answer = await service.overview(PROJECT);

    /* Then */
    assert.deepEqual([...calls].sort(), ['issuesIn', 'pullRequestsIn']);
    const github = answered(answer.github);
    assert.equal(github.stale, false);
    assert.deepEqual(
        github.plans.map((row) => row.plan.number),
        [112],
    );
    assert.deepEqual(github.pullRequests.map((row) => [row.pullRequest.number, row.plan?.number ?? null]).sort(), [
        [119, 112],
        [120, null],
    ]);
});

test('after five minutes the plans are asked of GitHub again', async () => {
    /* Given */
    const {world, service, calls, advance} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});
    await service.overview(PROJECT);
    calls.length = 0;
    world.summaries = [summary(112), summary(130)];
    world.plans = [plan(112, [planIssue(113)]), plan(130, [planIssue(131)])];

    /* When */
    advance(OVERVIEW_PLANS_MS);
    const answer = await service.overview(PROJECT);

    /* Then */
    assert.deepEqual([...calls].sort(), ['issuesIn', 'plan #112', 'plan #130', 'plansIn', 'pullRequestsIn']);
    assert.deepEqual(
        answered(answer.github)
            .plans.map((row) => row.plan.number)
            .sort(),
        [112, 130],
    );
});

test('the plans keep the time they were read while the issue and PR reads move fetchedAt on', async () => {
    /* Given */
    const {service, advance} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});
    const first = answered((await service.overview(PROJECT)).github);

    /* When */
    advance(OVERVIEW_READS_MS);
    const reread = answered((await service.overview(PROJECT)).github);
    advance(60_000);
    const minuteLater = answered((await service.overview(PROJECT)).github);

    /* Then */
    assert.equal(first.plansFetchedAt, 1_000_000);
    assert.equal(reread.fetchedAt, 1_000_000 + OVERVIEW_READS_MS);
    assert.equal(reread.plansFetchedAt, 1_000_000);
    assert.equal(minuteLater.fetchedAt, 1_000_000 + OVERVIEW_READS_MS);
    assert.equal(minuteLater.plansFetchedAt, 1_000_000);
});

test('after five minutes the plans carry the time of their new read', async () => {
    /* Given */
    const {service, advance} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});
    await service.overview(PROJECT);

    /* When */
    advance(OVERVIEW_PLANS_MS);
    const github = answered((await service.overview(PROJECT)).github);

    /* Then */
    assert.equal(github.fetchedAt, 1_000_000 + OVERVIEW_PLANS_MS);
    assert.equal(github.plansFetchedAt, 1_000_000 + OVERVIEW_PLANS_MS);
});

test('an answer without plans carries no plans read time', async () => {
    /* Given */
    const {service} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});

    /* When */
    const github = answered((await service.overview(PROJECT, {plans: false})).github);

    /* Then */
    assert.equal(github.plansPending, true);
    assert.equal('plansFetchedAt' in github, false);
});

test('closed plans are kept apart from the open ones: Show closed asks for its own', async () => {
    /* Given */
    const {service, calls, advance} = setUp({
        summaries: [summary(112), summary(90, 'closed')],
        plans: [plan(112, [planIssue(113)]), plan(90, [planIssue(91, 'closed')])],
    });
    await service.overview(PROJECT);
    calls.length = 0;

    /* When */
    advance(60_000);
    await service.overview(PROJECT, {closed: true});

    /* Then */
    assert.deepEqual([...calls].sort(), ['issuesIn', 'plan #112', 'plan #90', 'plansIn', 'pullRequestsIn']);
});

test('forgetting the plans, as an explicit reload does, asks GitHub for them again on the next call', async () => {
    /* Given */
    const {world, service, calls, advance} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});
    await service.overview(PROJECT);
    calls.length = 0;
    world.summaries = [summary(112), summary(130)];
    world.plans = [plan(112, [planIssue(113)]), plan(130, [planIssue(131)])];

    /* When */
    advance(60_000);
    await service.forgetPlans(PROJECT);
    const answer = await service.overview(PROJECT);

    /* Then */
    assert.deepEqual([...calls].sort(), ['issuesIn', 'plan #112', 'plan #130', 'plansIn', 'pullRequestsIn']);
    assert.deepEqual(
        answered(answer.github)
            .plans.map((row) => row.plan.number)
            .sort(),
        [112, 130],
    );
});

test('forgetting the plans within 30 s reads the issues and PRs afresh too', async () => {
    /* Given */
    const {service, calls, advance} = setUp({summaries: [], issues: [issue(150)]});
    await service.overview(PROJECT);
    calls.length = 0;

    /* When */
    advance(1_000);
    await service.forgetPlans(PROJECT);
    const answer = await service.overview(PROJECT);

    /* Then */
    // The plans themselves come from PlanService's own 30 s cache, which the Plan tab shares.
    assert.deepEqual([...calls].sort(), ['issuesIn', 'pullRequestsIn']);
    assert.equal(answered(answer.github).fetchedAt, 1_001_000);
});

test('a merge in the repository (forgetRepository, any case) reads its PRs and plans afresh on the next call', async () => {
    /* Given */
    const {service, calls, advance} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});
    await service.overview(PROJECT);
    calls.length = 0;

    /* When */
    // Past PlanService's own 30 s, which the merge forgets too, but well within the page's five minutes.
    advance(60_000);
    service.forgetRepository(REPO.toLowerCase());
    await service.overview(PROJECT);

    /* Then */
    assert.deepEqual([...calls].sort(), ['issuesIn', 'plan #112', 'plansIn', 'pullRequestsIn']);
});

test("a merge in another repository leaves this one's reads kept", async () => {
    /* Given */
    const {service, calls, advance} = setUp({summaries: [], issues: [issue(150)]});
    await service.overview(PROJECT);
    calls.length = 0;

    /* When */
    advance(1_000);
    service.forgetRepository('someone/else');
    await service.overview(PROJECT);

    /* Then */
    assert.deepEqual(calls, []);
});

test('a failed plan read is not kept: the next poll asks for the plans again, and serves the last good answer meanwhile', async () => {
    /* Given */
    const {world, service, calls, advance} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});
    await service.overview(PROJECT);
    advance(OVERVIEW_PLANS_MS);
    const missing = world.plans;
    world.plans = [];
    const failed = await service.overview(PROJECT);
    world.plans = missing;
    calls.length = 0;

    /* When */
    advance(60_000);
    const answer = await service.overview(PROJECT);

    /* Then */
    const stale = answered(failed.github);
    assert.equal(stale.stale, true);
    assert.equal(stale.fetchedAt, 1_000_000);
    assert.equal(stale.plansFetchedAt, 1_000_000);
    assert.deepEqual([...calls].sort(), ['issuesIn', 'plan #112', 'plansIn', 'pullRequestsIn']);
    const github = answered(answer.github);
    assert.equal(github.stale, false);
    assert.deepEqual(
        github.plans.map((row) => row.plan.number),
        [112],
    );
});

test('asked twice at once after five minutes, the plans are read once for both', async () => {
    /* Given */
    const {service, calls, advance} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});
    await service.overview(PROJECT);
    advance(OVERVIEW_PLANS_MS);
    calls.length = 0;

    /* When */
    await Promise.all([service.overview(PROJECT, {merged: false}), service.overview(PROJECT, {merged: true})]);

    /* Then */
    assert.equal(calls.filter((call) => call === 'plansIn').length, 1);
    assert.equal(calls.filter((call) => call === 'plan #112').length, 1);
});

test('a failed refresh serves the previous answer as stale, with when it was fetched', async () => {
    /* Given */
    const {world, service, advance} = setUp({issues: [issue(150)]});
    await service.overview(PROJECT);
    world.gh = false;

    /* When */
    advance(OVERVIEW_READS_MS);
    const answer = await service.overview(PROJECT);

    /* Then */
    const github = answered(answer.github);
    assert.equal(github.stale, true);
    assert.equal(github.fetchedAt, 1_000_000);
    assert.deepEqual(
        github.loose.map((row) => row.issue.number),
        [150],
    );
});

test('a refresh after a failed one is fresh again', async () => {
    /* Given */
    const {world, service, advance} = setUp({issues: [issue(150)]});
    await service.overview(PROJECT);
    world.gh = false;
    advance(OVERVIEW_READS_MS);
    await service.overview(PROJECT);
    world.gh = true;

    /* When */
    advance(1_000);
    const answer = await service.overview(PROJECT);

    /* Then */
    const github = answered(answer.github);
    assert.equal(github.stale, false);
    assert.equal(github.fetchedAt, 1_000_000 + OVERVIEW_READS_MS + 1_000);
});

test('asked without plans, it reads no plan, answers the issues and PRs with the plans pending, and the worktrees', async () => {
    /* Given */
    const {service, calls} = setUp({
        summaries: [summary(112)],
        plans: [plan(112, [planIssue(113), planIssue(114)])],
        issues: [
            issue(112, {subIssues: 2}),
            issue(113, {parent: {repository: REPO, number: 112}}),
            issue(114, {parent: {repository: REPO, number: 112}}),
            issue(150),
        ],
        pullRequests: [pullRequest(119, [114])],
        worktrees: [checkout(PROJECT, true), checkout(WORKTREE)],
    });

    /* When */
    const answer = await service.overview(PROJECT, {plans: false});

    /* Then */
    assert.deepEqual([...calls].sort(), ['issuesIn', 'pullRequestsIn']);
    const github = answered(answer.github);
    assert.equal(github.plansPending, true);
    assert.deepEqual(github.plans, []);
    assert.deepEqual(
        github.loose.map((row) => row.issue.number),
        [150],
    );
    assert.deepEqual(
        github.pullRequests.map((row) => [row.pullRequest.number, row.plan?.number]),
        [[119, 112]],
    );
    assert.deepEqual(
        answer.worktrees.map((worktree) => worktree.path),
        [PROJECT, WORKTREE],
    );
});

test('the answer without plans is kept apart from the full one: neither stands in for the other', async () => {
    /* Given */
    const {service, calls} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});
    await service.overview(PROJECT, {plans: false});

    /* When */
    const full = answered((await service.overview(PROJECT)).github);
    calls.length = 0;
    const quick = answered((await service.overview(PROJECT, {plans: false})).github);
    const again = answered((await service.overview(PROJECT)).github);

    /* Then */
    assert.equal(full.plansPending, false);
    assert.deepEqual(
        full.plans.map((row) => row.plan.number),
        [112],
    );
    assert.equal(quick.plansPending, true);
    assert.equal(again.plansPending, false);
    assert.deepEqual(calls, []);
});

test('asked with and without plans at once, gh and git are read once for both', async () => {
    /* Given */
    const {service, calls, git} = setUp({summaries: [summary(112)], plans: [plan(112, [planIssue(113)])]});

    /* When */
    const [quick, full] = await Promise.all([
        service.overview(PROJECT, {plans: false}),
        service.overview(PROJECT, {closed: true}),
    ]);

    /* Then */
    assert.equal(answered(quick.github).plansPending, true);
    assert.equal(answered(full.github).plansPending, false);
    assert.equal(calls.filter((call) => call === 'issuesIn').length, 1);
    assert.equal(calls.filter((call) => call === 'pullRequestsIn').length, 1);
    assert.deepEqual(git.calls, [PROJECT]);
});

test('without plans, Show closed asks nothing new', async () => {
    /* Given */
    const {service, calls} = setUp({issues: [issue(150)]});
    await service.overview(PROJECT, {plans: false});
    calls.length = 0;

    /* When */
    const answer = await service.overview(PROJECT, {plans: false, closed: true});

    /* Then */
    assert.deepEqual(calls, []);
    assert.equal(answered(answer.github).plansPending, true);
});

for (const [availability, reason] of [
    ['missing', 'no-gh'],
    ['unauthenticated', 'signed-out'],
    ['ok', 'unreachable'],
] as const) {
    test(`never answered, with gh ${availability}, says ${reason}`, async () => {
        /* Given */
        const {service} = setUp({gh: false, availability, worktrees: [checkout(PROJECT, true)]});

        /* When */
        const answer = await service.overview(PROJECT);

        /* Then */
        assert.deepEqual(answer.github, {ok: false, reason});
        assert.equal(answer.repository, REPO);
        assert.deepEqual(
            answer.worktrees.map((worktree) => worktree.path),
            [PROJECT],
        );
    });
}

test('closed plans and merged PRs are only answered when asked for', async () => {
    /* Given */
    const {service} = setUp({
        summaries: [summary(112), summary(90, 'closed')],
        plans: [plan(112, [planIssue(113)]), plan(90, [planIssue(91, 'closed')])],
        pullRequests: [pullRequest(119, [113]), pullRequest(95, [91], 'merged')],
    });

    /* When */
    const open = answered((await service.overview(PROJECT)).github);
    const all = answered((await service.overview(PROJECT, {closed: true, merged: true})).github);

    /* Then */
    assert.deepEqual(
        open.plans.map((row) => row.plan.number),
        [112],
    );
    assert.deepEqual(
        open.pullRequests.map((row) => row.pullRequest.number),
        [119],
    );
    assert.deepEqual(
        all.plans.map((row) => row.plan.number),
        [112, 90],
    );
    assert.deepEqual(
        all.pullRequests.map((row) => [row.pullRequest.number, row.plan?.number]),
        [
            [119, 112],
            [95, 90],
        ],
    );
});

test("a merged PR never stands for an open issue's PR", async () => {
    /* Given */
    const {service} = setUp({issues: [issue(150)], pullRequests: [pullRequest(95, [150], 'merged')]});

    /* When */
    const github = answered((await service.overview(PROJECT, {merged: true})).github);

    /* Then */
    assert.equal(github.loose[0].pullRequest, null);
    assert.deepEqual(
        github.pullRequests.map((row) => row.pullRequest.number),
        [95],
    );
});

test("a PR closed without merging is listed after the open ones, and never stands for an open issue's PR", async () => {
    /* Given */
    const {service} = setUp({
        issues: [issue(150)],
        pullRequests: [pullRequest(96, [150], 'closed'), pullRequest(119, [])],
    });

    /* When */
    const github = answered((await service.overview(PROJECT, {merged: true})).github);

    /* Then */
    assert.equal(github.loose[0].pullRequest, null);
    assert.deepEqual(
        github.pullRequests.map((row) => [row.pullRequest.number, row.pullRequest.state]),
        [
            [119, 'open'],
            [96, 'closed'],
        ],
    );
});

test('a project without a GitHub remote answers its worktrees without calling gh', async () => {
    /* Given */
    const {service, calls} = setUp({origin: null, running: [{sessionId: 'session-1', projectPath: PROJECT}]});

    /* When */
    const answer = await service.overview(PROJECT);

    /* Then */
    assert.equal(answer.repository, null);
    assert.equal(answer.github, null);
    assert.deepEqual(
        answer.worktrees.map((worktree) => [worktree.path, worktree.running]),
        [[PROJECT, ['session-1']]],
    );
    assert.deepEqual(calls, []);
});

test('a project that is not a git repository answers its running sessions only', async () => {
    /* Given */
    const {service, calls, git} = setUp({
        isRepository: false,
        running: [{sessionId: 'session-1', projectPath: PROJECT + '/sub'}],
    });

    /* When */
    const answer = await service.overview(PROJECT);

    /* Then */
    assert.deepEqual(answer.worktrees, []);
    assert.deepEqual(answer.running, ['session-1']);
    assert.deepEqual(calls, []);
    assert.deepEqual(git.calls, []);
});

test('an ssh project answers its running sessions only, with no git or gh reads', async () => {
    /* Given */
    const remote = 'ssh://joris@build-box/srv/app';
    let gitAsked = false;
    const {service, calls, git} = setUp({
        running: [
            {sessionId: 'remote-1', projectPath: remote},
            {sessionId: 'local-1', projectPath: PROJECT},
        ],
    });
    const worktreeRoot = git.worktreeRoot;
    git.worktreeRoot = async (cwd) => {
        gitAsked = true;
        return worktreeRoot(cwd);
    };

    /* When */
    const answer = await service.overview(remote);

    /* Then */
    assert.deepEqual(answer, {
        projectPath: remote,
        remote: true,
        repository: null,
        github: null,
        worktrees: [],
        running: ['remote-1'],
    });
    assert.deepEqual(calls, []);
    assert.deepEqual(git.calls, []);
    assert.equal(gitAsked, false);
});

test('a parent in another repository leaves the issue loose in this one', async () => {
    /* Given */
    const {service} = setUp({issues: [issue(150, {parent: {repository: 'JBlaak/other', number: 150}})]});

    /* When */
    const github = answered((await service.overview(PROJECT)).github);

    /* Then */
    assert.deepEqual(
        github.loose.map((row) => [row.issue.number, row.issue.parent]),
        [[150, null]],
    );
    assert.deepEqual(github.plans, []);
});

// ── Clean ──

const MERGED = PROJECT + '/.claude/worktrees/113-done';

test('Clean removes the merged, clean worktrees with no session running, without force, then prunes', async () => {
    /* Given */
    const {service, writes} = setUp({
        worktrees: [
            {...checkout(PROJECT, true), merged: false},
            {...checkout(MERGED), merged: true},
            {...checkout(WORKTREE), merged: true, changedFiles: 1},
            {...checkout(PROJECT + '/.claude/worktrees/locked'), merged: true, locked: true},
            {...checkout(PROJECT + '/.claude/worktrees/open'), ahead: 2},
            {...checkout(PROJECT + '/.claude/worktrees/busy'), merged: true},
        ],
        running: [{sessionId: 'session-1', projectPath: PROJECT + '/.claude/worktrees/busy/src'}],
    });

    /* When */
    const result = await service.cleanWorktrees(PROJECT);

    /* Then */
    assert.deepEqual(result, {removed: [MERGED], failed: []});
    assert.deepEqual(writes, [`${PROJECT}: worktree remove ${MERGED}`, `${PROJECT}: worktree prune`]);
});

test('a worktree git refuses to remove is answered with its reason, and the others still go', async () => {
    /* Given */
    const other = PROJECT + '/.claude/worktrees/120-also-done';
    const {service, writes, refused} = setUp({
        worktrees: [checkout(PROJECT, true), {...checkout(MERGED), merged: true}, {...checkout(other), merged: true}],
    });
    refused.set(MERGED, "fatal: '" + MERGED + "' contains modified or untracked files, use --force to delete it");

    /* When */
    const result = await service.cleanWorktrees(PROJECT);

    /* Then */
    assert.deepEqual(result, {
        removed: [other],
        failed: [{path: MERGED, reason: refused.get(MERGED)}],
    });
    assert.deepEqual(writes.at(-1), `${PROJECT}: worktree prune`);
});

test('nothing superfluous: Clean writes nothing, not even a prune', async () => {
    /* Given */
    const {service, writes} = setUp({worktrees: [checkout(PROJECT, true), checkout(WORKTREE)]});

    /* When */
    const result = await service.cleanWorktrees(PROJECT);

    /* Then */
    assert.deepEqual(result, {removed: [], failed: []});
    assert.deepEqual(writes, []);
});

test('Clean leaves an ssh project alone, and a folder that is no repository', async () => {
    /* Given */
    const {service, writes, git} = setUp({isRepository: false});

    /* When */
    const remote = await service.cleanWorktrees('ssh://joris@build-box/srv/app');
    const local = await service.cleanWorktrees(PROJECT);

    /* Then */
    assert.deepEqual(remote, {removed: [], failed: []});
    assert.deepEqual(local, {removed: [], failed: []});
    assert.deepEqual(writes, []);
    assert.deepEqual(git.calls, []);
});

// ── The merge queue (#315) ──

const MINUTE = 60_000;

test('a repository whose PRs show the merge queue answers the queue, with estimates from its CI runs', async () => {
    /* Given */
    const {service, calls} = setUp({
        pullRequests: [
            queued(201, 'First in the merge queue; merges once CI passes'),
            queued(202, 'Number 2 in the merge queue'),
            pullRequest(203, []),
        ],
        runDurations: [10 * MINUTE, 12 * MINUTE, 14 * MINUTE],
        defaultBranch: 'trunk',
    });

    /* When */
    const github = answered((await service.overview(PROJECT)).github);

    /* Then */
    const queue = github.mergeQueue;
    assert.ok(queue, 'expected a merge queue');
    assert.equal(queue.head?.number, 201);
    assert.deepEqual(
        queue.entries.map((entry) => [entry.number, entry.position]),
        [[202, 2]],
    );
    assert.equal(queue.runMs, 12 * MINUTE);
    // The head's CI not started: a run and a queue step; the entry behind it one more of each.
    assert.equal(queue.clearsInMs, 2 * (12 * MINUTE + MINUTE));
    assert.equal(calls.filter((call) => call === 'ciRunDurations').length, 1);
    assert.deepEqual(
        github.pullRequests.map((row) => 'queue' in row.pullRequest),
        [false, false, false],
    );
});

test('the queue reads its trunk from git: a stack ends at it', async () => {
    /* Given */
    const base = queued(202, 'Number 2 in the merge queue');
    base.queue.baseRef = 'develop';
    base.headRef = 'feature';
    const top = queued(203, 'Number 3 in the merge queue');
    top.queue.baseRef = 'feature';
    const {service} = setUp({pullRequests: [base, top], defaultBranch: 'develop'});

    /* When */
    const queue = answered((await service.overview(PROJECT)).github).mergeQueue;

    /* Then */
    assert.deepEqual(
        queue?.entries.map((entry) => [entry.number, entry.members.map((member) => member.number)]),
        [
            [202, [202]],
            [203, [202, 203]],
        ],
    );
});

test('a repository that does not use the merge queue answers none, and its CI runs are never read', async () => {
    /* Given */
    const {service, calls} = setUp({pullRequests: [pullRequest(119, [])], runDurations: [MINUTE, MINUTE, MINUTE]});

    /* When */
    const github = answered((await service.overview(PROJECT)).github);

    /* Then */
    assert.equal(github.mergeQueue, null);
    assert.ok(!calls.includes('ciRunDurations'));
});

test('a queue lane shows its merge queue without any labelled PR; a Switchboard lane none, labels or not (#434)', async () => {
    /* Given */
    const queueLane = setUp({pullRequests: [pullRequest(119, [])], laneKind: 'queue'});
    const labelled = pullRequest(120, [], 'open', {labels: ['automerge:opt-in']});
    const switchboardLane = setUp({pullRequests: [labelled], laneKind: 'switchboard'});
    const unknown = setUp({pullRequests: [labelled], laneKind: null});

    /* When */
    const queue = answered((await queueLane.service.overview(PROJECT)).github).mergeQueue;
    const none = answered((await switchboardLane.service.overview(PROJECT)).github).mergeQueue;
    const fallback = answered((await unknown.service.overview(PROJECT)).github).mergeQueue;

    /* Then */
    assert.ok(queue);
    assert.equal(queue.head, null);
    assert.equal(none, null);
    assert.ok(fallback);
});

test('a Switchboard lane answers its CI run time for its section’s estimate; any other repository none (#441)', async () => {
    /* Given */
    const runs = [MINUTE, 3 * MINUTE, 5 * MINUTE];
    const switchboardLane = setUp({pullRequests: [pullRequest(119, [])], laneKind: 'switchboard', runDurations: runs});
    const queueLane = setUp({pullRequests: [pullRequest(119, [])], laneKind: 'queue', runDurations: runs});

    /* When */
    const lane = answered((await switchboardLane.service.overview(PROJECT)).github).switchboardLane;
    const queue = answered((await queueLane.service.overview(PROJECT)).github).switchboardLane;

    /* Then */
    assert.deepEqual(lane, {runMs: 3 * MINUTE});
    assert.equal(queue, null);
});

test('a merged PR that carried a queue label does not make the repository a queue one', async () => {
    /* Given */
    const merged = pullRequest(95, [], 'merged', {labels: ['automerge:opt-in']});
    const {service, calls} = setUp({pullRequests: [merged]});

    /* When */
    const github = answered((await service.overview(PROJECT, {merged: true})).github);

    /* Then */
    assert.equal(github.mergeQueue, null);
    assert.ok(!calls.includes('ciRunDurations'));
});

test('the merge queue is cached with the rest: a second call within three minutes reads nothing, and its estimates count down', async () => {
    /* Given */
    const head = queued(201, 'First in the merge queue; merges once CI passes');
    head.queue.checks = [{name: 'test', state: 'running', startedAt: 1_000_000}];
    const {service, calls, advance} = setUp({
        pullRequests: [head],
        runDurations: [10 * MINUTE, 10 * MINUTE, 10 * MINUTE],
    });
    const first = answered((await service.overview(PROJECT)).github).mergeQueue;
    calls.length = 0;

    /* When */
    advance(20_000);
    const second = answered((await service.overview(PROJECT)).github).mergeQueue;

    /* Then */
    assert.deepEqual(calls, []);
    assert.equal(first?.head?.estimateMs, 10 * MINUTE + 30_000);
    assert.equal(second?.head?.estimateMs, 10 * MINUTE + 30_000 - 20_000);
});

test('after a failed refresh the merge queue is served stale with the rest', async () => {
    /* Given */
    const {world, service, advance} = setUp({
        pullRequests: [queued(201, 'First in the merge queue; merges once CI passes')],
    });
    await service.overview(PROJECT);
    world.gh = false;

    /* When */
    advance(OVERVIEW_READS_MS);
    const github = answered((await service.overview(PROJECT)).github);

    /* Then */
    assert.equal(github.stale, true);
    assert.equal(github.mergeQueue?.head?.number, 201);
});

test('CI run durations that could not be read leave the queue without estimates, not the page without an answer', async () => {
    /* Given */
    const {service} = setUp({
        pullRequests: [queued(201, 'First in the merge queue; merges once CI passes')],
        runDurations: null,
    });

    /* When */
    const answer = answered((await service.overview(PROJECT)).github);

    /* Then */
    assert.equal(answer.stale, false);
    assert.equal(answer.mergeQueue?.head?.number, 201);
    assert.equal(answer.mergeQueue?.runMs, null);
});

test('asked without plans, the answer carries the merge queue too', async () => {
    /* Given */
    const {service, calls} = setUp({
        pullRequests: [queued(201, 'First in the merge queue; merges once CI passes')],
        runDurations: [MINUTE * 5, MINUTE * 5, MINUTE * 5],
    });

    /* When */
    const github = answered((await service.overview(PROJECT, {plans: false})).github);

    /* Then */
    assert.equal(github.plansPending, true);
    assert.equal(github.mergeQueue?.head?.number, 201);
    assert.equal(github.mergeQueue?.runMs, 5 * MINUTE);
    assert.deepEqual([...calls].sort(), ['ciRunDurations', 'issuesIn', 'pullRequestsIn']);
});

test('asked with and without plans at once, the CI runs are read once for both', async () => {
    /* Given */
    const {service, calls} = setUp({
        pullRequests: [queued(201, 'First in the merge queue; merges once CI passes')],
    });

    /* When */
    const [quick, full] = await Promise.all([service.overview(PROJECT, {plans: false}), service.overview(PROJECT)]);

    /* Then */
    assert.equal(answered(quick.github).mergeQueue?.head?.number, 201);
    assert.equal(answered(full.github).mergeQueue?.head?.number, 201);
    assert.equal(calls.filter((call) => call === 'ciRunDurations').length, 1);
});

// ── The raw reads Ship status shares ──

test('the reads Ship status asks for are the full overview’s: asking both reads GitHub once', async () => {
    /* Given */
    const {service, calls} = setUp({
        summaries: [summary(112)],
        plans: [plan(112, [planIssue(113)])],
        issues: [issue(112, {subIssues: 1}), issue(150)],
        pullRequests: [pullRequest(119, [150])],
    });
    await service.overview(PROJECT);
    const first = calls.length;

    /* When */
    const reads = await service.repositoryReads(PROJECT);

    /* Then */
    assert.equal(calls.length, first);
    assert.ok(reads.ok);
    assert.equal(reads.repository, REPO);
    assert.equal(reads.stale, false);
    assert.deepEqual(
        reads.plans.map((source) => source.plan.number),
        [112],
    );
    assert.deepEqual(
        reads.issues.map((read) => read.number),
        [112, 150],
    );
    assert.deepEqual(reads.pullRequests[0].closes, [{repository: REPO, number: 150}]);
});

test('the reads for Ship status answer why there are none: no repository, or an ssh project', async () => {
    /* Given */
    const {service, calls} = setUp({origin: null});

    /* When */
    const local = await service.repositoryReads(PROJECT);
    const remote = await service.repositoryReads('ssh://joris@build-box/srv/app');

    /* Then */
    assert.deepEqual(local, {ok: false, reason: 'no-repository'});
    assert.deepEqual(remote, {ok: false, reason: 'remote'});
    assert.deepEqual(calls, []);
});

test('the reads for Ship status are served stale after a failed refresh', async () => {
    /* Given */
    const {service, world, advance} = setUp({issues: [issue(150)]});
    await service.repositoryReads(PROJECT);
    world.gh = false;

    /* When */
    advance(OVERVIEW_READS_MS);
    const reads = await service.repositoryReads(PROJECT);

    /* Then */
    assert.ok(reads.ok);
    assert.equal(reads.stale, true);
    assert.equal(reads.fetchedAt, 1_000_000);
});
