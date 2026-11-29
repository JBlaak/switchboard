import {test} from 'node:test';
import assert from 'node:assert/strict';

import {PLANS_UNREADABLE, phoneExistingBranch, phonePlan, phonePlanSections} from '../src/domain/phone/plans';
import type {PlanSummary} from '../src/domain/plan/model';
import type {IssuePlanPin} from '../src/domain/project/project-list';
import {diamond, issue, key, merged, needs, plan, pr, REPO} from './support/plans';

/**
 * The phone's Plans tab as the Mac lays it out: the sections of the list, and
 * a plan turned into levels, states, blockers and what Start level takes.
 */

const APP = '/code/app';
const NO_SESSIONS = () => null;

function summary(number: number, fields: Partial<PlanSummary> = {}): PlanSummary {
    return {
        repository: REPO,
        number,
        title: 'Plan ' + number,
        state: 'open',
        updatedAt: '2026-11-01T00:00:00Z',
        open: 3,
        total: 5,
        current: 2,
        levels: 3,
        ...fields,
    };
}

function pin(number: number, fields: Partial<IssuePlanPin> = {}): IssuePlanPin {
    return {repository: REPO, number, title: 'Pinned ' + number, pinnedAt: 1, projectPath: APP, ...fields};
}

// ── The list ──

test('pinned plans come first, with their progress, and are left out of their project', () => {
    /* Given */
    const open = [summary(1), summary(2, {wayfinder: true})];

    /* When */
    const sections = phonePlanSections(
        [pin(1, {repository: 'ACME/App'})],
        (p) => open.find((s) => s.number === p.number),
        [{projectPath: APP, plans: open}],
    );

    /* Then */
    assert.deepEqual(sections, [
        {
            kind: 'pinned',
            title: 'Pinned',
            projectPath: null,
            plans: [
                {
                    repository: REPO,
                    number: 1,
                    title: 'Plan 1',
                    wayfinder: false,
                    projectPath: APP,
                    current: 2,
                    levels: 3,
                    done: 2,
                    total: 5,
                },
            ],
        },
        {
            kind: 'project',
            title: 'app',
            projectPath: APP,
            plans: [
                {
                    repository: REPO,
                    number: 2,
                    title: 'Plan 2',
                    wayfinder: true,
                    projectPath: APP,
                    current: 2,
                    levels: 3,
                    done: 2,
                    total: 5,
                },
            ],
        },
    ]);
});

test('a pinned plan GitHub did not list keeps its pinned title and shows no progress', () => {
    /* When */
    const sections = phonePlanSections([pin(9)], () => undefined, []);

    /* Then */
    assert.deepEqual(sections[0]!.plans, [
        {
            repository: REPO,
            number: 9,
            title: 'Pinned 9',
            wayfinder: false,
            projectPath: APP,
            current: null,
            levels: 0,
            done: 0,
            total: 0,
        },
    ]);
});

test('with nothing pinned there is no Pinned section', () => {
    /* When */
    const sections = phonePlanSections([], () => undefined, [{projectPath: APP, plans: []}]);

    /* Then */
    assert.deepEqual(
        sections.map((s) => s.kind),
        ['project'],
    );
});

test('a project whose plans could not be read says so in its section', () => {
    /* When */
    const sections = phonePlanSections([], () => undefined, [{projectPath: '/code/site', plans: null}]);

    /* Then */
    assert.deepEqual(sections, [
        {kind: 'project', title: 'site', projectPath: '/code/site', plans: [], error: PLANS_UNREADABLE},
    ]);
});

// ── One plan ──

test('a plan is laid out in levels in the drawing order, with each issue once', () => {
    /* When */
    const laidOut = phonePlan(diamond(), APP, NO_SESSIONS);

    /* Then */
    assert.deepEqual(
        laidOut.levels.map((level) => [level.level, level.issues.map((i) => i.number)]),
        [
            [1, [10, 14]],
            [2, [11, 12]],
            [3, [13]],
        ],
    );
    assert.deepEqual(
        laidOut.issues.map((i) => [i.number, i.state]),
        [
            [10, 'merged'],
            [14, 'ready'],
            [11, 'review'],
            [12, 'ready'],
            [13, 'locked'],
        ],
    );
    assert.equal(laidOut.current, 1);
    assert.equal(laidOut.projectPath, APP);
    assert.equal(laidOut.wayfinder, false);
});

test('an issue carries its blockers, ghosts outside the plan marked, and what it unlocks', () => {
    /* Given */
    const outside = issue(50, {repository: 'acme/lib', title: 'Library fix'});
    const subject = plan(
        [merged(10), needs(11, [10], {blockedBy: [key(10), key(50, 'acme/lib'), key(99)]}), needs(12, [11])],
        {
            outside: [outside],
        },
    );

    /* When */
    const laidOut = phonePlan(subject, APP, NO_SESSIONS);

    /* Then */
    const eleven = laidOut.issues.find((i) => i.number === 11)!;
    assert.deepEqual(eleven.blockedBy, [
        {repository: REPO, number: 10, title: 'Issue 10', state: 'closed', outside: false},
        {repository: 'acme/lib', number: 50, title: 'Library fix', state: 'open', outside: true},
    ]);
    assert.deepEqual(eleven.unlocks, [key(12)]);
    assert.equal(eleven.state, 'locked');
});

test('an issue carries its summary, acceptance and PRs without their branches', () => {
    /* Given */
    const subject = plan([
        issue(10, {
            summary: 'Make it fast',
            acceptance: [{text: 'Loads in 1 s', done: true}],
            pullRequests: [pr(110, 'open', true)],
        }),
    ]);

    /* When */
    const [only] = phonePlan(subject, APP, NO_SESSIONS).issues;

    /* Then */
    assert.equal(only!.summary, 'Make it fast');
    assert.deepEqual(only!.acceptance, [{text: 'Loads in 1 s', done: true}]);
    assert.deepEqual(only!.pullRequests, [{number: 110, state: 'open', draft: true, additions: 10, deletions: 2}]);
    assert.equal(only!.state, 'draft');
    assert.equal('ticketType' in only!, false);
});

test('Start level takes the Ready issues of the current level', () => {
    /* Given */
    const subject = plan([
        merged(10),
        needs(11, [10]),
        needs(12, [10], {pullRequests: [pr(112, 'open')]}),
        needs(13, [10]),
        needs(14, [11]),
    ]);

    /* When */
    const laidOut = phonePlan(subject, APP, NO_SESSIONS);

    /* Then */
    assert.equal(laidOut.current, 2);
    assert.deepEqual(laidOut.levelStart, [key(11), key(13)]);
});

test('a wayfinder map has no Start level, and its tickets carry their type', () => {
    /* Given */
    const map = plan([issue(10, {ticketType: 'grilling'}), issue(11)], {wayfinder: true});

    /* When */
    const laidOut = phonePlan(map, APP, NO_SESSIONS);

    /* Then */
    assert.equal(laidOut.wayfinder, true);
    assert.deepEqual(laidOut.levelStart, []);
    assert.deepEqual(
        laidOut.issues.map((i) => i.ticketType),
        ['grilling', null],
    );
});

test('a cleared plan has no current level and nothing to start', () => {
    /* When */
    const laidOut = phonePlan(plan([merged(10), merged(11, [10])]), APP, NO_SESSIONS);

    /* Then */
    assert.equal(laidOut.current, null);
    assert.deepEqual(laidOut.levelStart, []);
});

test('the warnings are said in the Mac’s words', () => {
    /* Given */
    const subject = plan([issue(10, {state: 'closed', closedAs: 'completed'}), issue(11)]);

    /* When */
    const laidOut = phonePlan(subject, APP, NO_SESSIONS);

    /* Then */
    assert.deepEqual(laidOut.warnings, [
        'No dependency links. None of these 2 issues has a native “Blocked by” link, so they all sit on Level 1.',
        '#10 closed without a PR. No PR says “Closes #10”.',
    ]);
});

test('each issue names the running session that owns it, and the parent is kept as a breadcrumb', () => {
    /* Given */
    const subject = plan([issue(10), issue(11)], {parent: {repository: REPO, number: 1000, title: 'Roadmap'}});

    /* When */
    const laidOut = phonePlan(subject, APP, (i) => (i.number === 11 ? 'session-11' : null));

    /* Then */
    assert.deepEqual(
        laidOut.issues.map((i) => [i.number, i.sessionId]),
        [
            [10, null],
            [11, 'session-11'],
        ],
    );
    assert.deepEqual(laidOut.parent, {repository: REPO, number: 1000, title: 'Roadmap'});
});

test('an existing branch is told to the phone without its worktree path', () => {
    /* When */
    const existing = phoneExistingBranch(
        {
            branch: '12-fix',
            worktreePath: '/code/app/.claude/worktrees/12-fix',
            main: false,
            changedFiles: 2,
            ahead: 3,
            sessionId: 'old',
        },
        null,
    );

    /* Then */
    assert.deepEqual(existing, {branch: '12-fix', changedFiles: 2, ahead: 3, main: false, sessionId: null});
});
