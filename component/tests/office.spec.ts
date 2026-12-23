/**
 * The office on the empty screen (#572): shown in place of the Patch family
 * only once the office is shown, with a desk per hired worker, and the break
 * view.
 *
 * Until the workforce core (#568) says the office is shown, only the
 * development preview (`localStorage['sb.office-preview']`) shows it, with a
 * demo workforce; these use that switch. Where everything stands, how a
 * Patch walks and who sits where are unit tested (test/office-walk.test.ts,
 * test/office-model.test.ts).
 */
import {test, expect} from '../support/test';
import {EMPTY_WORKFORCE_VIEW} from '../../src/domain/workforce/view';
import type {WorkerView} from '../../src/domain/workforce/view';
import type {Page} from '@playwright/test';

/** Turn the office preview on (or to its break view) and load the window again. */
async function preview(page: Page, value: '1' | 'break'): Promise<void> {
    await page.evaluate((v) => localStorage.setItem('sb.office-preview', v), value);
    await page.reload();
    await expect(page.locator('#sidebar')).toBeVisible();
}

const office = (page: Page) => page.getByTestId('office');

test('without a new hire the empty screen keeps the Patch family', async ({page}) => {
    /* Then */
    await expect(page.getByTestId('patch-family')).toBeVisible();
    await expect(page.getByTestId('patch-managers')).toBeAttached();
    await expect(office(page)).toHaveCount(0);
});

test('with the office shown, it takes the family’s place with a desk for each hired worker', async ({page}) => {
    /* When */
    await preview(page, '1');

    /* Then */
    await expect(office(page)).toBeVisible();
    await expect(page.getByTestId('patch-family')).toHaveCount(0);
    await expect(office(page)).toHaveAttribute('data-break', 'off');
    for (const name of ['Pax', 'Patrick', 'Patience', 'Pa', 'Patricia', 'Pattie', 'Paz']) {
        await expect(office(page).getByRole('button', {name: new RegExp(`^${name}: `)})).toBeVisible();
    }
    // Patsy is not hired in the preview: her desk stays empty, with no tag.
    await expect(office(page).getByText('Desk free')).toHaveCount(0);
    await expect(office(page).getByText('Patsy · not hired')).toHaveCount(0);
    await expect(office(page).getByRole('button', {name: /^The board: 2 notes for you$/})).toBeVisible();
    await expect(office(page).getByTestId('office-break-sign')).toHaveCount(0);
});

test.describe('with the workforce core saying the office is shown', () => {
    const worker = (job: 'merge' | 'reviewer', name: string, title: string): WorkerView => ({
        job,
        name,
        title,
        manager: job === 'merge',
        status: 'Nothing for you',
        share: job === 'merge' ? {kind: 'no-limit'} : {kind: 'percent', percent: 5},
        used: null,
        outOfShare: null,
        outOfShareUntil: null,
    });
    test.use({
        answers: {
            workforceView: {
                ...EMPTY_WORKFORCE_VIEW,
                workers: [worker('merge', 'Pax', 'Merge manager'), worker('reviewer', 'Patricia', 'Reviewer')],
                officeShown: true,
            },
            workforceMemoryFiles: [],
            workforceHistory: [],
        },
    });

    test('a manager in the office opens its own page straight away', async ({page}) => {
        /* When */
        await office(page)
            .getByRole('button', {name: /^Pax: /})
            .click();

        /* Then */
        await expect(page.locator('#merge-manager-page')).toBeVisible();
        await expect(page.getByRole('region', {name: "Pax's desk"})).toHaveCount(0);
    });

    test('a new job in the office opens its desk page (#574)', async ({page}) => {
        /* When */
        await office(page)
            .getByRole('button', {name: /^Patricia: /})
            .click();

        /* Then */
        await expect(page.getByRole('region', {name: "Patricia's desk"})).toBeVisible();
    });
});

test('on a break the office dims, everyone sleeps but the Merge manager, and the board says so', async ({page}) => {
    /* When */
    await preview(page, 'break');

    /* Then */
    await expect(office(page)).toHaveAttribute('data-break', 'on');
    await expect(office(page)).toHaveClass(/is-still/);
    await expect(office(page).getByTestId('office-break-sign')).toContainText('On a break');
    await expect(office(page).getByTestId('office-break-sign')).toContainText('till 08:00');
    await expect(office(page).getByText('Asleep at their desks')).toBeVisible();
    await expect(office(page).getByTestId('office-seat-merge').locator('[data-face="awake"]')).toHaveCount(1);
    await expect(office(page).getByTestId('office-seat-reviewer').locator('[data-face="asleep"]')).toHaveCount(1);
    // Nothing loops: no ambient life, and no Patch breathes.
    await expect(office(page).locator('.office-bubble, .office-steam, .office-mote')).toHaveCount(0);
    await expect(office(page).locator('.office-breathe, .office-busy, .office-doze')).toHaveCount(0);
});

/** The colour drawn at the painting's top left corner, outside the room, and the app's own background. */
async function surround(page: Page): Promise<{drawn: number[]; app: number[]}> {
    const box = (await page.locator('.office-painting').boundingBox())!;
    const shot = await page.screenshot({clip: {x: box.x + 4, y: box.y + 4, width: 4, height: 4}});
    return page.evaluate(async (png) => {
        const canvas = new OffscreenCanvas(4, 4);
        const context = canvas.getContext('2d')!;
        const pixel = (): number[] => [...context.getImageData(1, 1, 1, 1).data];
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        context.drawImage(image, 0, 0);
        const drawn = pixel();
        context.fillStyle = getComputedStyle(document.body).backgroundColor;
        context.fillRect(0, 0, 4, 4);
        return {drawn, app: pixel()};
    }, shot.toString('base64'));
}

for (const colorScheme of ['light', 'dark'] as const) {
    test(`around the room the office has the app's own background, on a break too (${colorScheme})`, async ({page}) => {
        await page.emulateMedia({colorScheme});
        for (const view of ['1', 'break'] as const) {
            /* When */
            await preview(page, view);
            await expect(office(page)).toHaveAttribute('data-break', view === 'break' ? 'on' : 'off');

            /* Then */
            const {drawn, app} = await surround(page);
            expect(drawn).toEqual(app);
        }
    });
}
