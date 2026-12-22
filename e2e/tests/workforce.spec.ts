/**
 * Hiring in the app (#579): the first new hire from Settings › Workforce
 * turns the empty screen's Patch family into the office and writes the
 * hiring answers into the worker's memory; letting the last new job go
 * brings the family back.
 *
 * The page's rows, the questions and Let go against a fake main are
 * component tested (component/tests/workforce-settings.spec.ts); the seeds
 * and refusals are unit tested (test/workforce-hiring.test.ts).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {test, expect} from '../support/test';
import type {Page} from '@playwright/test';

async function openWorkforce(page: Page): Promise<void> {
    await page.getByRole('button', {name: 'Global settings', exact: true}).click();
    await page.getByRole('menuitem', {name: 'All settings…'}).click();
    await page.getByRole('tab', {name: /^Workforce/}).click();
    await expect(page.getByRole('region', {name: 'New jobs'})).toBeVisible();
}

const row = (page: Page, name: string) => page.getByRole('listitem', {name: new RegExp(`^${name} · `)});

test('the first new hire brings the office and seeds memory; letting it go brings the family back', async ({
    page,
    home,
}) => {
    /* Given */
    await expect(page.getByTestId('patch-family')).toBeVisible();
    await openWorkforce(page);

    /* When */
    await row(page, 'Paz').getByRole('button', {name: 'Hire Paz'}).click();
    const step = page.getByRole('group', {name: 'Hiring Paz'});
    await step.getByRole('textbox', {name: 'Which tasks should I never pick up?'}).fill('Anything about billing');
    await step.getByRole('button', {name: 'Hire Paz'}).click();

    /* Then */
    await expect(row(page, 'Paz').getByRole('button', {name: 'Open desk'})).toBeVisible();
    const general = fs.readFileSync(path.join(home.dataDir, 'workers', 'runner', 'general.md'), 'utf8');
    expect(general).toContain('Anything about billing');

    /* When */
    await page.getByRole('button', {name: 'Cancel', exact: true}).click();

    /* Then */
    await expect(page.getByTestId('office')).toBeVisible();
    await expect(page.getByTestId('patch-family')).toHaveCount(0);

    /* When */
    await openWorkforce(page);
    await row(page, 'Paz').getByRole('button', {name: 'Let go', exact: true}).click();
    await page.getByRole('group', {name: 'Let Paz go'}).getByRole('button', {name: 'Let go', exact: true}).click();
    await expect(row(page, 'Paz').getByRole('button', {name: 'Hire Paz'})).toBeVisible();
    await page.getByRole('button', {name: 'Cancel', exact: true}).click();

    /* Then */
    await expect(page.getByTestId('patch-family')).toBeVisible();
    await expect(page.getByTestId('office')).toHaveCount(0);
});
