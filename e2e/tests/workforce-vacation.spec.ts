/**
 * A vacation in the app: sent from the board, still on after a restart, and
 * ended with Bring them back, after which the hire looks at its tasks at once.
 *
 * What the office and the island show is component tested
 * (component/tests/office-vacation.spec.ts); the rules are unit tested
 * (test/workforce-break.test.ts, test/workforce-break-service.test.ts).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {test, expect} from '../support/test';
import {waitForIndex} from '../support/app';
import {fakeBlaakTasks, TOKEN} from '../support/blaak-tasks';
import {launchApp} from '../support/launch';
import type {LaunchedApp} from '../support/launch';

test('a vacation outlasts a restart, and brought back the hire starts its work again at once', async ({home}) => {
    /* Given: Paz hired, with a task list to look at */
    const blaakTasks = await fakeBlaakTasks({status: 'Done', today: false});
    fs.writeFileSync(
        path.join(home.home, '.claude.json'),
        JSON.stringify({
            mcpServers: {blaaktasks: {type: 'http', url: blaakTasks.url, headers: {Authorization: `Bearer ${TOKEN}`}}},
        }),
    );
    const launch = async (): Promise<LaunchedApp> => {
        const launched = await launchApp(home);
        await waitForIndex(launched.page, launched.app, home);
        return launched;
    };
    let running = await launch();
    try {
        await running.page.evaluate(async (url) => {
            const global = await window.api.getSetting<Record<string, unknown>>('global');
            await window.api.setSetting('global', {...global, blaakTasksUrl: url});
            await window.api.workforceHire('runner', []);
        }, blaakTasks.url);
        await running.page.getByTestId('workforce-line').click();

        /* When */
        await running.page.getByRole('button', {name: 'Send them on vacation'}).click();
        await expect(running.page.getByRole('region', {name: 'On vacation'})).toBeVisible();
        await running.close();
        running = await launch();

        /* Then */
        const {page} = running;
        await expect(page.getByTestId('office-traveller-runner')).toBeVisible();
        await expect(page.getByTestId('office-patch-in')).toBeVisible();
        const refused = await page.evaluate(() => window.api.workforceLookNow('runner'));
        expect(refused).toEqual({error: 'The workforce is on vacation.'});

        /* When */
        const before = blaakTasks.calls.length;
        await page.getByRole('button', {name: 'Bring them back'}).click();

        /* Then */
        await expect(page.getByTestId('office-adventures')).toHaveCount(0);
        await expect(page.getByTestId('office-seat-runner')).toBeVisible();
        await expect.poll(() => blaakTasks.calls.slice(before).map((call) => call.tool)).toContain('list');
    } finally {
        await running.close();
        await blaakTasks.close();
    }
});
