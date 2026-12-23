/**
 * A review story: its note on the board, and its page. What the note and page
 * say, the keys, the acts' refusals and the reducer are unit tested
 * (test/workforce-review-view.test.ts, test/review-slice.test.ts); this proves
 * the wired surface: the panel, the question asked once, and that nothing
 * goes out before its Undo is over.
 */
import {test, expect} from '../support/test';
import {COLLEAGUE, NOTES, OWN, REVIEW_WORKFORCE, SYNC_TEXT, pageView} from '../support/review';
import type {FakeApi} from '../support/fake-api';
import type {Page} from '@playwright/test';
import type {ReviewPageApi} from '../../src/domain/workforce/review-page';

/** The review calls, which `SwitchboardApi` does not declare yet. */
function on<K extends keyof ReviewPageApi>(
    api: FakeApi,
    name: K,
    answer: (...args: Parameters<ReviewPageApi[K]>) => Awaited<ReturnType<ReviewPageApi[K]>>,
): void {
    api.handle(name as never, answer as never);
}
const calls = (api: FakeApi, name: keyof ReviewPageApi): unknown[][] => api.callsTo(name as never);

const board = (page: Page) => page.getByRole('region', {name: 'The board'});
const own = (page: Page) => board(page).getByRole('article', {name: 'acme/planner#191'});
const review = (page: Page, name: string | RegExp = /^Review/) => page.getByRole('region', {name});
const code = (page: Page) => page.getByRole('complementary', {name: 'Code: OrderSync.php'});

test.use({answers: {workforceView: REVIEW_WORKFORCE}, fakeTimers: true});

test.beforeEach(async ({page, api}) => {
    on(api, 'reviewPage', (id) => pageView(id, id === 'own' ? OWN : COLLEAGUE));
    on(api, 'reviewFileText', () => SYNC_TEXT);
    for (const name of ['reviewLand', 'reviewPost', 'reviewRaise', 'reviewAgree', 'reviewPrepare'] as const) {
        on(api, name, () => ({ok: true}));
    }
    await page.getByTestId('workforce-line').click();
});

test('the note asks one thing, with its brief, counts and what is held back', async ({page}) => {
    /* Then */
    await expect(own(page)).toContainText('Land it?');
    await expect(own(page)).toContainText('planner #191 · yours');
    await expect(own(page)).toContainText('2 decisions for you · 1 possible bug · CI green · 2 more above it');
    await expect(own(page).getByRole('button')).toHaveText(['Land it?', 'Open', 'Land it', 'Dismiss']);
    const cards = board(page).getByRole('article');
    await expect(cards.nth(1).getByRole('button')).toHaveText(['Approve?', 'Open', 'Dismiss']);
    await expect(cards.nth(2).getByRole('button', {name: 'Prepare it'})).toBeVisible();
    await expect(cards.nth(3).getByRole('button', {name: 'Prepare it'})).toHaveCount(0);
    await expect(board(page)).toContainText('Not ready yet: 2 CI running · 1 draft');
});

test('L asks once about open decisions, and lands only when its Undo time is over', async ({page, api}) => {
    /* When */
    await page.keyboard.press('l');

    /* Then */
    await expect(own(page).getByRole('alertdialog')).toContainText('2 decisions still open. Land anyway?');
    await expect(own(page).getByRole('button', {name: 'Not yet'})).toBeFocused();

    /* When */
    await own(page).getByRole('button', {name: 'Land anyway'}).click();
    await expect(page.getByTestId('review-act')).toContainText('Landing planner #191');
    await page.mouse.move(0, 0);
    await page.clock.fastForward(4000);

    /* Then */
    expect(calls(api, 'reviewLand')).toEqual([]);

    /* When */
    await page.clock.fastForward(1500);

    /* Then */
    await expect(page.getByTestId('review-notice')).toHaveText(/planner #191 is with the Merge manager/);
    expect(calls(api, 'reviewLand')).toEqual([['own']]);
});

test('Enter opens the page, J goes to the next PR, a reference opens its lines, and Esc goes back a step at a time', async ({
    page,
}) => {
    /* When */
    await page.keyboard.press('Enter');

    /* Then */
    await expect(review(page, 'Review planner #191 · yours')).toBeVisible();
    await expect(page.getByRole('blockquote', {name: 'The ask'})).toContainText('Customers call us an hour');

    /* When */
    await page
        .getByRole('article', {name: /Two calls for a new order/})
        .getByRole('button', {name: 'OrderSync.php:17–24'})
        .click();

    /* Then: the lines, highlighted, with a few around them */
    await expect(code(page).locator('.is-marked')).toHaveCount(8);
    await expect(code(page).locator('[data-new-line]').first()).toHaveAttribute('data-new-line', '13');

    /* When */
    await code(page).getByRole('button', {name: 'Hunk'}).click();

    /* Then */
    await expect(code(page)).toContainText('Changed since you saw it');
    await expect(code(page).locator('[data-kind="delete"]')).toHaveCount(3);

    /* When */
    await code(page).getByRole('button', {name: 'Whole file'}).click();

    /* Then */
    await expect(code(page).locator('[data-new-line="1"]')).toContainText('<?php');

    /* When */
    await page.keyboard.press('Escape');

    /* Then */
    await expect(code(page)).toHaveCount(0);

    /* When */
    await page.keyboard.press('j');

    /* Then */
    await expect(review(page, 'Review shop #42 · by jane')).toBeVisible();

    /* When */
    await page.keyboard.press('Escape');

    /* Then */
    await expect(board(page)).toBeVisible();
});

test('a raise is kept as typed, letters in its field do nothing else, and the picked lines are its place', async ({
    page,
    api,
}) => {
    /* Given */
    await own(page).getByRole('button', {name: 'Open', exact: true}).click();
    await page.getByRole('button', {name: 'OrderSync.php:17–24'}).first().click();
    await code(page).locator('[data-new-line="15"]').click();

    /* When */
    await code(page).getByRole('button', {name: 'Raise it'}).click();
    await page.keyboard.type('jk: what if this is null?');
    await code(page).locator('.rs-box').getByRole('button', {name: 'Raise it'}).click();

    /* Then */
    await expect(page.getByRole('button', {name: 'Send to the session (1)'})).toBeVisible();
    expect(calls(api, 'reviewRaise')).toEqual([
        [
            'own',
            {
                id: expect.any(String),
                about: null,
                anchor: {path: 'app/Services/OrderSync.php', startLine: 15, endLine: 15},
                body: 'jk: what if this is null?',
                headSha: OWN.headSha,
            },
        ],
    ]);
    await expect(review(page, 'Review planner #191 · yours')).toBeVisible();
});

test("a colleague's review has no verdict until one is chosen; Undo sends nothing and keeps the text", async ({
    page,
    api,
}) => {
    /* Given */
    await page.keyboard.press('j');
    await page.keyboard.press('o');
    await page.getByRole('button', {name: 'Post review…'}).click();
    const box = page.getByRole('group', {name: 'Post review'});
    const post = page.getByRole('button', {name: 'Post review', exact: true});

    /* Then */
    for (const verdict of await box.getByRole('radio').all()) await expect(verdict).not.toBeChecked();
    await expect(post).toHaveAttribute('aria-disabled', 'true');

    /* When */
    await box.getByLabel('Review text').fill('Looks good to me.');
    await box.getByLabel('Approve').check();
    await post.click();
    await page.keyboard.press('Meta+z');
    await page.clock.fastForward(10_000);

    /* Then */
    await expect(page.getByTestId('review-act')).toHaveCount(0);
    expect(calls(api, 'reviewPost')).toEqual([]);
    await page.getByRole('button', {name: 'Post review…'}).click();
    await expect(box.getByLabel('Review text')).toHaveValue('Looks good to me.');
});

test('leaving the page lets a review finish; closing the window cancels it and says so', async ({page, api}) => {
    /* Given */
    await page.keyboard.press('j');
    await page.keyboard.press('o');
    const post = async (): Promise<void> => {
        await page.getByRole('button', {name: 'Post review…'}).click();
        const box = page.getByRole('group', {name: 'Post review'});
        await box.getByLabel('Review text').fill('Please add a test.');
        await box.getByLabel('Comment', {exact: true}).check();
        await page.getByRole('button', {name: 'Post review', exact: true}).click();
        await expect(page.getByTestId('review-act')).toBeVisible();
        await page.mouse.move(0, 0);
    };
    await post();

    /* When */
    await page.keyboard.press('Escape');
    await expect(board(page)).toBeVisible();
    await page.clock.fastForward(5500);

    /* Then */
    await expect(page.getByTestId('review-notice')).toHaveText(/Review posted on shop #42/);
    expect(calls(api, 'reviewPost')).toEqual([['colleague', 'COMMENT', 'Please add a test.']]);

    /* When: again, and the window goes away under it */
    await board(page).getByRole('article').nth(1).getByRole('button', {name: 'Open', exact: true}).click();
    await post();
    await page.reload();

    /* Then */
    await expect(page.getByTestId('review-notice')).toContainText(
        'shop #42 was not posted: the window closed while you could still undo it.',
    );
    await page.clock.fastForward(10_000);
    expect(calls(api, 'reviewPost')).toHaveLength(1);
});

test('newer commits, a review GitHub never answered, and one she did not prepare each say so', async ({page, api}) => {
    /* Given */
    const state = {raises: [], agreed: [], lastSeenSha: null, unconfirmedPost: {headSha: 'x', at: 0}};
    on(api, 'reviewPage', (id) =>
        pageView(id, NOTES.find((note) => note.id === id)!.draft as typeof OWN, {newerHead: 'ffee00112233', state}),
    );
    on(api, 'reviewPostArrived', () => ({ok: true}));

    /* When */
    await board(page).getByRole('article').nth(1).getByRole('button', {name: 'Open', exact: true}).click();

    /* Then */
    await expect(review(page)).toContainText('There are newer commits (ffee001).');

    /* When */
    await page.getByRole('button', {name: 'It did not'}).click();

    /* Then */
    await expect(review(page)).not.toContainText('Did it arrive?');
    expect(calls(api, 'reviewPostArrived')).toEqual([['colleague', false]]);

    /* When */
    await page.keyboard.press('j');
    await page.getByRole('button', {name: 'Prepare it'}).click();

    /* Then */
    await expect(review(page)).toContainText('Patricia is preparing it.');
    expect(calls(api, 'reviewPrepare')).toEqual([['unprepared', false]]);
});
