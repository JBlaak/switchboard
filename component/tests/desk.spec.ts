/**
 * A worker's desk (#574): opened from the office and from the board's Doing
 * now, Esc back to where it came from; the share edited through main; Look
 * now, and not on a break; a memory file edited; talking, with an
 * instruction coming back as a memory change to keep; Let go; a manager's
 * desk linking to its own page.
 *
 * The share's words, How it works, the history lines and reading a talk
 * answer are unit tested (test/workforce-desk.test.ts); this proves the page
 * against what main answers and pushes.
 */
import {test, expect} from '../support/test';
import {FIXTURE_NOW} from '../../e2e/support/fixture-home';
import type {Note} from '../../src/domain/workforce/notes';
import type {WorkerView, WorkforceView} from '../../src/domain/workforce/view';
import type {Page} from '@playwright/test';

const HOUR = 3_600_000;

function note(id: string, fields: Partial<Note> = {}): Note {
    return {
        id,
        worker: 'reviewer',
        kind: 'prepared',
        title: `Review ready for acme-web #${id}`,
        detail: '4 comments drafted, none blocking.',
        draft: {},
        source: {key: `pr:acme/web#${id}`, version: 'a'},
        sessionId: null,
        createdAt: FIXTURE_NOW - HOUR,
        answeredAt: null,
        state: 'for-you',
        outcome: null,
        sentLink: null,
        reason: null,
        changes: [],
        redrafting: false,
        memoryDiff: null,
        ...fields,
    };
}

const REVIEW = note('12');
const OLDER = note('9', {
    title: 'Review ready for acme-web #9',
    state: 'done',
    outcome: 'sent',
    answeredAt: FIXTURE_NOW - 30 * HOUR,
});

const PATRICIA: WorkerView = {
    job: 'reviewer',
    name: 'Patricia',
    title: 'Reviewer',
    manager: false,
    status: '1 note for you',
    share: {kind: 'percent', percent: 5},
    used: {kind: 'percent', percent: 2},
    outOfShare: null,
    outOfShareUntil: null,
};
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

const VIEW: WorkforceView = {
    huddles: [],
    workers: [PAX, PATRICIA],
    forYou: [REVIEW],
    doneToday: [],
    officeShown: true,
    notesCount: 1,
    workerSessions: [],
    break: {on: false, reason: null, until: null},
};

const GENERAL = '# Patricia · Reviewer: general\n\n## Learned\n\n- Short comments.\n';

const board = (page: Page) => page.getByRole('region', {name: 'The board'});
const desk = (page: Page, name = 'Patricia') => page.getByRole('region', {name: `${name}'s desk`});

async function openFromBoard(page: Page, name = 'Patricia'): Promise<void> {
    await page.getByTestId('workforce-line').click();
    await board(page)
        .getByRole('button', {name: `Go to ${name}’s desk`})
        .click();
    await expect(desk(page, name)).toBeVisible();
}

test.describe('with the office shown', () => {
    test.use({
        answers: {
            workforceView: VIEW,
            workforceMemoryFiles: [{file: 'general.md', text: GENERAL}],
            workforceHistory: [REVIEW, OLDER],
        },
    });

    test("the office's desk opens the worker's desk, and Esc goes back to the office", async ({page}) => {
        /* When */
        await page.getByTestId('office-seat-reviewer').click();

        /* Then */
        await expect(desk(page)).toBeVisible();
        await expect(desk(page).getByRole('heading', {name: 'Patricia · Reviewer'})).toBeVisible();
        await expect(desk(page)).toContainText('1 note for you');

        /* When */
        await page.keyboard.press('Escape');

        /* Then */
        await expect(page.getByTestId('desk-page')).toBeHidden();
        await expect(page.getByTestId('office')).toBeVisible();
    });

    test('an open note opens the desk of who made it, and Esc goes back to the board', async ({page}) => {
        /* When */
        await openFromBoard(page);

        /* Then */
        await expect(desk(page).getByRole('region', {name: 'Today'})).toContainText(REVIEW.title);
        await expect(desk(page).getByRole('region', {name: 'Today'})).toContainText('Waiting for you');
        await expect(desk(page).getByRole('region', {name: 'Earlier'})).toContainText(OLDER.title);
        const how = desk(page).getByRole('region', {name: 'How Patricia works'});
        await expect(how).toContainText('GitHub review requests for you');
        await expect(how).toContainText('every 10 minutes');
        await expect(how.getByRole('list', {name: 'Never'})).toContainText('Never approves a pull request');
        await expect(how).toContainText('≈ 5% of the week');
        await expect(how).toContainText('This week: ≈ 2% of the week');

        /* When */
        await page.keyboard.press('Escape');

        /* Then */
        await expect(board(page)).toBeVisible();
    });

    test('the share is changed through main, and a bad one is refused before it goes', async ({page, api}) => {
        /* Given */
        api.handle('workforceSetShare', () => ({ok: true as const}));
        await openFromBoard(page);
        const share = desk(page).getByRole('group', {name: 'Share of your week'});

        /* When */
        await share.getByRole('button', {name: 'Change share'}).click();
        await share.getByLabel('Percent of the week').fill('0');
        await share.getByRole('button', {name: 'Save share'}).click();

        /* Then */
        await expect(share).toContainText('more than 0%');
        expect(api.callsTo('workforceSetShare')).toEqual([]);

        /* When */
        await share.getByLabel('Percent of the week').fill('8');
        await share.getByRole('button', {name: 'Save share'}).click();

        /* Then */
        await expect
            .poll(() => api.callsTo('workforceSetShare'))
            .toEqual([['reviewer', {kind: 'percent', percent: 8}]]);
        await expect(share.getByLabel('Percent of the week')).toHaveCount(0);

        /* When */
        await share.getByRole('button', {name: 'Change share'}).click();
        await share.getByRole('radio', {name: 'No limit'}).check();
        await share.getByRole('button', {name: 'Save share'}).click();

        /* Then */
        await expect.poll(() => api.callsTo('workforceSetShare').at(-1)).toEqual(['reviewer', {kind: 'no-limit'}]);
    });

    test('Look now asks main for a look', async ({page, api}) => {
        /* Given */
        api.handle('workforceLookNow', () => ({ok: true as const}));
        await openFromBoard(page);

        /* When */
        await desk(page).getByRole('button', {name: 'Look now'}).click();

        /* Then */
        await expect.poll(() => api.callsTo('workforceLookNow')).toEqual([['reviewer']]);
    });

    test('a memory file is edited and saved through main', async ({page, api}) => {
        /* Given */
        api.handle('workforceMemoryWrite', () => ({ok: true as const}));
        await openFromBoard(page);
        const memory = desk(page).getByRole('region', {name: 'Memory'});
        await expect(memory.getByRole('article', {name: 'general.md'})).toContainText('- Short comments.');

        /* When */
        await memory.getByRole('button', {name: 'Edit general.md'}).click();
        await memory.getByLabel('general.md text').fill(`${GENERAL}- No nits.\n`);
        await memory.getByRole('button', {name: 'Save'}).click();

        /* Then */
        await expect
            .poll(() => api.callsTo('workforceMemoryWrite'))
            .toEqual([['reviewer', 'general.md', `${GENERAL}- No nits.\n`]]);
        await expect(memory.getByLabel('general.md text')).toHaveCount(0);
    });

    test('talking: the answer shows, and an instruction comes back as a memory change to keep', async ({page, api}) => {
        /* Given */
        const told = note('told', {
            title: 'Remember: Never pick up Dependabot PRs.',
            source: {key: 'memory:reviewer/talk/abc', version: '1'},
            draft: null,
            memoryDiff: {
                file: 'general.md',
                diff: '@@ -4,1 +4,2 @@\n - Short comments.\n+- Never pick up Dependabot PRs.\n',
            },
        });
        api.handle('workforceTalk', (_worker, message) =>
            message.startsWith('How')
                ? {ok: true as const, answer: 'Every 10 minutes.', noteId: null, refused: null}
                : {ok: true as const, answer: 'Got it.', noteId: 'told', refused: null},
        );
        api.handle('workforceMemoryKeep', () => ({ok: true as const, note: {...told, memoryDiff: null}}));
        await openFromBoard(page);
        const talk = desk(page).getByRole('region', {name: 'Talk to Patricia'});

        /* When */
        await talk.getByLabel('Tell Patricia something').fill('How often do you look?');
        await page.keyboard.press('Enter');

        /* Then */
        await expect(talk.getByRole('list', {name: 'Conversation'})).toContainText('Every 10 minutes.');

        /* When */
        await api.emit('onWorkforceChanged', {...VIEW, forYou: [told, REVIEW], notesCount: 2});
        await talk.getByLabel('Tell Patricia something').fill('Never pick up Dependabot PRs.');
        await talk.getByRole('button', {name: 'Send'}).click();

        /* Then */
        expect(api.callsTo('workforceTalk').at(-1)).toEqual([
            'reviewer',
            'Never pick up Dependabot PRs.',
            [
                {from: 'you', text: 'How often do you look?'},
                {from: 'worker', text: 'Every 10 minutes.'},
            ],
        ]);
        const remember = talk.getByRole('region', {name: 'Patricia will remember'});
        await expect(remember).toContainText('told at the desk · general.md');
        await expect(remember).toContainText('+- Never pick up Dependabot PRs.');

        /* When */
        await remember.getByRole('button', {name: 'Keep', exact: true}).click();

        /* Then */
        expect(api.callsTo('workforceMemoryKeep')).toEqual([['told']]);

        /* When */
        await api.emit('onWorkforceChanged', {
            ...VIEW,
            doneToday: [{...told, state: 'done', outcome: 'sent', memoryDiff: null, answeredAt: FIXTURE_NOW}],
        });

        /* Then */
        await expect(talk).toContainText('Kept in memory');
    });

    test('Let go asks first, then tells main; the desk closes', async ({page, api}) => {
        /* Given */
        api.handle('workforceLetGo', () => ({ok: true as const}));
        await openFromBoard(page);

        /* When */
        await desk(page).getByRole('button', {name: 'Let Patricia go'}).click();

        /* Then */
        const ask = desk(page).getByRole('group', {name: 'Let Patricia go'});
        await expect(ask).toContainText('memory files stay');
        expect(api.callsTo('workforceLetGo')).toEqual([]);

        /* When */
        await ask.getByRole('button', {name: 'Let go', exact: true}).click();

        /* Then */
        await expect.poll(() => api.callsTo('workforceLetGo')).toEqual([['reviewer']]);
        await expect(page.getByTestId('desk-page')).toBeHidden();
    });

    test("a manager's desk links to its own page and has no Look now or Let go", async ({page, api}) => {
        /* When */
        await api.emit('onWorkforceChanged', {...VIEW, forYou: [{...REVIEW, worker: 'merge', kind: 'needs-you'}]});
        await openFromBoard(page, 'Pax');

        /* Then */
        await expect(desk(page, 'Pax').getByRole('button', {name: 'Look now'})).toHaveCount(0);
        await expect(desk(page, 'Pax').getByRole('button', {name: 'Let Pax go'})).toHaveCount(0);
        await expect(desk(page, 'Pax')).toContainText('No limit');

        /* When */
        await desk(page, 'Pax').getByRole('button', {name: 'Open the Merge manager'}).click();

        /* Then */
        await expect(page.getByTestId('merge-manager-page')).toBeVisible();
    });
});

test.describe('on a break', () => {
    test.use({
        answers: {
            workforceView: {...VIEW, break: {on: true, reason: 'by-hand', until: null}},
            workforceMemoryFiles: [{file: 'general.md', text: GENERAL}],
            workforceHistory: [],
        },
    });

    test('Look now is disabled and asks nothing', async ({page, api}) => {
        /* Given */
        await openFromBoard(page);
        const look = desk(page).getByRole('button', {name: 'Look now'});

        /* When */
        await look.click({force: true});

        /* Then */
        await expect(look).toHaveAttribute('aria-disabled', 'true');
        await expect(desk(page)).toContainText('On a break');
        expect(api.callsTo('workforceLookNow')).toEqual([]);
    });
});
