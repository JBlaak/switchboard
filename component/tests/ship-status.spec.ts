/**
 * A project's Ship status: the header's button opens it under a breadcrumb;
 * the matrix draws a column per rung and a row per feature, with the Now
 * column red for a stopped one; → unfolds a feature into its pieces' tracks,
 * 2 lists every issue, ↵ opens the cursor's row on GitHub, and Esc goes back
 * to the overview.
 *
 * Main's answer is a fixture `ShipStatus` below. The rows, Hide shipped and
 * the cursor's walk are unit tested in test/ship-rows.test.ts, the route in
 * test/main-area-slice.test.ts.
 */
import {test, expect} from '../support/test';
import {PROJECT_PAGE_ANSWERS, runSessions, stubOverviews, stubPins, stubPlans} from '../support/project-page';
import {sidebar} from '../../e2e/support/app';
import {sessionItem} from '../../e2e/support/session-list';
import {P, S} from '../../e2e/fixtures/standard';
import {acmeOverview, plansStub} from '../../e2e/fixtures/plans';
import type {MarkState, Rung, ShipPiece, ShipStatus} from '../../src/domain/ship/model';
import type {Page} from '@playwright/test';

const LADDER: Rung[] = [
    {kind: 'idea', label: 'Idea'},
    {kind: 'planned', label: 'Planned'},
    {kind: 'building', label: 'Building'},
    {kind: 'pr', label: 'PR'},
    {kind: 'checks', label: 'Checks'},
    {kind: 'approved', label: 'Approved'},
    {kind: 'merged', label: 'Merged'},
    {kind: 'environment', label: 'Staging', environment: 'staging'},
    {kind: 'environment', label: 'Production', environment: 'production'},
];

function marks(at: number, stopped = false): MarkState[] {
    return LADDER.map((_, i) => (i < at ? 'done' : i === at ? (stopped ? 'stopped' : 'now') : 'todo'));
}

function piece(number: number, title: string, at: number, now: string, stopped = false): ShipPiece {
    return {
        key: 'acme/api#' + number,
        kind: 'issue',
        repository: 'acme/api',
        number,
        title,
        pullRequest: null,
        marks: marks(at, stopped),
        at,
        state: stopped ? 'stopped' : 'moving',
        stop: stopped ? 'checks-failed' : null,
        now,
        shippedAt: null,
    };
}

const STATUS: ShipStatus = {
    repository: 'acme/api',
    source: 'deployments',
    ladder: LADDER,
    features: [
        {
            key: 'acme/api#1300',
            kind: 'plan',
            repository: 'acme/api',
            number: 1300,
            title: 'Login rework',
            pieces: [
                piece(1301, 'Stop the login redirect loop', 4, 'Checks failed · 2 of 11', true),
                piece(1302, 'Remember me for 30 days', 7, 'On staging, not production'),
            ],
            at: 4,
            state: 'stopped',
            now: 'Checks failed on #1301',
            shippedAt: null,
        },
        {
            key: 'acme/api#1400',
            kind: 'issue',
            repository: 'acme/api',
            number: 1400,
            title: 'Document the rate limits',
            pieces: [piece(1400, 'Document the rate limits', 1, 'Planned')],
            at: 1,
            state: 'moving',
            now: 'Planned',
            shippedAt: null,
        },
    ],
};

test.use({answers: {...PROJECT_PAGE_ANSWERS, openRepository: true}});

test.beforeEach(({api, fixture}) => {
    stubOverviews(api, {[P.acmeApi]: acmeOverview()});
    stubPlans(api, plansStub());
    stubPins(api, fixture!);
    runSessions(api);
    api.handle('projectShipStatus', () => ({ok: true as const, status: STATUS, fetchedAt: Date.now(), stale: false}));
});

function shipPage(page: Page) {
    return page.getByRole('region', {name: /^Ship status of /});
}

function rowTitles(page: Page) {
    return shipPage(page).locator('.ship-row:not(.ship-head) .ship-title-text');
}

test('the header’s Ship status opens the matrix; → unfolds a feature, 2 lists issues, ↵ opens one, Esc goes back', async ({
    page,
    api,
}) => {
    /* Given */
    await expect(sidebar(page)).toBeVisible();
    await sessionItem(page, S.loginFix).getByTestId('project-link').click();
    const overview = page.getByRole('region', {name: 'Project ' + P.acmeApi});
    await expect(overview.getByText('acme/api ↗')).toBeVisible();

    /* When */
    await overview.getByRole('button', {name: 'Ship status'}).click();

    /* Then */
    await expect(shipPage(page).locator('.ship-head-rung')).toHaveText(LADDER.map((rung) => rung.label));
    await expect(rowTitles(page)).toHaveText(['Login rework', 'Document the rate limits']);
    await expect(shipPage(page).locator('.ship-now.is-stopped')).toHaveText('Checks failed on #1301');

    /* When */
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');

    /* Then */
    await expect(rowTitles(page)).toHaveText([
        'Login rework',
        'Stop the login redirect loop',
        'Remember me for 30 days',
        'Document the rate limits',
    ]);
    await expect(shipPage(page).getByRole('button', {name: 'Fold Login rework'})).toHaveAttribute(
        'aria-expanded',
        'true',
    );
    await expect(shipPage(page).locator('.ship-row.is-nested').first().locator('.ship-mark')).toHaveCount(
        LADDER.length,
    );

    /* When */
    await page.keyboard.press('2');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    /* Then */
    await expect(shipPage(page).getByRole('button', {name: 'Issues'})).toHaveAttribute('aria-pressed', 'true');
    await expect(rowTitles(page)).toHaveText([
        'Stop the login redirect loop',
        'Document the rate limits',
        'Remember me for 30 days',
    ]);
    await expect.poll(() => api.callsTo('openExternal')).toEqual([['https://github.com/acme/api/issues/1301']]);

    /* When */
    await page.keyboard.press('Escape');

    /* Then */
    await expect(shipPage(page)).toHaveCount(0);
    await expect(overview).toBeVisible();
});
