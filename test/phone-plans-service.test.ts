import {test} from 'node:test';
import assert from 'node:assert/strict';

import {PhonePlansService, type PlanRequest} from '../src/application/services/phone-plans-service';
import {PLANS_UNREADABLE} from '../src/domain/phone/plans';
import {silentLog} from './support/fakes';
import {diamond, issue, key, merged, needs, plan, pr, REPO} from './support/plans';
import type {ActiveSession} from '../src/application/model/active-session';
import type {SessionOptions} from '../src/domain/launch/session-options';
import type {IssueWorktreeRequest, IssueWorktreeResult} from '../src/domain/plan/issue-session';
import type {Plan, PlanSummary} from '../src/domain/plan/model';
import type {ServerMessage} from '../src/domain/phone/protocol';
import type {Project} from '../src/domain/project/project';
import type {IssuePlanPin} from '../src/domain/project/project-list';

/**
 * The phone's Plans tab in main: the list's sections from the pinned plans
 * and the projects with a running session, one plan laid out with its
 * sessions, and the three starts. GitHub, git and the launch are fakes; what
 * the phone was sent and what was launched is checked.
 */

const APP = '/code/app';
const SITE = '/code/site';
const APP_COPY = '/code/app-copy';
const NOTES = '/code/notes';

function summary(number: number, repository = REPO): PlanSummary {
    return {
        repository,
        number,
        title: 'Plan ' + number,
        state: 'open',
        updatedAt: '2026-11-01T00:00:00Z',
        open: 1,
        total: 2,
        current: 1,
        levels: 1,
    };
}

function project(projectPath: string, modified: string): Project {
    return {
        projectPath,
        folder: projectPath.replace(/\//g, '-'),
        sessions: [
            {
                sessionId: 'row-' + projectPath,
                summary: '',
                firstPrompt: '',
                projectPath,
                created: modified,
                modified,
                messageCount: 1,
                name: null,
                starred: 0,
                archived: 0,
            },
        ],
    };
}

function harness() {
    let projects: Project[] = [
        project(APP, '2026-11-02T00:00:00Z'),
        project(SITE, '2026-11-03T00:00:00Z'),
        project(APP_COPY, '2026-11-01T00:00:00Z'),
        project(NOTES, '2026-11-04T00:00:00Z'),
        project('ssh://me@vm/srv/app', '2026-11-05T00:00:00Z'),
    ];
    /** Running session id → its project path; an id it once had → its current one. */
    const sessions = new Map<string, string>();
    const rekeyed = new Map<string, string>();
    const repositories = new Map<string, string>([
        [APP, REPO],
        [APP_COPY, 'Acme/App'],
        [SITE, 'acme/site'],
    ]);
    const openPlans = new Map<string, PlanSummary[] | null>([
        [REPO, [summary(1), summary(2)]],
        ['acme/site', [summary(3, 'acme/site')]],
    ]);
    const plans = new Map<string, Plan>();
    let pins: IssuePlanPin[] = [];
    let owners: Record<string, string> = {};
    const prepared: IssueWorktreeRequest[] = [];
    let prepare: (request: IssueWorktreeRequest) => IssueWorktreeResult = (request) => ({
        ok: true,
        worktreePath: `${request.projectPath}/.claude/worktrees/${request.issue.number}-x`,
        branch: `${request.issue.number}-x`,
        prompt: `Work on #${request.issue.number}`,
    });
    const launches: {projectPath: string; options: SessionOptions}[] = [];
    let launchError: string | null = null;
    const plansInCalls: string[] = [];

    const service = new PhonePlansService({
        plans: {
            plan: async (repository, number) => plans.get(`${repository}#${number}`) ?? null,
            plansIn: async (repository) => {
                plansInCalls.push(repository);
                return openPlans.get(repository.toLowerCase()) ?? null;
            },
            repositoryOf: async (path) => repositories.get(path) ?? null,
        },
        issueSessions: {
            issueSessions: async () => owners,
            prepareIssueWorktree: async (request) => (prepared.push(request), prepare(request)),
        },
        pinnedPlans: {getPinnedIssuePlans: () => pins},
        projects: {list: () => projects},
        registry: {
            get: (id) => (sessions.has(id) ? ({projectPath: sessions.get(id)} as ActiveSession) : undefined),
            find: (id) => {
                const current = rekeyed.get(id) ?? id;
                return sessions.has(current) ? {key: current, session: {} as ActiveSession} : null;
            },
        },
        running: {runningSessionIds: () => [...sessions.keys()]},
        settings: {effective: () => ({permissionMode: 'auto', worktree: true, addDirs: '/shared'})},
        log: silentLog,
    });

    const sent: ServerMessage[] = [];
    const ask = (message: PlanRequest) =>
        service.message(
            {
                send: (answer) => sent.push(answer),
                launch: async (projectPath, options) => {
                    if (launchError) return {error: launchError};
                    launches.push({projectPath, options});
                    return {sessionId: 'new-' + launches.length};
                },
            },
            message,
        );

    return {
        ask,
        sent,
        launches,
        prepared,
        plansInCalls,
        run: (id: string, projectPath: string) => sessions.set(id, projectPath),
        rekey: (from: string, to: string) => rekeyed.set(from, to),
        setPins: (next: IssuePlanPin[]) => (pins = next),
        setPlan: (next: Plan) => plans.set(`${next.repository}#${next.number}`, next),
        setOpenPlans: (repository: string, next: PlanSummary[] | null) => openPlans.set(repository, next),
        setOwners: (next: Record<string, string>) => (owners = next),
        setPrepare: (next: typeof prepare) => (prepare = next),
        failLaunch: (error: string) => (launchError = error),
        setProjects: (next: Project[]) => (projects = next),
    };
}

// ── The list ──

test('the list has a section per local GitHub project with a running session, newest first', async () => {
    /* Given */
    const h = harness();
    h.run('a', APP);
    h.run('s', SITE);
    h.run('n', NOTES);
    h.run('vm', 'ssh://me@vm/srv/app');

    /* When */
    await h.ask({type: 'plans-list'});

    /* Then */
    const [answer] = h.sent;
    assert.equal(answer!.type, 'plans');
    const sections = (answer as Extract<ServerMessage, {type: 'plans'}>).sections;
    assert.deepEqual(
        sections.map((s) => [s.kind, s.projectPath, s.plans.map((p) => p.number)]),
        [
            ['project', SITE, [3]],
            ['project', APP, [1, 2]],
        ],
    );
});

test('a session in a project’s worktree counts for the project', async () => {
    /* Given */
    const h = harness();
    h.run('w', `${APP}/.claude/worktrees/12-fix`);

    /* When */
    await h.ask({type: 'plans-list'});

    /* Then */
    const sections = (h.sent[0] as Extract<ServerMessage, {type: 'plans'}>).sections;
    assert.deepEqual(
        sections.map((s) => s.projectPath),
        [APP],
    );
});

test('two checkouts of one repository list it once, under the newer', async () => {
    /* Given */
    const h = harness();
    h.run('a', APP);
    h.run('c', APP_COPY);

    /* When */
    await h.ask({type: 'plans-list'});

    /* Then */
    const sections = (h.sent[0] as Extract<ServerMessage, {type: 'plans'}>).sections;
    assert.deepEqual(
        sections.map((s) => s.projectPath),
        [APP],
    );
});

test('a project whose plans could not be read gets an error section, the rest are listed', async () => {
    /* Given */
    const h = harness();
    h.run('a', APP);
    h.run('s', SITE);
    h.setOpenPlans('acme/site', null);

    /* When */
    await h.ask({type: 'plans-list'});

    /* Then */
    const sections = (h.sent[0] as Extract<ServerMessage, {type: 'plans'}>).sections;
    assert.deepEqual(
        sections.map((s) => [s.projectPath, s.error ?? null, s.plans.length]),
        [
            [SITE, PLANS_UNREADABLE, 0],
            [APP, null, 2],
        ],
    );
});

test('pinned plans come first and are not listed again; their repository is read once', async () => {
    /* Given */
    const h = harness();
    h.run('a', APP);
    h.setPins([{repository: REPO, number: 2, title: 'Pinned two', pinnedAt: 1, projectPath: APP}]);

    /* When */
    await h.ask({type: 'plans-list'});

    /* Then */
    const sections = (h.sent[0] as Extract<ServerMessage, {type: 'plans'}>).sections;
    assert.deepEqual(
        sections.map((s) => [s.kind, s.plans.map((p) => [p.number, p.title])]),
        [
            ['pinned', [[2, 'Plan 2']]],
            ['project', [[1, 'Plan 1']]],
        ],
    );
    assert.deepEqual(h.plansInCalls, [REPO]);
});

// ── One plan ──

test('plan-get answers the plan laid out, with the running sessions that own its issues', async () => {
    /* Given */
    const h = harness();
    h.setPlan(diamond());
    h.run('current', `${APP}/.claude/worktrees/12-x`);
    h.rekey('old', 'current');
    h.setOwners({[`${REPO}#12`]: 'old', [`${REPO}#11`]: 'exited'});

    /* When */
    await h.ask({type: 'plan-get', repository: REPO, number: 1, projectPath: APP});

    /* Then */
    const answer = h.sent[0] as Extract<ServerMessage, {type: 'plan'}>;
    assert.equal(answer.type, 'plan');
    assert.equal(answer.plan.projectPath, APP);
    assert.deepEqual(
        answer.plan.issues.filter((i) => i.sessionId).map((i) => [i.number, i.sessionId]),
        [[12, 'current']],
    );
});

test('plan-get on a plan GitHub has not got answers plan-error', async () => {
    /* Given */
    const h = harness();

    /* When */
    await h.ask({type: 'plan-get', repository: REPO, number: 404, projectPath: APP});

    /* Then */
    assert.deepEqual(h.sent, [
        {type: 'plan-error', repository: REPO, number: 404, error: `Couldn’t read ${REPO}#404 from GitHub.`},
    ]);
});

// ── Starting ──

test('an issue start makes its worktree and starts there with the defaults, minus --worktree', async () => {
    /* Given */
    const h = harness();
    h.setPlan(diamond());

    /* When */
    await h.ask({
        type: 'plan-start',
        requestId: 'r1',
        projectPath: APP,
        plan: key(1),
        start: {kind: 'issue', ...key(12)},
    });

    /* Then */
    assert.deepEqual(h.launches, [
        {
            projectPath: `${APP}/.claude/worktrees/12-x`,
            options: {permissionMode: 'auto', addDirs: '/shared', initialPrompt: 'Work on #12'},
        },
    ]);
    assert.deepEqual(h.sent, [{type: 'plan-started', requestId: 'r1', sessionId: 'new-1'}]);
});

test('an issue start passes on Replace or Continue, and its warning comes back', async () => {
    /* Given */
    const h = harness();
    h.setPlan(diamond());
    h.setPrepare(() => ({
        ok: true,
        worktreePath: '/wt',
        branch: '13-x',
        prompt: 'p',
        warning: 'No open PR to stack on.',
    }));

    /* When */
    await h.ask({
        type: 'plan-start',
        requestId: 'r1',
        projectPath: APP,
        plan: key(1),
        start: {kind: 'issue', ...key(13), existing: 'reuse'},
    });

    /* Then */
    assert.equal(h.prepared[0]!.existing, 'reuse');
    assert.deepEqual(h.sent, [
        {type: 'plan-started', requestId: 'r1', sessionId: 'new-1', warning: 'No open PR to stack on.'},
    ]);
});

test('an issue whose branch exists is refused with what is on it; its session only while it runs', async () => {
    /* Given */
    const h = harness();
    h.setPlan(diamond());
    h.run('live', APP);
    const existing = {branch: '12-x', worktreePath: '/wt', main: false, changedFiles: 1, ahead: 2};
    h.setPrepare((request) => ({
        ok: false,
        reason: 'Branch 12-x exists already',
        existing: {...existing, sessionId: request.issue.number === 12 ? 'live' : 'gone'},
    }));

    /* When */
    await h.ask({
        type: 'plan-start',
        requestId: 'r1',
        projectPath: APP,
        plan: key(1),
        start: {kind: 'issue', ...key(12)},
    });
    await h.ask({
        type: 'plan-start',
        requestId: 'r2',
        projectPath: APP,
        plan: key(1),
        start: {kind: 'issue', ...key(14)},
    });

    /* Then */
    assert.deepEqual(h.sent, [
        {
            type: 'plan-start-failed',
            requestId: 'r1',
            reason: 'Branch 12-x exists already',
            existing: {branch: '12-x', changedFiles: 1, ahead: 2, main: false, sessionId: 'live'},
        },
        {
            type: 'plan-start-failed',
            requestId: 'r2',
            reason: 'Branch 12-x exists already',
            existing: {branch: '12-x', changedFiles: 1, ahead: 2, main: false, sessionId: null},
        },
    ]);
    assert.deepEqual(h.launches, []);
});

test('an issue that is not in the plan is refused before any worktree is made', async () => {
    /* Given */
    const h = harness();
    h.setPlan(diamond());

    /* When */
    await h.ask({
        type: 'plan-start',
        requestId: 'r1',
        projectPath: APP,
        plan: key(1),
        start: {kind: 'issue', ...key(77)},
    });

    /* Then */
    assert.deepEqual(h.sent, [{type: 'plan-start-failed', requestId: 'r1', reason: '#77 is not part of #1.'}]);
    assert.deepEqual(h.prepared, []);
});

test('a start in a project on a VM, or one the Mac does not know, is refused', async () => {
    /* Given */
    const h = harness();
    h.setPlan(diamond());

    /* When */
    await h.ask({
        type: 'plan-start',
        requestId: 'r1',
        projectPath: 'ssh://me@vm/srv/app',
        plan: key(1),
        start: {kind: 'level'},
    });
    await h.ask({type: 'plan-start', requestId: 'r2', projectPath: '/nowhere', plan: key(1), start: {kind: 'level'}});

    /* Then */
    assert.deepEqual(
        h.sent.map((m) => m.type),
        ['plan-start-failed', 'plan-start-failed'],
    );
    assert.deepEqual(h.launches, []);
});

test('a start on a plan GitHub has not got is refused', async () => {
    /* Given */
    const h = harness();

    /* When */
    await h.ask({type: 'plan-start', requestId: 'r1', projectPath: APP, plan: key(404), start: {kind: 'level'}});

    /* Then */
    assert.deepEqual(h.sent, [
        {type: 'plan-start-failed', requestId: 'r1', reason: `Couldn’t read ${REPO}#404 from GitHub.`},
    ]);
});

test('Start level makes a worktree per Ready issue and starts one coordinating session in the project', async () => {
    /* Given */
    const h = harness();
    h.setPlan(plan([merged(10), needs(11, [10]), needs(12, [10]), needs(13, [11])]));

    /* When */
    await h.ask({type: 'plan-start', requestId: 'r1', projectPath: APP, plan: key(1), start: {kind: 'level'}});

    /* Then */
    assert.deepEqual(
        h.prepared.map((r) => r.issue.number),
        [11, 12],
    );
    assert.equal(h.launches.length, 1);
    const [launch] = h.launches;
    assert.equal(launch!.projectPath, APP);
    assert.equal(launch!.options.worktree, undefined);
    assert.equal(launch!.options.addDirs, `/shared,${APP}/.claude/worktrees/11-x,${APP}/.claude/worktrees/12-x`);
    assert.match(launch!.options.initialPrompt!, /^You coordinate level 2 of #1: 2 issues/);
    assert.deepEqual(h.sent, [{type: 'plan-started', requestId: 'r1', sessionId: 'new-1'}]);
});

test('Start level with some worktrees failing starts on the rest and says which failed', async () => {
    /* Given */
    const h = harness();
    h.setPlan(plan([issue(10), issue(11), issue(12)]));
    h.setPrepare((request) =>
        request.issue.number === 11
            ? {ok: false, reason: 'Branch 11-x exists already'}
            : {ok: true, worktreePath: '/wt/' + request.issue.number, branch: 'b', prompt: 'p'},
    );

    /* When */
    await h.ask({type: 'plan-start', requestId: 'r1', projectPath: APP, plan: key(1), start: {kind: 'level'}});

    /* Then */
    assert.deepEqual(h.sent, [
        {
            type: 'plan-started',
            requestId: 'r1',
            sessionId: 'new-1',
            warning: 'Started a session with 2 of 3 agents. #11: Branch 11-x exists already',
        },
    ]);
});

test('Start level with every worktree failing starts nothing', async () => {
    /* Given */
    const h = harness();
    h.setPlan(plan([issue(10)]));
    h.setPrepare(() => ({ok: false, reason: 'No repository'}));

    /* When */
    await h.ask({type: 'plan-start', requestId: 'r1', projectPath: APP, plan: key(1), start: {kind: 'level'}});

    /* Then */
    assert.deepEqual(h.sent, [
        {type: 'plan-start-failed', requestId: 'r1', reason: 'The session didn’t start. #10: No repository'},
    ]);
    assert.deepEqual(h.launches, []);
});

test('Start level is refused on a wayfinder map, a cleared plan and a level with nothing ready', async () => {
    /* Given */
    const h = harness();
    h.setPlan(plan([issue(10)], {number: 1, wayfinder: true}));
    h.setPlan(plan([merged(10)], {number: 2}));
    h.setPlan(plan([issue(10, {pullRequests: [pr(5, 'open')]})], {number: 3}));

    /* When */
    for (const number of [1, 2, 3]) {
        await h.ask({
            type: 'plan-start',
            requestId: 'r' + number,
            projectPath: APP,
            plan: key(number),
            start: {kind: 'level'},
        });
    }

    /* Then */
    assert.deepEqual(
        h.sent.map((m) => (m.type === 'plan-start-failed' ? m.reason : m.type)),
        [
            'A wayfinder map has no Start level: start a ticket or a launcher instead.',
            'Every level of this plan is cleared.',
            'Nothing on level 1 is ready to start.',
        ],
    );
    assert.deepEqual(h.launches, []);
});

test('a map launcher starts in the project with its skill and the project’s own defaults', async () => {
    /* Given */
    const h = harness();

    /* When */
    await h.ask({
        type: 'plan-start',
        requestId: 'r1',
        projectPath: APP,
        plan: key(420),
        start: {kind: 'launcher', launcher: 'reconcile'},
    });

    /* Then */
    assert.deepEqual(h.launches, [
        {
            projectPath: APP,
            options: {
                permissionMode: 'auto',
                worktree: true,
                addDirs: '/shared',
                initialPrompt: '/reconciling-the-map 420',
            },
        },
    ]);
    assert.deepEqual(h.sent, [{type: 'plan-started', requestId: 'r1', sessionId: 'new-1'}]);
});

test('a launch that fails answers plan-start-failed with its reason', async () => {
    /* Given */
    const h = harness();
    h.failLaunch('claude is not installed');

    /* When */
    await h.ask({
        type: 'plan-start',
        requestId: 'r1',
        projectPath: APP,
        plan: key(1),
        start: {kind: 'launcher', launcher: 'next'},
    });

    /* Then */
    assert.deepEqual(h.sent, [{type: 'plan-start-failed', requestId: 'r1', reason: 'claude is not installed'}]);
});
