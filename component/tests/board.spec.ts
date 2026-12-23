/**
 * The board and the sidebar Workforce line (#573): hidden without a new
 * hire; with the office shown, the line counts the notes for you and opens
 * the board, as the office's whiteboard does; the board's columns; each
 * note answer and memory answer goes to the workforce core with the note's
 * id; the break's wording and controls; Esc back to the office.
 *
 * Labels, lines, Tonight and the keys' meaning are unit tested
 * (test/workforce-board.test.ts); this proves the page against what main
 * answers and pushes.
 */
import {test, expect} from '../support/test';
import {EMPTY_WORKFORCE_VIEW} from '../../src/domain/workforce/view';
import {FIXTURE_NOW} from '../../e2e/support/fixture-home';
import type {Note} from '../../src/domain/workforce/notes';
import type {WorkerView, WorkforceView} from '../../src/domain/workforce/view';
import type {ScheduleManagerFacts, ScheduleSummary} from '../../src/domain/schedule/manager';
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
const REPLY = note('reply', {
    worker: 'correspondent',
    title: 'Ben asks for the staging link',
    detail: 'Reply drafted with the link from yesterday.',
    draft: {
        service: 'slack',
        channel: 'C0FAKE1',
        threadTs: '1766400000.000100',
        threadId: null,
        replyTo: null,
        from: 'Ben',
        where: '#release',
        text: 'Here it is: https://staging.example.com',
        messages: [],
    },
    source: {key: 'thread:1', version: 'a'},
});
const ARCHIVE = note('archive', {
    worker: 'correspondent',
    title: 'Archive the thread with Alex: Invoice March',
    detail: 'Alex confirmed the payment; nothing left to answer.',
    draft: {action: 'archive', threadId: 'thread-1', latest: 'message-3'},
    source: {key: 'gmail:thread-1:archive', version: 'message-3'},
});
const STUCK = note('stuck', {
    worker: 'merge',
    kind: 'needs-you',
    title: '#556 needs you',
    detail: 'Its checks keep failing.',
    source: {key: 'pr:acme/web#556', version: 'a'},
    sessionId: 'fix-session',
});
const SENT = note('sent', {
    worker: 'correspondent',
    title: 'Replied to Ben',
    state: 'done',
    outcome: 'sent',
    answeredAt: FIXTURE_NOW - HOUR,
    sentLink: 'https://example.com/thread/1',
});
const DROPPED = note('dropped', {
    title: 'Review ready for acme-web #9',
    state: 'done',
    outcome: 'dropped',
    answeredAt: FIXTURE_NOW - HOUR,
    memoryDiff: {
        file: 'general.md',
        diff: '@@ -1,1 +1,2 @@\n ## How you like it\n+No comments on string formatting.\n',
    },
});

const WEEK: Pick<WorkerView, 'share' | 'used' | 'outOfShare' | 'outOfShareUntil'> = {
    share: {kind: 'percent', percent: 5},
    used: {kind: 'percent', percent: 0},
    outOfShare: null,
    outOfShareUntil: null,
};

const VIEW: WorkforceView = {
    huddles: [],
    workers: [
        {job: 'merge', name: 'Pax', title: 'Merge manager', manager: true, status: '1 note for you', ...WEEK},
        {job: 'reviewer', name: 'Patricia', title: 'Reviewer', manager: false, status: '1 note for you', ...WEEK},
        {
            job: 'correspondent',
            name: 'Pattie',
            title: 'Correspondent',
            manager: false,
            status: '1 note for you',
            ...WEEK,
        },
    ],
    forYou: [REVIEW, REPLY, STUCK],
    doneToday: [DROPPED, SENT],
    officeShown: true,
    notesCount: 3,
    workerSessions: ['fix-session'],
    break: {on: false, reason: null, until: null},
};

/** Tonight's 03:00 run, from the Schedule manager's facts. */
const TONIGHT = new Date(FIXTURE_NOW);
TONIGHT.setUTCDate(TONIGHT.getUTCDate() + 1);
TONIGHT.setUTCHours(3, 0, 0, 0);
const SWEEP = {
    key: '/fixture/acme-api/.claude/commands/schedule-sweep.md',
    settings: {name: 'Dependency sweep', enabled: true},
    nextRunAt: TONIGHT.getTime(),
} as unknown as ScheduleSummary;
const FACTS: ScheduleManagerFacts = {
    schedules: [SWEEP],
    recentRuns: [],
    wakeAt: null,
    suggestedWakeAt: null,
    week: null,
};

const line = (page: Page) => page.getByTestId('workforce-line');
const board = (page: Page) => page.getByRole('region', {name: 'The board'});
const card = (page: Page, title: string) => board(page).getByRole('article', {name: title, exact: true});

const ok = (n: Note) => ({ok: true as const, note: n});

test.describe('without a new hire', () => {
    test('the sidebar has no Workforce line and the board cannot open', async ({page}) => {
        /* Then */
        await expect(page.getByTestId('patch-family')).toBeVisible();
        await expect(line(page)).toHaveCount(0);
        await expect(page.getByTestId('board-page')).toBeHidden();
    });
});

test.describe('with the office shown', () => {
    test.use({answers: {workforceView: VIEW, scheduleManagerFacts: FACTS}});

    test('the sidebar line counts the notes for you and opens the board', async ({page}) => {
        /* Then */
        await expect(line(page)).toBeVisible();
        await expect(line(page)).toHaveAccessibleName('Workforce, 3 for you');

        /* When */
        await line(page).click();

        /* Then */
        await expect(board(page)).toBeVisible();
        await expect(board(page).getByRole('heading', {name: 'The board'})).toBeVisible();
    });

    test("the office's whiteboard opens the board, and Esc goes back to the office", async ({page}) => {
        /* Given */
        const office = page.getByTestId('office');
        await expect(office.getByRole('button', {name: 'The board: 3 notes for you'})).toBeVisible();

        /* When */
        await office.getByRole('button', {name: 'The board: 3 notes for you'}).click();

        /* Then */
        await expect(board(page)).toBeVisible();

        /* When */
        await page.keyboard.press('Escape');

        /* Then */
        await expect(page.getByTestId('board-page')).toBeHidden();
        await expect(page.getByTestId('office')).toBeVisible();
    });

    test('the board shows For you, Doing now, Tonight and Done today crossed out', async ({page}) => {
        /* When */
        await line(page).click();

        /* Then */
        const forYou = board(page).getByRole('region', {name: 'For you'});
        await expect(forYou.getByRole('listitem')).toHaveCount(3);
        await expect(card(page, REVIEW.title).getByRole('button', {name: 'Post review'})).toBeVisible();
        await expect(card(page, REPLY.title).getByRole('button', {name: 'Send reply'})).toBeVisible();
        await expect(card(page, STUCK.title)).toContainText('Needs you');
        await expect(card(page, STUCK.title).getByRole('button', {name: 'Dismiss'})).toBeVisible();

        const doing = board(page).getByRole('region', {name: 'Doing now'});
        await expect(doing).toContainText('Patricia');
        await expect(doing).toContainText('Pax');
        await expect(board(page).getByRole('region', {name: 'Tonight'})).toContainText('03:00');
        await expect(board(page).getByRole('region', {name: 'Tonight'})).toContainText('Dependency sweep');

        const done = board(page).getByRole('region', {name: 'Done today'});
        await expect(done.locator('s', {hasText: 'Replied to Ben'})).toBeVisible();
        await expect(done.locator('s', {hasText: 'Review ready for acme-web #9 · dropped'})).toBeVisible();
        await expect(done.getByRole('link', {name: 'View'})).toHaveAttribute('href', SENT.sentLink!);
    });

    test("a Correspondent's note shows the reply it sends, word for word", async ({page}) => {
        /* When */
        await line(page).click();

        /* Then */
        await expect(card(page, REPLY.title).getByRole('blockquote', {name: 'Reply'})).toHaveText(
            'Here it is: https://staging.example.com',
        );
        await expect(card(page, REVIEW.title).getByRole('blockquote')).toHaveCount(0);
    });

    test("Pattie's archive suggestion says why, and Archive answers it", async ({page, api}) => {
        /* Given */
        api.handle('workforceYes', () => ok({...ARCHIVE, state: 'done', outcome: 'sent'}));
        await line(page).click();
        await api.emit('onWorkforceChanged', {...VIEW, forYou: [ARCHIVE, REPLY], notesCount: 2});
        const suggestion = card(page, ARCHIVE.title);

        /* Then */
        await expect(suggestion).toContainText('Alex confirmed the payment; nothing left to answer.');
        await expect(suggestion.getByRole('button', {name: 'No, because…'})).toBeVisible();
        await expect(suggestion.getByRole('button', {name: 'Change'})).toHaveCount(0);
        await expect(card(page, REPLY.title).getByRole('button', {name: 'Change'})).toBeVisible();

        /* When */
        await suggestion.getByRole('button', {name: 'Archive'}).click();

        /* Then */
        expect(api.callsTo('workforceYes')).toEqual([['archive']]);
    });

    test('Yes hands main the note and the card moves to Done today when main pushes', async ({page, api}) => {
        /* Given */
        api.handle('workforceYes', () => ok({...REVIEW, state: 'done', outcome: 'sent'}));
        await line(page).click();

        /* When */
        await card(page, REVIEW.title).getByRole('button', {name: 'Post review'}).click();

        /* Then */
        expect(api.callsTo('workforceYes')).toEqual([['12']]);

        /* When */
        await api.emit('onWorkforceChanged', {
            ...VIEW,
            forYou: [REPLY, STUCK],
            doneToday: [{...REVIEW, state: 'done', outcome: 'sent', answeredAt: FIXTURE_NOW}, DROPPED, SENT],
            notesCount: 2,
        });

        /* Then */
        await expect(card(page, REVIEW.title)).toHaveCount(0);
        await expect(
            board(page).getByRole('region', {name: 'Done today'}).locator('s', {hasText: REVIEW.title}),
        ).toBeVisible();
        await expect(line(page)).toHaveAccessibleName('Workforce, 2 for you');
    });

    test('Change and No, because… open a box and send what was typed', async ({page, api}) => {
        /* Given */
        api.handle('workforceChange', () => ok({...REVIEW, redrafting: true}));
        api.handle('workforceNo', () => ok({...REPLY, state: 'done', outcome: 'dropped'}));
        await line(page).click();

        /* When */
        await card(page, REVIEW.title).getByRole('button', {name: 'Change'}).click();
        await card(page, REVIEW.title).getByLabel('What to change').fill('Only the blocking ones');
        await card(page, REVIEW.title).getByRole('button', {name: 'Send the change'}).click();

        /* Then */
        expect(api.callsTo('workforceChange')).toEqual([['12', 'Only the blocking ones']]);
        await expect(card(page, REVIEW.title).getByLabel('What to change')).toHaveCount(0);

        /* When */
        await card(page, REPLY.title).getByRole('button', {name: 'No, because…'}).click();
        await card(page, REPLY.title).getByLabel('No, because…').fill('Ben already has it');
        await page.keyboard.press('Enter');

        /* Then */
        expect(api.callsTo('workforceNo')).toEqual([['reply', 'Ben already has it']]);
    });

    test('Take over, Open and Dismiss on a Needs you note', async ({page, api}) => {
        /* Given */
        api.handle('workforceTakeOver', () => ok({...REVIEW, state: 'done', outcome: 'taken-over'}));
        api.handle('workforceDismiss', () => ok({...STUCK, state: 'done', outcome: 'dismissed'}));
        await line(page).click();

        /* When */
        await card(page, REVIEW.title).getByRole('button', {name: 'Take over'}).click();
        await card(page, STUCK.title).getByRole('button', {name: 'Dismiss'}).click();

        /* Then */
        expect(api.callsTo('workforceTakeOver')).toEqual([['12']]);
        expect(api.callsTo('workforceDismiss')).toEqual([['stuck']]);
        await expect(card(page, STUCK.title).getByRole('button', {name: 'Open'})).toBeVisible();
    });

    test('a prepared note can be dismissed too', async ({page, api}) => {
        /* Given */
        api.handle('workforceDismiss', () => ok({...REPLY, state: 'done', outcome: 'dismissed'}));
        await line(page).click();

        /* When */
        await card(page, REPLY.title).getByRole('button', {name: 'Dismiss'}).click();

        /* Then */
        expect(api.callsTo('workforceDismiss')).toEqual([['reply']]);
    });

    test('a refused answer says why', async ({page, api}) => {
        /* Given */
        api.handle('workforceYes', () => ({error: 'That note was answered already.'}));
        await line(page).click();

        /* When */
        await card(page, REVIEW.title).getByRole('button', {name: 'Post review'}).click();

        /* Then */
        await expect(board(page).getByRole('status')).toHaveText('That note was answered already.');
    });

    test('keys: J/K move through the notes, Y yes, N and C open their box, T takes over', async ({page, api}) => {
        /* Given */
        api.handle('workforceYes', () => ok(REPLY));
        api.handle('workforceTakeOver', () => ok(REPLY));
        await line(page).click();
        await expect(card(page, REVIEW.title)).toHaveAttribute('aria-current', 'true');

        /* When */
        await page.keyboard.press('j');

        /* Then */
        await expect(card(page, REPLY.title)).toHaveAttribute('aria-current', 'true');

        /* When */
        await page.keyboard.press('y');
        await page.keyboard.press('t');

        /* Then */
        await expect.poll(() => api.callsTo('workforceYes')).toEqual([['reply']]);
        await expect.poll(() => api.callsTo('workforceTakeOver')).toEqual([['reply']]);

        /* When */
        await page.keyboard.press('n');

        /* Then */
        await expect(card(page, REPLY.title).getByLabel('No, because…')).toBeFocused();

        /* When: Esc puts the box away, and the board keeps its keys */
        await page.keyboard.press('Escape');
        await expect(card(page, REPLY.title).getByLabel('No, because…')).toHaveCount(0);
        await page.keyboard.press('k');
        await page.keyboard.press('c');

        /* Then */
        await expect(card(page, REVIEW.title).getByLabel('What to change')).toBeFocused();
    });

    test('a memory change: Keep, Only this once, and Edit keeps the edited diff', async ({page, api}) => {
        /* Given */
        api.handle('workforceMemoryKeep', () => ok({...DROPPED, memoryDiff: null}));
        api.handle('workforceMemoryOnce', () => ok({...DROPPED, memoryDiff: null}));
        api.handle('workforceMemoryEdit', () => ok({...DROPPED, memoryDiff: null}));
        await line(page).click();
        const memory = board(page).getByRole('region', {name: 'Patricia will remember'});
        await expect(memory).toContainText('from your No, because… · general.md');
        await expect(memory).toContainText('+No comments on string formatting.');

        /* When */
        await memory.getByRole('button', {name: 'Keep', exact: true}).click();
        await memory.getByRole('button', {name: 'Only this once'}).click();
        await memory.getByRole('button', {name: 'Edit'}).click();
        const edit = memory.getByLabel('Edit the memory change');
        await edit.fill('@@ -1,1 +1,2 @@\n ## How you like it\n+No comments on formatting at all.\n');
        await memory.getByRole('button', {name: 'Keep this'}).click();

        /* Then */
        expect(api.callsTo('workforceMemoryKeep')).toEqual([['dropped']]);
        expect(api.callsTo('workforceMemoryOnce')).toEqual([['dropped']]);
        expect(api.callsTo('workforceMemoryEdit')).toEqual([
            ['dropped', '@@ -1,1 +1,2 @@\n ## How you like it\n+No comments on formatting at all.\n'],
        ]);
    });

    test('Give them a break asks main for one', async ({page, api}) => {
        /* Given */
        await line(page).click();

        /* When */
        await board(page).getByRole('button', {name: 'Give them a break'}).click();

        /* Then */
        await expect.poll(() => api.callsTo('workforceStartBreak').length).toBe(1);
    });
});

test.describe('on a break', () => {
    const until = new Date(FIXTURE_NOW);
    until.setUTCDate(until.getUTCDate() + 1);
    until.setUTCHours(8, 0, 0, 0);

    test.describe('on battery', () => {
        test.use({answers: {workforceView: {...VIEW, break: {on: true, reason: 'battery', until: null}}}});

        test('the line and the board say so, with Back to work and Keep it till morning', async ({page, api}) => {
            /* Then */
            await expect(line(page)).toContainText('On a break · on battery');

            /* When */
            await line(page).click();

            /* Then */
            const pause = board(page).getByRole('region', {name: 'On a break'});
            await expect(pause).toContainText('The workforce is on a break');
            await expect(pause).toContainText('plug in');
            await expect(board(page).getByRole('button', {name: 'Give them a break'})).toHaveCount(0);

            /* When */
            await pause.getByRole('button', {name: 'Keep it till morning'}).click();
            await pause.getByRole('button', {name: 'Back to work'}).click();

            /* Then */
            await expect.poll(() => api.callsTo('workforceStartBreak').length).toBe(1);
            await expect.poll(() => api.callsTo('workforceBackToWork').length).toBe(1);
        });
    });

    test.describe('by hand', () => {
        test.use({answers: {workforceView: {...VIEW, break: {on: true, reason: 'by-hand', until: until.getTime()}}}});

        test('the line says until 08:00 and the board has only Back to work', async ({page}) => {
            /* Then */
            await expect(line(page)).toContainText('On a break · until 08:00');

            /* When */
            await line(page).click();

            /* Then */
            const pause = board(page).getByRole('region', {name: 'On a break'});
            await expect(pause.getByRole('button', {name: 'Back to work'})).toBeVisible();
            await expect(pause.getByRole('button', {name: 'Keep it till morning'})).toHaveCount(0);
        });
    });
});

test('the line goes when the office does', async ({page, api}) => {
    /* Given */
    await api.emit('onWorkforceChanged', VIEW);
    await expect(line(page)).toBeVisible();

    /* When */
    await api.emit('onWorkforceChanged', EMPTY_WORKFORCE_VIEW);

    /* Then */
    await expect(line(page)).toHaveCount(0);
});

test.describe("Paz's proposal", () => {
    const PROPOSAL = note('chore', {
        worker: 'runner',
        title: 'I can do this: Rename the config flag',
        detail: 'Rename the flag and its uses (in acme-web)',
        draft: {
            taskId: 't1',
            taskTitle: 'Rename the config flag',
            projectPath: '/fixture/acme-web',
            what: 'Rename the flag and its uses',
            plan: ['Rename it in config.ts', 'Update the tests'],
        },
        source: {key: 'task:t1', version: 'a'},
    });
    test.use({
        answers: {
            workforceView: {...VIEW, forYou: [PROPOSAL], notesCount: 1},
            scheduleManagerFacts: FACTS,
        },
    });

    test('shows his plan under the detail, with Start', async ({page}) => {
        /* When */
        await line(page).click();

        /* Then */
        const plan = card(page, PROPOSAL.title).getByRole('list', {name: 'The plan'});
        await expect(plan.getByRole('listitem')).toHaveText(['Rename it in config.ts', 'Update the tests']);
        await expect(card(page, PROPOSAL.title).getByRole('button', {name: 'Start'})).toBeVisible();
    });
});

test.describe("Patricia's drafted review (#575)", () => {
    const DRAFTED = note('31', {
        title: 'Review ready · #31 · Add dark mode',
        detail: 'acme/web · by jane · Request changes · 2 comments',
        source: {key: 'review:acme/web#31', version: 'abc123'},
        draft: {
            kind: 'review',
            repository: 'acme/web',
            number: 31,
            url: 'https://github.com/acme/web/pull/31',
            author: 'jane',
            headSha: 'abc123',
            worktree: null,
            summary: 'The toggle is not **persisted** across restarts.',
            verdict: 'REQUEST_CHANGES',
            comments: [
                {path: 'src/theme.ts', line: 14, side: 'RIGHT', body: 'Read the stored choice here.'},
                {path: 'src/old.ts', line: 3, side: 'LEFT', body: 'Was removing this on purpose?'},
            ],
        },
    });
    test.use({answers: {workforceView: {...VIEW, forYou: [DRAFTED, REVIEW, REPLY], notesCount: 3}}});

    test('the note shows the verdict, the summary and each inline comment under its file and line', async ({page}) => {
        /* When */
        await line(page).click();

        /* Then */
        const review = card(page, DRAFTED.title).getByRole('region', {name: 'Drafted review'});
        await expect(review).toContainText('Request changes');
        await expect(review.getByRole('link', {name: 'acme/web#31'})).toHaveAttribute(
            'href',
            'https://github.com/acme/web/pull/31',
        );
        await expect(review.locator('strong', {hasText: 'persisted'})).toBeVisible();
        const comments = review.getByRole('listitem');
        await expect(comments).toHaveCount(2);
        await expect(comments.nth(0)).toContainText('src/theme.ts:14');
        await expect(comments.nth(0)).toContainText('Read the stored choice here.');
        await expect(comments.nth(1)).toContainText('src/old.ts:3 (old)');
        await expect(card(page, DRAFTED.title).getByRole('button', {name: 'Post review'})).toBeVisible();
    });

    test("another job's note, and a review note without a review draft, show no review", async ({page}) => {
        /* When */
        await line(page).click();

        /* Then */
        await expect(card(page, REPLY.title).getByRole('region', {name: 'Drafted review'})).toHaveCount(0);
        await expect(card(page, REVIEW.title).getByRole('region', {name: 'Drafted review'})).toHaveCount(0);
        await expect(card(page, REVIEW.title).getByRole('button', {name: 'Post review'})).toBeVisible();
    });
});

test.describe("the Secretary's notes", () => {
    const EVENT = {
        id: 'ev1',
        calendarId: 'primary',
        title: 'Design review',
        start: FIXTURE_NOW + 2 * HOUR,
        end: FIXTURE_NOW + 3 * HOUR,
        allDay: false,
        version: 'etag-1',
        link: null,
        organizer: 'organizer@example.com',
        otherAttendees: 3,
        response: 'needsAction',
        cancelled: false,
        description: '',
        conflicts: [],
    };
    const INVITE = note('invite', {
        worker: 'secretary',
        title: 'Decline \u201cDesign review\u201d',
        detail: 'Clashes with Sprint planning',
        draft: {kind: 'invite', event: EVENT, response: 'declined', note: 'Could we move it to Thursday?'},
        source: {key: 'calendar:invite:primary/ev1', version: 'etag-1'},
    });
    const PREP = note('prep', {
        worker: 'secretary',
        title: 'Prep: Weekly sync',
        detail: 'with 4 others',
        draft: {kind: 'prep', event: {...EVENT, id: 'ev2', response: 'accepted'}, prep: 'Bring the release notes.'},
        source: {key: 'calendar:prep:primary/ev2', version: 'etag-1'},
    });
    test.use({
        answers: {
            workforceView: {
                ...VIEW,
                workers: [
                    {job: 'secretary', name: 'Patsy', title: 'Secretary', manager: false, status: '2 notes', ...WEEK},
                ],
                forYou: [INVITE, PREP],
                doneToday: [],
                notesCount: 2,
                workerSessions: [],
            },
            scheduleManagerFacts: FACTS,
        },
    });

    test('an invite shows the response Yes sends, and a prep note shows what to read with Done', async ({page}) => {
        /* When */
        await line(page).click();

        /* Then */
        const invite = card(page, INVITE.title);
        await expect(invite.getByLabel('Response')).toContainText('Decline');
        await expect(invite.getByLabel('Response')).toContainText('Could we move it to Thursday?');
        await expect(invite.getByRole('button', {name: 'Send response'})).toBeVisible();
        const prep = card(page, PREP.title);
        await expect(prep.getByLabel('Prep note')).toContainText('Bring the release notes.');
        await expect(prep.getByRole('button', {name: 'Done', exact: true})).toBeVisible();
    });
});
