/**
 * The workforce on vacation: everyone but Pax walks out of the office, the
 * island takes the empty screen with the office in a corner, and Bring them
 * back has them walk in at the door and sit down again.
 */
import {test, expect} from '../support/test';
import {EMPTY_WORKFORCE_VIEW} from '../../src/domain/workforce/view';
import {JOB_NAMES, OFFICE_JOBS} from '../../src/domain/office/scene';
import type {WorkerView, WorkforceView} from '../../src/domain/workforce/view';
import type {Page} from '@playwright/test';

const WORKING: WorkforceView = {
    ...EMPTY_WORKFORCE_VIEW,
    officeShown: true,
    workers: OFFICE_JOBS.map((job): WorkerView => ({
        job,
        name: JOB_NAMES[job],
        title: job,
        manager: ['merge', 'bug', 'issue', 'schedule'].includes(job),
        status: 'Nothing for you',
        share: {kind: 'no-limit'},
        used: null,
        outOfShare: null,
        outOfShareUntil: null,
    })),
};
const AWAY: WorkforceView = {...WORKING, break: {on: true, reason: 'vacation', until: null}};
const TRAVELLERS = OFFICE_JOBS.filter((job) => job !== 'merge');

const adventures = (page: Page) => page.getByTestId('office-adventures');
const seat = (page: Page, job: string) => page.getByTestId(`office-seat-${job}`);

test.describe('already away', () => {
    test.use({answers: {workforceView: AWAY, workforceMemoryFiles: [], workforceHistory: []}});

    test('the hires are on their adventures, and only Pax and Patch are in the office', async ({page}) => {
        /* Then */
        for (const job of TRAVELLERS) {
            await expect(adventures(page).getByTestId(`office-traveller-${job}`)).toBeVisible();
            await expect(seat(page, job)).toHaveCount(0);
        }
        await expect(seat(page, 'merge')).toBeVisible();
        await expect(seat(page, 'merge').locator('[data-face="awake"]')).toHaveCount(1);
        await expect(page.getByTestId('office-patch-in')).toBeVisible();
        await expect(adventures(page).getByTestId('office-traveller-merge')).toHaveCount(0);
        await expect(page.getByTestId('workforce-line')).toContainText('On vacation');
    });

    test('Bring them back asks main, and then everyone is at work in the office', async ({page, api}) => {
        /* Given */
        api.answer('workforceBackToWork', {on: false, reason: null, until: null});

        /* When */
        await page.getByRole('button', {name: 'Bring them back'}).click();

        /* Then */
        await expect.poll(() => api.callsTo('workforceBackToWork').length).toBe(1);

        /* When */
        await api.emit('onWorkforceChanged', WORKING);

        /* Then */
        await expect(adventures(page)).toHaveCount(0);
        await expect(page.getByTestId('office-patch-in')).toHaveCount(0);
        for (const job of OFFICE_JOBS) {
            await expect(page.getByTestId(`office-actor-${job}`)).toHaveAttribute('data-doing', 'desk');
        }
    });

    test('a traveller’s desk says it is on vacation and does not look', async ({page}) => {
        /* When */
        await adventures(page).getByTestId('office-traveller-reviewer').click();

        /* Then */
        const desk = page.getByRole('region', {name: "Patricia's desk"});
        await expect(desk.getByText('On vacation')).toBeVisible();
        await expect(desk.getByRole('button', {name: 'Look now'})).toHaveAttribute('aria-disabled', 'true');
    });

    test('the board says so too, with Bring them back and no way to start a break', async ({page, api}) => {
        /* Given */
        api.answer('workforceBackToWork', {on: false, reason: null, until: null});

        /* When */
        await page.getByTestId('workforce-line').click();
        const board = page.getByRole('region', {name: 'On vacation'});
        await board.getByRole('button', {name: 'Bring them back'}).click();

        /* Then */
        await expect(board).toContainText('The workforce is on vacation');
        await expect(page.getByRole('button', {name: 'Give them a break'})).toHaveCount(0);
        await expect(page.getByRole('button', {name: 'Send them on vacation'})).toHaveCount(0);
        await expect.poll(() => api.callsTo('workforceBackToWork').length).toBe(1);
    });
});

test.describe('at work', () => {
    test.use({answers: {workforceView: WORKING}});

    test('Send them on vacation on the board asks main', async ({page, api}) => {
        /* Given */
        api.answer('workforceStartVacation', AWAY.break);
        await page.getByTestId('workforce-line').click();

        /* When */
        await page.getByRole('button', {name: 'Send them on vacation'}).click();

        /* Then */
        await expect.poll(() => api.callsTo('workforceStartVacation').length).toBe(1);
    });

    test.describe('seen moving', () => {
        // Pax and the two nearest the door: the walks are real time.
        const few = (view: WorkforceView): WorkforceView => ({
            ...view,
            workers: view.workers.filter(({job}) => ['merge', 'reviewer', 'correspondent'].includes(job)),
        });
        test.use({reducedMotion: 'no-preference', answers: {workforceView: few(WORKING)}});

        test('they walk out of the door first, and walk back in when brought back', async ({page, api}) => {
            /* When */
            await api.emit('onWorkforceChanged', few(AWAY));

            /* Then */
            await expect(page.getByTestId('office-actor-reviewer')).toHaveAttribute('data-errand', 'door');
            await expect(page.getByTestId('office-actor-merge')).toHaveAttribute('data-doing', 'desk');
            await expect(adventures(page)).toHaveCount(0);
            await expect(adventures(page)).toBeVisible({timeout: 10_000});

            /* When */
            await api.emit('onWorkforceChanged', few(WORKING));

            /* Then */
            await expect(page.getByTestId('office-actor-reviewer')).toHaveAttribute('data-doing', 'walking');
            await expect(page.getByText('Back from vacation').first()).toBeVisible();
            for (const {job} of few(WORKING).workers) {
                await expect(page.getByTestId(`office-actor-${job}`)).toHaveAttribute('data-doing', 'desk', {
                    timeout: 10_000,
                });
            }
        });
    });
});
