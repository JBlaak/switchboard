/**
 * The project page (#173): a project's name opens it, with no sidebar row
 * lit, and Esc brings the session it covered back, focused and lit; ⌘-click
 * on the name opens GitHub instead; and a session in its Sessions section
 * opens that session in its place. With a stubbed overview (#174), a plan
 * expands to its issues with the keys, ↵ opens it inside the page and coming
 * back finds it expanded, and / filters the rows. The pull requests show with
 * their plan chip, which expands that plan, Show merged adds the merged one,
 * and ↵ opens one on GitHub; Clean removes the merged worktree after a
 * confirm; with `gh` signed out one message stands in for the GitHub sections
 * (#175). A project opened again shows the answer stored from its last visit
 * while main is asked. In a repo with a merge queue (#315), its section shows
 * over Pull requests, its rows join the cursor, Retry and + Queue reach main,
 * and Nudge asks first with the exact message.
 *
 * Main is answered as the e2e host stubs answered it (component/support/
 * project-page.ts). Its screenshots stay in e2e/tests/project-page.spec.ts.
 * The page's own state and the Sessions section's choice are unit tested in
 * test/project-page-slice.test.ts, its rows and keys in
 * test/project-page-plans.test.ts; the pull requests, worktrees and edge
 * states in test/project-page-prs-worktrees.test.ts; the route in
 * test/main-area-slice.test.ts.
 */
import {test, expect} from '../support/test';
import {fixtureProjectPath} from '../fixtures/captured';
import {
    openSession,
    PROJECT_PAGE_ANSWERS,
    runSessions,
    stubMergeQueue,
    stubOverviews,
    stubPins,
    stubPlans,
} from '../support/project-page';
import {rowButton, sessionRow, sidebar, terminalHeader} from '../../e2e/support/app';
import {answerDialogs, dialogsAsked} from '../../e2e/support/native-dialogs';
import {sessionItem} from '../../e2e/support/session-list';
import {LABEL, P, S} from '../../e2e/fixtures/standard';
import {acmeOverview, plansStub} from '../../e2e/fixtures/plans';
import {acmeQueueOverview, mergeQueueStub} from '../../e2e/fixtures/merge-queue';
import {nudgeMessage} from '../../src/domain/project/queue-errands';
import type {Page} from '@playwright/test';
import type {ProjectOverview} from '../../src/domain/project/overview';

function projectPage(page: Page) {
    return page.getByRole('region', {name: 'Project ' + P.acmeApi});
}

/** The lit rows: the highlight is the row's `active` class. */
function litRows(page: Page) {
    return sidebar(page).locator('[data-session-id].active');
}

function terminalInput(page: Page) {
    return page.getByRole('textbox', {name: 'Terminal input'});
}

/** A row's project label: the way into the project's page. */
function rowProjectLink(page: Page, sessionId: string) {
    return sessionItem(page, sessionId).getByTestId('project-link');
}

test.use({answers: {...PROJECT_PAGE_ANSWERS, openRepository: true}});

test.describe('without GitHub', () => {
    test.beforeEach(({api, fixture}) => {
        stubOverviews(api, {});
        stubPins(api, fixture!);
        runSessions(api);
    });

    test('clicking a session’s project label opens the project page with no row lit, and Esc brings the terminal back, focused and lit', async ({
        page,
        api,
    }) => {
        /* Given */
        await openSession(page, api, LABEL.loginFix, S.loginFix);
        await expect(sessionItem(page, S.loginFix)).toHaveClass(/\bactive\b/);

        /* When */
        await rowProjectLink(page, S.loginFix).click();

        /* Then */
        await expect(projectPage(page).getByRole('heading', {level: 1})).toHaveText(P.acmeApi);
        await expect(projectPage(page)).toBeFocused();
        await expect(litRows(page)).toHaveCount(0);
        await expect(terminalHeader(page)).toBeHidden();
        const sessions = projectPage(page).getByRole('region', {name: 'Sessions'});
        await expect(sessions.getByRole('button', {name: new RegExp(LABEL.loginFix)})).toBeVisible();
        await expect(sessions.getByRole('button', {name: new RegExp(LABEL.worktreeTry)})).toBeVisible();
        await expect(sessions.getByRole('button', {name: new RegExp(LABEL.chartsDarkMode)})).toHaveCount(0);

        /* When */
        await page.keyboard.press('Escape');

        /* Then */
        await expect(projectPage(page)).toHaveCount(0);
        await expect(page.getByTestId('project-page')).toBeHidden();
        await expect(terminalHeader(page)).toBeVisible();
        await expect(sessionItem(page, S.loginFix)).toHaveClass(/\bactive\b/);
        await expect(litRows(page)).toHaveCount(1);
        await expect(terminalInput(page)).toBeFocused();
    });

    test('⌘-click on a project’s name opens its repository on GitHub and leaves the session on screen', async ({
        page,
        api,
    }) => {
        /* Given */
        await openSession(page, api, LABEL.loginFix, S.loginFix);

        /* When */
        await rowProjectLink(page, S.loginFix).click({modifiers: ['Meta']});

        /* Then */
        await expect.poll(() => api.callsTo('openRepository')).toEqual([[fixtureProjectPath(P.acmeApi)]]);
        await expect(projectPage(page)).toHaveCount(0);
        await expect(sessionItem(page, S.loginFix)).toHaveClass(/\bactive\b/);
    });

    test('the project name in the terminal header opens the page, and a session in it opens in the page’s place', async ({
        page,
        api,
    }) => {
        /* Given */
        await openSession(page, api, LABEL.loginFix, S.loginFix);

        /* When */
        await terminalHeader(page).getByTestId('project-link').click();

        /* Then */
        await expect(projectPage(page)).toBeVisible();
        await expect(litRows(page)).toHaveCount(0);

        /* When */
        await projectPage(page)
            .getByRole('region', {name: 'Sessions'})
            .getByRole('button', {name: new RegExp(LABEL.worktreeTry)})
            .click();

        /* Then */
        await expect(projectPage(page)).toHaveCount(0);
        await expect(sessionItem(page, S.worktreeTry)).toHaveClass(/\bactive\b/);
        await expect(litRows(page)).toHaveCount(1);
    });
});

test.describe('plans and issues', () => {
    let overviews: ReturnType<typeof stubOverviews>;

    test.beforeEach(({api, fixture}) => {
        overviews = stubOverviews(api, {[P.acmeApi]: acmeOverview()});
        stubPlans(api, plansStub());
        stubPins(api, fixture!);
        runSessions(api);
    });

    function plansSection(page: Page) {
        return projectPage(page).getByRole('region', {name: 'Plans & issues'});
    }

    /** The issue rows under the plans and under "Not in a plan", by their titles, in order. */
    function issueTitles(page: Page) {
        return plansSection(page).locator('.pp-issue .pp-issue-title');
    }

    /** The cursor on the first plan: past the three pull requests, which come first. */
    async function cursorToFirstPlan(page: Page) {
        for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
    }

    test('a plan is one row that expands to its issues in level order, with the keys, and ↵ opens it inside the page', async ({
        page,
    }) => {
        /* Given */
        await rowProjectLink(page, S.loginFix).click();
        await expect(plansSection(page).getByText('Login rework', {exact: true})).toBeVisible();
        await expect(projectPage(page).getByText('acme/api ↗')).toBeVisible();
        await expect(issueTitles(page)).toHaveText([
            'Health check times out behind the proxy',
            'Document the rate limits',
            'Retry webhooks with backoff',
        ]);
        await expect(plansSection(page).getByText('Move to Postgres 16')).toHaveCount(0);

        /* When */
        await cursorToFirstPlan(page);
        await page.keyboard.press('ArrowRight');

        /* Then */
        await expect(plansSection(page).getByRole('button', {name: 'Collapse plan Login rework'})).toHaveAttribute(
            'aria-expanded',
            'true',
        );
        await expect(issueTitles(page)).toHaveText([
            'Stop the login redirect loop',
            'Remember me for 30 days',
            'Single sign-on with the identity provider',
            'Cookie store behind a port',
            'Magic links',
            'Health check times out behind the proxy',
            'Document the rate limits',
            'Retry webhooks with backoff',
        ]);
        await expect(
            plansSection(page).locator('.pp-issue').filter({hasText: 'Stop the login redirect loop'}),
        ).toContainText('#1320 open');
        await expect(plansSection(page).locator('.pp-issue').filter({hasText: 'Single sign-on'})).toContainText(
            'waits on #1302, #1303',
        );

        /* When */
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowLeft');

        /* Then */
        await expect(issueTitles(page)).toHaveCount(3);

        /* When */
        await plansSection(page).getByRole('button', {name: 'Show closed'}).click();

        /* Then */
        await expect(plansSection(page).getByText('Move to Postgres 16')).toBeVisible();

        /* When */
        await projectPage(page).focus();
        await page.keyboard.press('Enter');

        /* Then */
        await expect(
            page.getByRole('region', {name: /^Plan in /}).getByRole('heading', {name: 'Login rework'}),
        ).toBeVisible();

        /* When */
        await page.keyboard.press('Meta+BracketLeft');

        /* Then: the plan viewed last comes back expanded */
        await expect(plansSection(page).getByRole('button', {name: 'Collapse plan Login rework'})).toBeVisible();
    });

    test('a plan’s page marks it while a Claude session that owns one of its issues runs here, and not once it stops', async ({
        page,
        api,
    }) => {
        /* Given: Fix login flow owns #1302 of Login rework, and its terminal is live */
        const planPage = page.getByRole('region', {name: /^Plan in /});
        await openSession(page, api, LABEL.loginFix, S.loginFix);
        await rowProjectLink(page, S.loginFix).click();
        await expect(plansSection(page).getByText('Login rework', {exact: true})).toBeVisible();

        /* When */
        await cursorToFirstPlan(page);
        await page.keyboard.press('Enter');

        /* Then */
        await expect(planPage.getByRole('heading', {name: 'Login rework'})).toBeVisible();
        await expect(planPage.getByTestId('plan-live')).toHaveText('1 running');
        await expect(planPage.getByTestId('plan-live')).toHaveAttribute(
            'title',
            '1 Claude session running on this Mac',
        );

        /* When */
        await answerDialogs(page, true);
        const login = sessionRow(page, LABEL.loginFix);
        await login.hover();
        await rowButton(login, 'Stop session').click();

        /* Then */
        await expect(sessionItem(page, S.loginFix)).not.toHaveClass(/\bhas-running-pty\b/);
        await expect(planPage.getByRole('heading', {name: 'Login rework'})).toBeVisible();
        await expect(planPage.getByTestId('plan-live')).toHaveCount(0);
        expect(api.callsTo('stopSession')).toEqual([[S.loginFix]]);
    });

    test('the pin on a plan’s page puts it under Pinned plans, as a row with its progress that opens the page and unpins it', async ({
        page,
    }) => {
        /* Given */
        const planPage = page.getByRole('region', {name: /^Plan in /});
        const pinnedRow = sidebar(page).locator('.pinned-plan-item').filter({hasText: 'Login rework'});
        await rowProjectLink(page, S.loginFix).click();
        await expect(plansSection(page).getByText('Login rework', {exact: true})).toBeVisible();
        await cursorToFirstPlan(page);
        await page.keyboard.press('Enter');
        await expect(planPage.getByRole('heading', {name: 'Login rework'})).toBeVisible();

        /* When */
        await planPage.getByTestId('plan-page-pin').click();

        /* Then */
        await expect(planPage.getByTestId('plan-page-pin')).toHaveAttribute('aria-pressed', 'true');
        await expect(sidebar(page).getByText('Pinned plans', {exact: true})).toBeVisible();
        await expect(pinnedRow).toHaveClass(/\bactive\b/);
        await expect(pinnedRow.getByTestId('pinned-plan-progress')).toHaveText(/Level 2 of 3.*2\/5/);

        /* When */
        await page.keyboard.press('Meta+BracketLeft');
        await pinnedRow.getByText('Login rework', {exact: true}).click();

        /* Then */
        await expect(planPage.getByRole('heading', {name: 'Login rework'})).toBeVisible();

        /* When */
        await pinnedRow.getByTestId('issue-plan-pin').click();

        /* Then */
        await expect(pinnedRow).toHaveCount(0);
        await expect(sidebar(page).getByText('Pinned plans', {exact: true})).toHaveCount(0);
        await expect(planPage.getByTestId('plan-page-pin')).toHaveAttribute('aria-pressed', 'false');
    });

    test('a pinned plan’s progress looks as ever while fresh, and dims with why on hover while GitHub’s budget is held', async ({
        page,
        api,
    }) => {
        /* Given */
        const planPage = page.getByRole('region', {name: /^Plan in /});
        const progress = sidebar(page)
            .locator('.pinned-plan-item')
            .filter({hasText: 'Login rework'})
            .getByTestId('pinned-plan-progress');
        await rowProjectLink(page, S.loginFix).click();
        await cursorToFirstPlan(page);
        await page.keyboard.press('Enter');
        await planPage.getByTestId('plan-page-pin').click();
        await expect(progress).toHaveText(/Level 2 of 3/);
        await expect(progress).not.toHaveClass(/\bis-stale\b/);
        await expect(progress).not.toHaveAttribute('title');
        const until = Date.now() + 20 * 60_000;
        // In the page's timezone, which need not be this process's.
        const clock = await page.evaluate((ms) => {
            const at = new Date(ms);
            return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
        }, until);

        /* When */
        await api.emit('onGithubBudgetHeld', until);

        /* Then */
        await expect(progress).toHaveClass(/\bis-stale\b/);
        await expect(progress).toHaveAttribute('title', new RegExp(`Paused: GitHub budget low until ${clock}$`));

        /* When */
        await api.emit('onGithubBudgetHeld', null);

        /* Then */
        await expect(progress).not.toHaveClass(/\bis-stale\b/);
        await expect(progress).not.toHaveAttribute('title');
    });

    test('a pinned plan’s project name opens the project page, as a session row’s does', async ({page}) => {
        /* Given */
        const planPage = page.getByRole('region', {name: /^Plan in /});
        const pinnedRow = sidebar(page).locator('.pinned-plan-item').filter({hasText: 'Login rework'});
        await rowProjectLink(page, S.loginFix).click();
        await cursorToFirstPlan(page);
        await page.keyboard.press('Enter');
        await planPage.getByTestId('plan-page-pin').click();
        await page.keyboard.press('Escape');
        await expect(planPage).toHaveCount(0);

        /* When */
        await pinnedRow.getByTestId('project-link').click();

        /* Then */
        await expect(projectPage(page)).toBeVisible();
        await expect(planPage).toHaveCount(0);
    });

    test('the pin on a project’s page puts it under Pinned projects, above the pinned plans, as a row that opens the page and unpins it', async ({
        page,
    }) => {
        /* Given */
        const planPage = page.getByRole('region', {name: /^Plan in /});
        const pinnedProject = sidebar(page).getByTestId('pinned-project');
        await rowProjectLink(page, S.loginFix).click();
        await cursorToFirstPlan(page);
        await page.keyboard.press('Enter');
        await planPage.getByTestId('plan-page-pin').click();
        await page.keyboard.press('Meta+BracketLeft');
        await expect(projectPage(page)).toBeVisible();

        /* When */
        await projectPage(page).getByTestId('project-page-pin').click();

        /* Then */
        await expect(projectPage(page).getByTestId('project-page-pin')).toHaveAttribute('aria-pressed', 'true');
        await expect(pinnedProject).toHaveClass(/\bactive\b/);
        await expect(sidebar(page).locator('.session-section-label').first()).toHaveText('Pinned projects');
        await expect(sidebar(page).locator('.session-section-label').nth(1)).toHaveText('Pinned plans');

        /* When */
        await page.keyboard.press('Escape');
        await expect(projectPage(page)).toHaveCount(0);
        await pinnedProject.click();

        /* Then */
        await expect(projectPage(page)).toBeVisible();

        /* When */
        await pinnedProject.getByTestId('project-pin').click();

        /* Then */
        await expect(pinnedProject).toHaveCount(0);
        await expect(sidebar(page).getByText('Pinned projects', {exact: true})).toHaveCount(0);
        await expect(projectPage(page).getByTestId('project-page-pin')).toHaveAttribute('aria-pressed', 'false');
    });

    test('clicking the Pinned plans label folds its rows away behind a count, and clicking it again brings them back', async ({
        page,
    }) => {
        /* Given */
        const planPage = page.getByRole('region', {name: /^Plan in /});
        const label = sidebar(page).getByRole('button', {name: /^Pinned plans/});
        const pinnedRow = sidebar(page).locator('.pinned-plan-item').filter({hasText: 'Login rework'});
        await rowProjectLink(page, S.loginFix).click();
        await cursorToFirstPlan(page);
        await page.keyboard.press('Enter');
        await planPage.getByTestId('plan-page-pin').click();
        await expect(pinnedRow).toBeVisible();

        /* When */
        await label.click();

        /* Then */
        await expect(label).toHaveAttribute('aria-expanded', 'false');
        await expect(label.locator('.session-section-count')).toHaveText('1');
        await expect(pinnedRow).toBeHidden();

        /* When */
        await label.click();

        /* Then */
        await expect(label).toHaveAttribute('aria-expanded', 'true');
        await expect(label.locator('.session-section-count')).toHaveCount(0);
        await expect(pinnedRow).toBeVisible();
    });

    test('the header says how fresh GitHub’s part is, and that its reads are paused while the budget is held', async ({
        page,
        api,
    }) => {
        /* Given */
        await rowProjectLink(page, S.loginFix).click();
        const freshness = projectPage(page).getByTestId('freshness');
        await expect(freshness).toHaveText(/^Updated /);
        const until = Date.now() + 20 * 60_000;
        // In the page's timezone, which need not be this process's.
        const clock = await page.evaluate((ms) => {
            const at = new Date(ms);
            return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
        }, until);

        /* When */
        await api.emit('onGithubBudgetHeld', until);

        /* Then */
        await expect(freshness).toContainText(`Paused: GitHub budget low until ${clock}`);

        /* When */
        await api.emit('onGithubBudgetHeld', null);

        /* Then */
        await expect(freshness).not.toContainText('Paused');
    });

    test('the header says how old the plans are when they were read minutes before the rest', async ({page}) => {
        /* Given */
        const overview = acmeOverview();
        if (!overview.github?.ok) throw new Error('acmeOverview has no GitHub part');
        overviews.set({
            [P.acmeApi]: {...overview, github: {...overview.github, plansFetchedAt: Date.now() - 4 * 60_000}},
        });

        /* When */
        await rowProjectLink(page, S.loginFix).click();

        /* Then */
        // The ages follow the harness's session-list clock, so only the part itself is asserted here;
        // its words are freshnessLine's, tested in node.
        await expect(projectPage(page).getByTestId('freshness')).toHaveText(/^Updated .+ · plans .+$/);
    });

    test('/ filters the rows by text, and Esc clears the filter before it closes the page', async ({page}) => {
        /* Given */
        await rowProjectLink(page, S.loginFix).click();
        await expect(issueTitles(page)).toHaveCount(3);

        /* When */
        await page.keyboard.press('/');
        await page.keyboard.type('remember');

        /* Then */
        await expect(issueTitles(page)).toHaveText(['Remember me for 30 days']);

        /* When */
        await page.keyboard.press('Escape');

        /* Then */
        await expect(issueTitles(page)).toHaveCount(3);
        await expect(projectPage(page)).toBeFocused();
    });

    test('the pull requests show with their plan chip, which expands the plan; Show merged adds the merged one; ↵ opens one on GitHub', async ({
        page,
        api,
    }) => {
        /* Given */
        await rowProjectLink(page, S.loginFix).click();
        const prs = projectPage(page).getByRole('region', {name: 'Pull requests'});
        const rows = prs.locator('.pp-pr');
        await expect(prs.locator('.pp-subhead')).toHaveText(['Needs you 2', 'Waiting on CI 1']);
        await expect(rows.locator('.pp-pr-title')).toHaveText([
            'Try a token-bucket rate limiter',
            'Bump express to 5.1',
            'Stop the login redirect loop',
        ]);
        await expect(rows.nth(0)).toHaveClass(/\bis-draft\b/);
        await expect(rows.nth(0).locator('.pp-open-point')).toHaveText('draft');
        await expect(rows.nth(1)).toContainText('✕ 2 failing');
        await expect(rows.nth(1).locator('.pp-open-point')).toHaveText('CI failing');
        await expect(rows.nth(2)).toContainText('● running');
        await expect(rows.nth(2).locator('.pp-open-point')).toHaveText('CI running · waiting on review');
        const worktrees = projectPage(page).getByRole('region', {name: 'Worktrees'});
        await expect(worktrees.locator('.pp-worktree-branch')).toHaveText([
            'main',
            'fix/1320',
            'rate-limiter',
            'cookie-store',
        ]);

        /* When */
        await rows.nth(2).getByRole('button', {name: 'in #1300'}).click();

        /* Then */
        await expect(plansSection(page).getByRole('button', {name: 'Collapse plan Login rework'})).toHaveAttribute(
            'aria-expanded',
            'true',
        );

        /* When */
        await prs.getByRole('button', {name: 'Show merged'}).click();

        /* Then */
        await expect(prs.locator('.pp-subhead')).toHaveText(['Needs you 2', 'Waiting on CI 1', 'Merged earlier 1']);
        await expect(rows.locator('.pp-pr-title')).toHaveText([
            'Try a token-bucket rate limiter',
            'Bump express to 5.1',
            'Stop the login redirect loop',
            'Cookie store behind a port',
        ]);
        await expect(worktrees.locator('.pp-worktree').filter({hasText: 'cookie-store'})).toContainText(
            'merged in #1310 · safe to remove',
        );

        /* When */
        await projectPage(page).focus();
        await page.keyboard.press('/');
        await page.keyboard.type('express');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Enter');

        /* Then */
        await expect.poll(() => api.callsTo('openExternal')).toContainEqual(['https://github.com/acme/api/pull/1331']);
    });

    test('a PR merging in the project’s repository drops it from Pull requests at once, without waiting for the next poll', async ({
        page,
        api,
    }) => {
        /* Given */
        await rowProjectLink(page, S.loginFix).click();
        const prs = projectPage(page).getByRole('region', {name: 'Pull requests'});
        const titles = prs.locator('.pp-pr .pp-pr-title');
        await expect(titles).toHaveText([
            'Try a token-bucket rate limiter',
            'Bump express to 5.1',
            'Stop the login redirect loop',
        ]);
        const before = acmeOverview();
        const github = before.github as Extract<NonNullable<ProjectOverview['github']>, {ok: true}>;
        overviews.set({
            [P.acmeApi]: {
                ...before,
                github: {
                    ...github,
                    pullRequests: github.pullRequests.map((row) =>
                        row.pullRequest.number === 1331
                            ? {...row, pullRequest: {...row.pullRequest, state: 'merged' as const}}
                            : row,
                    ),
                },
            },
        });

        /* When */
        await api.emit('onPullRequestsMerged', ['acme/api']);

        /* Then */
        await expect(titles).toHaveText(['Try a token-bucket rate limiter', 'Stop the login redirect loop'], {
            timeout: 5_000,
        });
    });

    test('Clean by the Worktrees heading asks how many, then removes the merged worktree and lists it gone', async ({
        page,
    }) => {
        /* Given */
        await rowProjectLink(page, S.loginFix).click();
        const worktrees = projectPage(page).getByRole('region', {name: 'Worktrees'});
        await expect(worktrees.locator('.pp-worktree-branch')).toHaveCount(4);
        await answerDialogs(page, true);

        /* When */
        await worktrees.getByRole('button', {name: 'Clean 1'}).click();

        /* Then */
        await expect.poll(() => dialogsAsked(page)).toEqual([expect.stringMatching(/^Remove 1 merged worktree /)]);
        await expect(worktrees.locator('.pp-worktree-branch')).toHaveText(['main', 'fix/1320', 'rate-limiter']);
        await expect(worktrees.getByRole('button', {name: /^Clean/})).toHaveCount(0);
    });

    test('a project opened again shows its last answer, stored, until main answers: unreachable, it stays, marked stale', async ({
        page,
    }) => {
        /* Given */
        await rowProjectLink(page, S.loginFix).click();
        await expect(plansSection(page).getByText('Login rework', {exact: true})).toBeVisible();
        await page.keyboard.press('Escape');
        await rowProjectLink(page, S.chartsDarkMode).click();
        await expect(page.getByRole('region', {name: /^Project /})).not.toHaveAccessibleName('Project ' + P.acmeApi);
        await page.keyboard.press('Escape');
        overviews.set({[P.acmeApi]: {...acmeOverview(), github: {ok: false, reason: 'unreachable'}}});

        /* When */
        await rowProjectLink(page, S.loginFix).click();

        /* Then */
        await expect(projectPage(page).getByText('Couldn’t reach GitHub. Showing what it said')).toBeVisible();
        await expect(plansSection(page).getByText('Login rework', {exact: true})).toBeVisible();
        await expect(projectPage(page).getByRole('region', {name: 'Pull requests'}).locator('.pp-pr')).toHaveCount(3);
    });
});

test.describe('merge queue', () => {
    test.beforeEach(({api, fixture}) => {
        stubOverviews(api, {[P.acmeApi]: acmeQueueOverview()});
        stubPlans(api, plansStub());
        stubMergeQueue(api, mergeQueueStub());
        stubPins(api, fixture!);
        runSessions(api);
    });

    function queueSection(page: Page) {
        return projectPage(page).getByRole('region', {name: 'Merge queue'});
    }

    test('the queue shows over Pull requests, its rows join the cursor, Retry and + Queue reach main, Nudge asks first with the exact message, and so does Bump on a CI job', async ({
        page,
        api,
    }) => {
        /* Given */
        await rowProjectLink(page, S.loginFix).click();
        const queue = queueSection(page);
        const prs = projectPage(page).getByRole('region', {name: 'Pull requests'});

        /* Then */
        await expect(projectPage(page).locator('.pp-section h2').nth(0)).toHaveText('Merge queue');
        await expect(projectPage(page).locator('.pp-section h2').nth(1)).toHaveText('Pull requests');
        await expect(queue.locator('.pp-section-head')).toContainText('3 queued · 1 held · 1 failed');
        await expect(queue.locator('.pp-section-head')).toContainText('Clears in about 110 min');
        const head = queue.locator('.pp-mq-head');
        await expect(head).toContainText('Stop the login redirect loop');
        await expect(head).toContainText('approved by ana');
        await expect(head).toContainText('merges in ~10 min');
        await expect(head).toContainText('Checks 3 of 5');
        await expect(head).toContainText('Integration tests');
        await expect(head.getByRole('button', {name: 'session “' + LABEL.loginFix + '”'})).toBeVisible();
        const behind = queue.locator('.pp-mq-rail .pp-mq-entry');
        await expect(behind).toHaveCount(3);
        await expect(behind.nth(0)).toContainText('Bump express to 5.1');
        await expect(behind.nth(0)).toContainText('next');
        await expect(behind.nth(0)).toContainText('~35 min');
        await expect(behind.nth(1).locator('.pp-mq-member-at')).toHaveText(['↑3', '↑2', '↑1']);
        await expect(behind.nth(1)).toContainText('stack · 3 PRs · merges as one');
        await expect(behind.nth(2)).toHaveClass(/\bis-held\b/);
        await expect(behind.nth(2)).toContainText('passed over until @sam reviews');
        const failed = queue.locator('.pp-mq-entry.is-failed');
        await expect(failed).toContainText('CI failed');
        await expect(failed).toContainText('Unit tests');
        await expect(failed.getByRole('button', {name: 'Fix in session'})).toBeVisible();
        await expect(queue.locator('.pp-mq-entry.is-unknown')).toContainText('Paused by an admin until Friday');
        await expect(queue.locator('.pp-mq-outside')).toHaveCount(0);
        await expect(prs.locator('.pp-pr').filter({hasText: 'Stop the login redirect loop'})).toContainText(
            'merging · 1st',
        );
        await expect(prs.locator('.pp-pr').filter({hasText: 'Bump express to 5.1'})).toContainText('queued · 2nd');
        await expect(prs.locator('.pp-pr').filter({hasText: 'Log the webhook retries'})).toContainText('queue failed');
        await expect
            .poll(() => api.callsTo('queueSettleNudges'))
            .toContainEqual(['acme/api', [{number: 1350, reviewer: 'sam'}]]);

        /* When */
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');

        /* Then */
        await expect(behind.nth(0)).toHaveClass(/\bis-cursor\b/);
        await expect.poll(() => api.callsTo('openExternal')).toContainEqual(['https://github.com/acme/api/pull/1331']);

        /* When: Retry on the failed entry */
        await failed.getByRole('button', {name: 'Retry'}).click();

        /* Then */
        await expect.poll(() => api.callsTo('queueRetry')).toEqual([['acme/api', 1360]]);

        /* When */
        await prs
            .locator('.pp-pr')
            .filter({hasText: 'Add a health endpoint'})
            .getByRole('button', {name: '+ Queue'})
            .click();

        /* Then */
        await expect.poll(() => api.callsTo('queueOptIn')).toEqual([['acme/api', 1370]]);

        /* When */
        await answerDialogs(page, false);
        await behind.nth(2).getByRole('button', {name: 'Nudge sam'}).click();

        /* Then */
        const message = nudgeMessage(
            {number: 1350, title: 'Bump TypeScript to 5.9', url: 'https://github.com/acme/api/pull/1350'},
            'sam',
        );
        await expect.poll(() => dialogsAsked(page)).toEqual([expect.stringContaining(message)]);
        expect(api.callsTo('queueNudge')).toEqual([]);

        /* When */
        const jobs = queue.locator('.pp-mq-job');
        await expect(queue.locator('.pp-mq-pool-head')).toContainText('2 of 2 runners busy');
        await expect(jobs.filter({hasText: '#1340'})).toContainText('starts ~3 min');
        await answerDialogs(page, false);
        await jobs.filter({hasText: '#1370'}).getByRole('button', {name: 'Bump'}).click();

        /* Then */
        await expect
            .poll(() => dialogsAsked(page))
            .toEqual([expect.stringContaining('Bump Unit tests on #1370 Add a health endpoint?')]);
        expect(api.callsTo('ciJobBump')).toEqual([]);

        /* When */
        await answerDialogs(page, true);
        await jobs.filter({hasText: '#1370'}).getByRole('button', {name: 'Bump'}).click();

        /* Then */
        await expect
            .poll(() => api.callsTo('ciJobBump'))
            .toEqual([[expect.objectContaining({repository: 'acme/api', jobId: 5, runIds: [30, 40]})]]);
        await expect(jobs.filter({hasText: '#1370'})).toContainText('Bumped: 2 runs re-queued behind it');
    });
});

test.describe('GitHub CLI signed out', () => {
    test.beforeEach(({api, fixture}) => {
        stubOverviews(api, {[P.acmeApi]: {...acmeOverview(), github: {ok: false, reason: 'signed-out'}}});
        stubPins(api, fixture!);
    });

    test('one message stands in for plans and pull requests, with Try again and Copy command', async ({page, api}) => {
        /* When */
        await rowProjectLink(page, S.loginFix).click();

        /* Then */
        const message = projectPage(page).getByRole('status', {name: 'GitHub'});
        await expect(message).toContainText('Plans, issues and pull requests come from the GitHub CLI');
        await expect(message).toContainText('Run gh auth login in a terminal, then try again.');
        await expect(projectPage(page).getByRole('region', {name: 'Plans & issues'})).toHaveCount(0);
        await expect(projectPage(page).getByRole('region', {name: 'Pull requests'})).toHaveCount(0);
        await expect(projectPage(page).getByRole('region', {name: 'Sessions'})).toBeVisible();
        await expect(message.getByRole('button', {name: 'Try again'})).toBeVisible();

        /* When */
        await message.getByRole('button', {name: 'Copy command'}).click();

        /* Then */
        await expect.poll(() => api.callsTo('writeClipboard')).toEqual([['gh auth login']]);
    });
});
