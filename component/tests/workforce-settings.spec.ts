/**
 * Settings › Workforce (#579): the new jobs with Hire, the hiring questions
 * sent to main with the hire, the office arriving with the first new hire,
 * Open desk and Let go for a hired job, the managers listed by their switch
 * with no Hire button, and the workforce cap.
 *
 * The hiring answers as memory seeds, the refusals and the office line are
 * unit tested (test/workforce-hiring.test.ts); this proves the page against
 * what main answers and pushes.
 */
import {test, expect} from '../support/test';
import {EMPTY_WORKFORCE_VIEW} from '../../src/domain/workforce/view';
import type {WorkerView, WorkforceView} from '../../src/domain/workforce/view';
import type {Page} from '@playwright/test';

const PAX: WorkerView = {
    job: 'merge',
    name: 'Pax',
    title: 'Merge manager',
    manager: true,
    status: 'Nothing for you',
    share: {kind: 'no-limit'},
    used: null,
    outOfShare: null,
    outOfShareUntil: null,
};
const PATRICIA: WorkerView = {
    job: 'reviewer',
    name: 'Patricia',
    title: 'Reviewer',
    manager: false,
    status: 'Nothing for you',
    share: {kind: 'percent', percent: 5},
    used: null,
    outOfShare: null,
    outOfShareUntil: null,
};

/** Day one: only the Merge manager, as it always is. */
const MANAGERS_ONLY: WorkforceView = {...EMPTY_WORKFORCE_VIEW, workers: [PAX]};
const WITH_PATRICIA: WorkforceView = {...EMPTY_WORKFORCE_VIEW, workers: [PAX, PATRICIA], officeShown: true};

async function openWorkforce(page: Page): Promise<void> {
    await page.getByRole('button', {name: 'Global settings', exact: true}).click();
    await page.getByRole('menuitem', {name: 'All settings…'}).click();
    await page.getByRole('tab', {name: /^Workforce/}).click();
    await expect(page.getByRole('region', {name: 'New jobs'})).toBeVisible();
}

const row = (page: Page, name: string) => page.getByRole('listitem', {name: new RegExp(`^${name} · `)});

test.describe('with no new job hired', () => {
    test.use({answers: {workforceView: MANAGERS_ONLY}});

    test('lists the four new jobs with what they do, read, never do and their share, each with Hire', async ({
        page,
    }) => {
        /* When */
        await openWorkforce(page);

        /* Then */
        const jobs = page.getByRole('region', {name: 'New jobs'});
        for (const name of ['Patricia', 'Pattie', 'Patsy', 'Paz']) {
            await expect(jobs.getByRole('button', {name: `Hire ${name}`, exact: true})).toBeVisible();
        }
        await expect(row(page, 'Pattie')).toContainText('Slack and Gmail, through your claude.ai connectors');
        await expect(row(page, 'Patricia').getByRole('list', {name: 'What Patricia never does'})).toContainText(
            'Never approves a pull request',
        );
        await expect(row(page, 'Patricia')).toContainText('≈ 5% of the week by default');
        await expect(row(page, 'Paz')).toContainText('No Tasks URL yet');
    });

    test('hiring asks the three questions, sends the answers with the hire, and the office comes with it', async ({
        page,
        api,
    }) => {
        /* Given */
        api.handle('workforceHire', () => ({ok: true as const}));
        await openWorkforce(page);

        /* When */
        await row(page, 'Patricia').getByRole('button', {name: 'Hire Patricia'}).click();

        /* Then */
        const step = page.getByRole('group', {name: 'Hiring Patricia'});
        await expect(step).toContainText('Three questions start Patricia');
        await expect(step).toContainText('the office takes the empty screen');
        await expect(step.getByRole('textbox')).toHaveCount(3);

        /* When */
        await step.getByRole('textbox', {name: 'What should I never comment on?'}).fill('Generated files');
        await step.getByRole('textbox', {name: 'How blunt should my comments be?'}).fill('Kind but direct');
        await step.getByRole('button', {name: 'Hire Patricia'}).click();

        /* Then */
        await expect
            .poll(() => api.callsTo('workforceHire'))
            .toEqual([['reviewer', ['Generated files', null, 'Kind but direct']]]);

        /* When */
        await api.emit('onWorkforceChanged', WITH_PATRICIA);

        /* Then */
        await expect(step).toBeHidden();
        await expect(row(page, 'Patricia')).toContainText('Hired');
        await expect(row(page, 'Patricia').getByRole('button', {name: 'Open desk'})).toBeVisible();

        /* When */
        await page.getByRole('button', {name: 'Cancel', exact: true}).click();

        /* Then */
        await expect(page.getByTestId('office')).toBeVisible();
    });

    test('Not now puts the questions away without hiring', async ({page, api}) => {
        /* Given */
        await openWorkforce(page);
        await row(page, 'Patsy').getByRole('button', {name: 'Hire Patsy'}).click();

        /* When */
        await page.getByRole('group', {name: 'Hiring Patsy'}).getByRole('button', {name: 'Not now'}).click();

        /* Then */
        await expect(page.getByRole('group', {name: 'Hiring Patsy'})).toHaveCount(0);
        expect(api.callsTo('workforceHire')).toEqual([]);
    });

    test("main's refusal shows in the hiring step", async ({page, api}) => {
        /* Given */
        api.handle('workforceHire', () => ({error: 'Patsy is already hired.'}));
        await openWorkforce(page);
        await row(page, 'Patsy').getByRole('button', {name: 'Hire Patsy'}).click();

        /* When */
        await page.getByRole('group', {name: 'Hiring Patsy'}).getByRole('button', {name: 'Hire Patsy'}).click();

        /* Then */
        await expect(page.getByRole('group', {name: 'Hiring Patsy'})).toContainText('Patsy is already hired.');
    });

    test('the managers are listed by their switch, with a link and never a Hire button', async ({page}) => {
        /* When */
        await openWorkforce(page);

        /* Then */
        const managers = page.getByRole('region', {name: 'Managers'});
        await expect(managers.getByRole('button', {name: /^Hire/})).toHaveCount(0);
        await expect(row(page, 'Pax')).toContainText('Hired: always on');
        await expect(row(page, 'Patrick')).toContainText('Off until a Bugsnag project is linked');
        await expect(row(page, 'Pax').getByRole('button', {name: 'Open desk'})).toBeVisible();
        await expect(row(page, 'Patrick').getByRole('button', {name: 'Open desk'})).toHaveCount(0);

        /* When */
        await row(page, 'Patrick').getByRole('button', {name: 'Bugsnag settings'}).click();

        /* Then */
        await expect(page.getByRole('tab', {name: /^Integrations/})).toHaveAttribute('aria-selected', 'true');

        /* When */
        await page.getByRole('tab', {name: /^Workforce/}).click();
        await row(page, 'Pax').getByRole('button', {name: 'Open the Merge manager'}).click();

        /* Then */
        await expect(page.getByTestId('merge-manager-page')).toBeVisible();
    });

    test('moving the cap tells main', async ({page, api}) => {
        /* Given */
        api.handle('workforceSetCap', () => ({ok: true as const}));
        await openWorkforce(page);
        const cap = page.getByRole('slider', {name: 'Stop all workers when the week passes'});
        await expect(cap).toHaveValue('25');

        /* When */
        await cap.focus();
        await page.keyboard.press('ArrowRight');

        /* Then */
        await expect.poll(() => api.callsTo('workforceSetCap')).toEqual([[30]]);
    });
});

test.describe('with a new job hired', () => {
    test.use({answers: {workforceView: WITH_PATRICIA}});

    test('the hired job offers Open desk and Let go, which asks first and tells main', async ({page, api}) => {
        /* Given */
        api.handle('workforceLetGo', () => ({ok: true as const}));
        await openWorkforce(page);
        await expect(row(page, 'Patricia').getByRole('button', {name: 'Hire Patricia'})).toHaveCount(0);

        /* When */
        await row(page, 'Patricia').getByRole('button', {name: 'Let go', exact: true}).click();

        /* Then */
        const ask = page.getByRole('group', {name: 'Let Patricia go'});
        await expect(ask).toContainText('The memory stays');
        expect(api.callsTo('workforceLetGo')).toEqual([]);

        /* When */
        await ask.getByRole('button', {name: 'Let go', exact: true}).click();

        /* Then */
        await expect.poll(() => api.callsTo('workforceLetGo')).toEqual([['reviewer']]);
    });

    test('Open desk leaves the settings for the desk', async ({page}) => {
        /* Given */
        await openWorkforce(page);

        /* When */
        await row(page, 'Patricia').getByRole('button', {name: 'Open desk'}).click();

        /* Then */
        await expect(page.getByRole('region', {name: "Patricia's desk"})).toBeVisible();
        await expect(page.getByText('Global Settings', {exact: true})).toBeHidden();
    });

    test('the office line is not offered for a second hire', async ({page}) => {
        /* Given */
        await openWorkforce(page);

        /* When */
        await row(page, 'Paz').getByRole('button', {name: 'Hire Paz'}).click();

        /* Then */
        const step = page.getByRole('group', {name: 'Hiring Paz'});
        await expect(step).toContainText('Three questions start Paz');
        await expect(step).not.toContainText('the office takes');
    });
});
