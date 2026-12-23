/**
 * A review story: its note on the board, and its page. What the note and page
 * say, the keys, the acts' refusals and the reducer are unit tested
 * (test/workforce-review-view.test.ts, test/review-slice.test.ts); this proves
 * the wired surface: the panel, the question asked once, and that nothing
 * goes out before its Undo is over.
 */
import {test, expect} from '../support/test';
import {COLLEAGUE, NOTES, OWN, REVIEW_WORKFORCE, SYNC_TEXT, pageView, storyNote} from '../support/review';
import type {StoryNote} from '../../src/domain/workforce/review-story';
import type {FakeApi} from '../support/fake-api';
import type {Page} from '@playwright/test';
import {EMPTY_REVIEW_STATE} from '../../src/domain/workforce/review-page';
import type {ReviewPageApi, ReviewState} from '../../src/domain/workforce/review-page';

/** The review calls, which `SwitchboardApi` does not declare yet. */
function on<K extends keyof ReviewPageApi>(
    api: FakeApi,
    name: K,
    answer: (...args: Parameters<ReviewPageApi[K]>) => Awaited<ReturnType<ReviewPageApi[K]>>,
): void {
    api.handle(name as never, answer as never);
}
const calls = (api: FakeApi, name: keyof ReviewPageApi): unknown[][] => api.callsTo(name as never);

/** Main has these stories now, on the board and for the page. */
async function now(api: FakeApi, stories: Record<string, StoryNote>, redrafting = false): Promise<void> {
    on(api, 'reviewPage', (id) => pageView(id, stories[id]!));
    const forYou = Object.entries(stories).map(([id, draft]) => ({...storyNote(id, draft), redrafting}));
    await api.emit('onWorkforceChanged', {...REVIEW_WORKFORCE, forYou, notesCount: forYou.length});
}
const PUSHED: StoryNote = {...OWN, headSha: 'ffee00112233'};

const board = (page: Page) => page.getByRole('region', {name: 'The board'});
const own = (page: Page) => board(page).getByRole('article', {name: 'acme/planner#191'});
const review = (page: Page, name: string | RegExp = /^Review/) => page.getByRole('region', {name});
const code = (page: Page) => page.getByRole('complementary', {name: 'Code: OrderSync.php'});

/** Open the board's nth item from the list; its full text shows beside it. */
async function show(page: Page, nth: number) {
    await board(page).locator('.wb-item').nth(nth).click();
    return board(page).getByRole('article');
}
const openColleague = async (page: Page): Promise<void> =>
    (await show(page, 1)).getByRole('button', {name: 'Open', exact: true}).click();

test.use({answers: {workforceView: REVIEW_WORKFORCE}, fakeTimers: true});

test.beforeEach(async ({page, api}) => {
    on(api, 'reviewPage', (id) => pageView(id, id === 'own' ? OWN : COLLEAGUE));
    on(api, 'reviewFileText', () => SYNC_TEXT);
    on(api, 'reviewPrepareEnded', () => null);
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
    await expect(own(page).getByRole('button')).toHaveText([
        'Go to Patricia’s desk',
        'Land it?',
        'Open',
        'Land it',
        'Snooze',
        'Dismiss',
    ]);
    await expect(own(page).getByRole('region', {name: 'What it does'}).getByRole('listitem')).toHaveCount(3);
    await expect(board(page)).toContainText('Not ready yet: 2 CI running · 1 draft');
    await expect((await show(page, 1)).getByRole('button')).toHaveText([
        'Go to Patricia’s desk',
        'Approve?',
        'Open',
        'Snooze',
        'Dismiss',
    ]);
    await expect((await show(page, 2)).getByRole('button', {name: 'Prepare it'})).toBeVisible();
    await expect((await show(page, 3)).getByRole('button', {name: 'Prepare it'})).toHaveCount(0);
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
    expect(calls(api, 'reviewLand')).toEqual([['own', OWN.headSha]]);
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
    expect(calls(api, 'reviewPost')).toEqual([['colleague', COLLEAGUE.headSha, 'COMMENT', 'Please add a test.']]);

    /* When: again, and the window goes away under it */
    await openColleague(page);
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
    let state: ReviewState = {...EMPTY_REVIEW_STATE, unconfirmedPost: {headSha: 'x', at: 0}};
    on(api, 'reviewPage', (id) =>
        pageView(id, NOTES.find((note) => note.id === id)!.draft as typeof OWN, {newerHead: 'ffee00112233', state}),
    );
    on(api, 'reviewPostArrived', () => {
        state = EMPTY_REVIEW_STATE;
        return {ok: true};
    });

    /* When */
    await openColleague(page);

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

test('a question before an act goes when the text or the story changes, on the page and on the board', async ({
    page,
    api,
}) => {
    /* Given */
    const asking = page.getByRole('alertdialog');
    await page.keyboard.press('Enter');
    await page.getByRole('button', {name: 'Send to the session'}).click();
    const extra = page.getByLabel('Anything else for the session');
    await extra.fill('Keep it small.');
    await page.getByRole('button', {name: 'Send', exact: true}).click();
    await expect(asking).toContainText('Send anyway?');

    /* When */
    await extra.fill('Keep it small. And fast.');

    /* Then */
    await expect(asking).toHaveCount(0);

    /* When */
    await page.getByRole('button', {name: 'Send', exact: true}).click();
    await expect(asking).toBeVisible();
    await now(api, {own: PUSHED, colleague: COLLEAGUE});

    /* Then */
    await expect(asking).toHaveCount(0);

    /* When */
    await extra.blur();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('l');
    await expect(asking).toContainText('Land anyway?');
    await now(api, {own: OWN, colleague: COLLEAGUE});

    /* Then */
    await expect(own(page)).toBeVisible();
    await expect(asking).toHaveCount(0);
    expect(calls(api, 'reviewLand')).toEqual([]);
});

test('Land it on the board asks where the PR stands every time, also without decisions', async ({page, api}) => {
    /* Given: read once, and then pushed to */
    const settled: StoryNote = {...OWN, story: {...OWN.story!, decisions: []}};
    await now(api, {own: settled});
    await own(page).getByRole('button', {name: 'Open', exact: true}).click();
    await expect(page.getByRole('button', {name: /ShopWebhookController\.php/}).last()).toBeVisible();
    await page.keyboard.press('Escape');
    on(api, 'reviewPage', (id) => pageView(id, settled, {newerHead: 'ffee00112233'}));

    /* When */
    await page.keyboard.press('l');

    /* Then */
    await expect(board(page)).toContainText('There are newer commits.');
    await expect(page.getByTestId('review-act')).toHaveCount(0);
});

test('a comment opened before a push stays about its own question and commit, and can be copied', async ({
    page,
    api,
}) => {
    /* Given */
    await page.keyboard.press('Enter');
    const item = page.getByRole('article', {name: 'Should the nightly sync stay?'});
    await item.getByRole('button', {name: 'Raise it'}).click();
    await item.getByRole('textbox').fill('Drop the nightly sync.');
    on(api, 'reviewRaise', () => ({error: 'The pull request moved on since you wrote that.'}));

    /* When: main has the new story already, the page not yet */
    await item.locator('.rs-box').getByRole('button', {name: 'Raise it'}).click();

    /* Then */
    await expect(item).toContainText('moved on since you wrote that');
    expect(calls(api, 'reviewRaise')[0]![1]).toMatchObject({about: 'd1', headSha: OWN.headSha});

    /* When: another question under the same place */
    const decisions = [{...OWN.story!.decisions[0]!, question: 'May old orders be deleted?'}];
    await now(api, {own: {...PUSHED, story: {...OWN.story!, decisions}}});

    /* Then */
    await expect(page.getByRole('article', {name: 'May old orders be deleted?'}).getByRole('textbox')).toHaveCount(0);
    const left = page.getByRole('list', {name: 'Not raised yet'});
    await expect(left).toContainText('Written for an earlier story (a1b2c3d)');
    await expect(left.getByRole('textbox')).toHaveValue('Drop the nightly sync.');
});

test('a comment being written outlives other lines, other code and another PR, and stops an act', async ({
    page,
    api,
}) => {
    /* Given */
    await page.keyboard.press('Enter');
    await page.getByRole('button', {name: 'OrderSync.php:17–24'}).first().click();
    await code(page).locator('[data-new-line="15"]').click();
    await code(page).getByRole('button', {name: 'Raise it'}).click();
    await page.keyboard.type('What if this is null?');

    /* When */
    await code(page).locator('[data-new-line="18"]').click();
    await page
        .getByRole('button', {name: /SyncOrder\.php:11/})
        .first()
        .click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('j');
    await expect(review(page, 'Review shop #42 · by jane')).toBeVisible();
    await page.keyboard.press('k');
    await expect(page.getByRole('button', {name: 'Land it'})).toHaveAttribute('aria-disabled', 'false');
    await page.getByRole('button', {name: 'Land it'}).click();

    /* Then */
    await expect(page.getByRole('alert')).toHaveText('You are still writing something. Raise it or cancel it first.');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    /* When */
    await page.getByRole('list', {name: 'Not raised yet'}).getByRole('button', {name: 'Go on'}).click();

    /* Then */
    await expect(code(page).getByRole('textbox')).toHaveValue('What if this is null?');
    await expect(page.getByRole('list', {name: 'Not raised yet'})).toHaveCount(0);

    /* When */
    await code(page).locator('.rs-box').getByRole('button', {name: 'Raise it'}).click();

    /* Then */
    await expect(page.getByRole('button', {name: 'Send to the session (1)'})).toBeVisible();
    expect(calls(api, 'reviewRaise')[0]![1]).toMatchObject({anchor: {startLine: 15, endLine: 15}});
});

test('a push while a comment is edited in the Post box keeps what was typed', async ({page, api}) => {
    /* Given */
    const raise = {id: 'r1', about: null, anchor: null, body: 'Rename this.', headSha: COLLEAGUE.headSha};
    const state = {raises: [raise], agreed: [], lastSeenSha: null, unconfirmedPost: null};
    on(api, 'reviewPage', (id) => pageView(id, COLLEAGUE, {state}));
    await openColleague(page);
    await page.getByRole('button', {name: 'Post review… (1)'}).click();
    const comment = page.getByRole('textbox', {name: 'Comment'});
    await comment.fill('Rename this, please.');

    /* When */
    const pushed: StoryNote = {...COLLEAGUE, headSha: 'ffee00112233'};
    on(api, 'reviewPage', (id) => pageView(id, pushed, {state}));
    await api.emit('onWorkforceChanged', {...REVIEW_WORKFORCE, forYou: [storyNote('colleague', pushed)]});

    /* Then */
    await expect(page.getByRole('group', {name: 'Post review'})).toContainText('written for b2c3d4e');
    await expect(comment).toHaveValue('Rename this, please.');
});

test('a post GitHub never answered is asked about at once', async ({page, api}) => {
    /* Given */
    await openColleague(page);
    await page.getByRole('button', {name: 'Post review…'}).click();
    await page.getByLabel('Approve').check();
    const state = {raises: [], agreed: [], lastSeenSha: null, unconfirmedPost: {headSha: 'x', at: 0}};
    on(api, 'reviewPost', () => {
        on(api, 'reviewPage', (id) => pageView(id, COLLEAGUE, {state}));
        return {error: 'GitHub did not answer (timed out).'};
    });

    /* When */
    await page.getByRole('button', {name: 'Post review', exact: true}).click();
    await expect(page.getByTestId('review-act')).toBeVisible();
    await page.mouse.move(0, 0);
    await page.clock.fastForward(5500);

    /* Then */
    await expect(review(page)).toContainText('Did it arrive?');
});

test('a run that failed says why and can be asked again, with and without an earlier story', async ({page, api}) => {
    /* Given */
    await now(api, {unprepared: {...OWN, story: null, notPrepared: {why: 'idle', detail: null}}});
    await page.keyboard.press('Enter');
    await page.getByRole('button', {name: 'Prepare it'}).click();
    await expect(review(page)).toContainText('Patricia is preparing it.');

    /* When */
    const failed: StoryNote = {...OWN, story: null, notPrepared: {why: 'failed', detail: 'its 30 min limit'}};
    await now(api, {unprepared: failed}, true);
    await now(api, {unprepared: failed});

    /* Then */
    await expect(review(page)).toContainText('her run failed. its 30 min limit');
    await expect(page.getByRole('button', {name: 'Prepare it'})).toBeVisible();

    /* When: a full review of one that has a story */
    await now(api, {unprepared: OWN});
    on(api, 'reviewPrepareEnded', () => ({error: 'its 60 min limit'}));
    await page.getByRole('button', {name: 'Ask for a full review'}).click();

    /* Then */
    await expect(page.getByRole('alert')).toHaveText('The full review did not finish: its 60 min limit');
    await now(api, {unprepared: OWN}, true);
    await now(api, {unprepared: OWN});
    await expect(page.getByRole('button', {name: 'Ask for a full review'})).toHaveAttribute('aria-disabled', 'false');
});

test('a shift click picks every line up to there', async ({page}) => {
    /* Given */
    await page.keyboard.press('Enter');
    await page.getByRole('button', {name: 'OrderSync.php:17–24'}).first().click();
    const line = (at: number) => code(page).locator(`[data-new-line="${at}"] .sw-dl-text`);

    /* When */
    await line(15).click();
    await line(18).click({modifiers: ['Shift']});

    /* Then */
    await expect(code(page).locator('.is-marked')).toHaveCount(4);
});

test('the arrow keys pick lines in the code, and what is picked is said', async ({page}) => {
    /* Given */
    await page.keyboard.press('Enter');
    await page.getByRole('button', {name: 'OrderSync.php:17–24'}).first().click();
    const lines = code(page).getByRole('group', {name: /^Lines of OrderSync\.php/});

    /* When */
    await lines.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');

    /* Then */
    await expect(code(page).getByRole('status')).toHaveText(/Lines 25–26/);
    await expect(lines).toHaveAccessibleDescription(/Lines 25–26/);
    await expect(lines.locator('.is-marked')).toHaveCount(2);
});

test('Fix in session opens the issue the pull request closes, and is not there without one', async ({page, api}) => {
    /* Given: the user's PR closes an issue in another repository; the colleague's closes none */
    on(api, 'reviewPage', (id) =>
        id === 'own'
            ? pageView(id, OWN, {issues: [{repository: 'acme/roadmap', number: 12}]})
            : pageView(id, COLLEAGUE),
    );
    const fix = review(page).getByRole('button', {name: 'Fix in session'});

    /* When */
    await page.keyboard.press('Enter');
    await fix.click();

    /* Then */
    expect(api.callsTo('openExternal')).toEqual([['https://github.com/acme/roadmap/issues/12']]);

    /* When */
    await page.keyboard.press('j');

    /* Then */
    await expect(review(page, 'Review shop #42 · by jane')).toContainText('All changed files (2)');
    await expect(fix).toHaveCount(0);
});

test('a pull request that closes several issues has a button for each', async ({page, api}) => {
    /* Given */
    const issues = [12, 15].map((number) => ({repository: 'acme/planner', number}));
    on(api, 'reviewPage', (id) => pageView(id, OWN, {issues}));

    /* When */
    await page.keyboard.press('Enter');
    await review(page).getByRole('button', {name: 'Fix in session #15'}).click();

    /* Then */
    await expect(review(page).getByRole('button', {name: /^Fix in session/})).toHaveCount(2);
    expect(api.callsTo('openExternal')).toEqual([['https://github.com/acme/planner/issues/15']]);
});

test('Fix it starts a session with what was typed, on any PR; a refusal says why and keeps the text', async ({
    page,
    api,
}) => {
    /* Given */
    let answer: {ok: true} | {error: string} = {error: 'Its branch is in a fork.'};
    on(api, 'reviewFix', () => answer);
    const box = page.getByRole('group', {name: 'Fix it in a new session'});
    const what = box.getByLabel('What should change?');
    const start = page.getByRole('button', {name: 'Start session'});
    await openColleague(page);

    /* When */
    await page.getByRole('button', {name: 'Fix it…'}).click();

    /* Then */
    await expect(what).toBeFocused();
    await expect(box).toContainText('It pushes the change to jane’s PR.');
    await expect(start).toHaveAttribute('aria-disabled', 'true');

    /* When */
    await what.fill('Show the time too.');
    await start.click();

    /* Then */
    await expect(page.getByTestId('review-notice')).toContainText(
        'No session was started for shop #42: Its branch is in a fork.',
    );
    await expect(what).toHaveValue('Show the time too.');

    /* When */
    answer = {ok: true};
    await start.click();

    /* Then */
    await expect(page.getByTestId('review-notice').last()).toContainText('A new session is fixing shop #42.');
    await expect(box).toHaveCount(0);
    const call = ['colleague', COLLEAGUE.headSha, 'Show the time too.'];
    expect(calls(api, 'reviewFix')).toEqual([call, call]);

    /* When: the user's own PR has it too */
    await page.keyboard.press('k');

    /* Then */
    await expect(review(page, 'Review planner #191 · yours')).toBeVisible();
    await page.getByRole('button', {name: 'Fix it…'}).click();
    await expect(what).toHaveValue('');
});
