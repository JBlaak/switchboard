/**
 * Hires talking in the office, with motion on: they walk to each other, say
 * their lines, and walk home, while the note is on the board already. Every
 * frame is measured, so a hire that jumps anywhere fails the test.
 */
import {test, expect} from '../support/test';
import {EMPTY_WORKFORCE_VIEW} from '../../src/domain/workforce/view';
import {WALK_SPEED} from '../../src/domain/office/walk';
import type {JobId} from '../../src/domain/workforce/catalogue';
import type {Huddle} from '../../src/domain/workforce/huddle';
import type {Note} from '../../src/domain/workforce/notes';
import type {WorkerView, WorkforceView} from '../../src/domain/workforce/view';
import type {Page} from '@playwright/test';

const worker = (job: JobId, name: string): WorkerView => ({
    job,
    name,
    title: name,
    manager: false,
    status: 'Nothing for you',
    share: {kind: 'percent', percent: 2},
    used: null,
    outOfShare: null,
    outOfShareUntil: null,
});

const PATTIE = worker('correspondent', 'Pattie');
const PATSY = worker('secretary', 'Patsy');
const PAZ = worker('runner', 'Paz');

const VIEW: WorkforceView = {...EMPTY_WORKFORCE_VIEW, workers: [PATTIE, PATSY, PAZ], officeShown: true};

const TALK: Huddle = {
    id: 'h1',
    lead: 'correspondent',
    about: 'Reply to Sam: Demo',
    lines: [
        {from: 'correspondent', to: 'secretary', text: 'When?'},
        {from: 'secretary', to: 'runner', text: 'What is due?'},
        {from: 'runner', to: 'secretary', text: 'One chore.'},
        {from: 'secretary', to: 'correspondent', text: 'Thursday.'},
    ],
    ended: true,
};

const NOTE: Note = {
    id: 'n1',
    worker: 'correspondent',
    kind: 'prepared',
    title: 'Reply to Sam: Demo',
    detail: 'Asks for a date',
    draft: null,
    source: null,
    sessionId: null,
    createdAt: 1,
    answeredAt: null,
    state: 'for-you',
    outcome: null,
    sentLink: null,
    reason: null,
    changes: [],
    redrafting: false,
    memoryDiff: null,
    huddle: TALK.lines,
};

test.use({
    reducedMotion: 'no-preference',
    answers: {workforceView: VIEW, workforceMemoryFiles: [], workforceHistory: []},
});
test.setTimeout(60_000);

const actor = (page: Page, job: JobId) => page.getByTestId(`office-actor-${job}`);
const speech = (page: Page, job: JobId) => page.getByTestId(`office-speech-${job}`);

interface Track {
    /** The fastest any hire moved between two frames, in scene px a second beyond a frame's rounding. */
    fastest: number;
    /** How far each hire got from where it was first seen, in scene px. */
    reach: Record<string, number>;
    frames: number;
}

/** Follow every hire frame by frame from now on; answers what was seen. */
async function follow(page: Page): Promise<() => Promise<Track>> {
    await page.evaluate(() => {
        const last = new Map<string, {x: number; y: number; t: number}>();
        const first = new Map<string, {x: number; y: number}>();
        const track = {fastest: 0, reach: {} as Record<string, number>, frames: 0};
        (window as unknown as {track: typeof track}).track = track;
        const look = (): void => {
            const stage = document.querySelector<HTMLElement>('.office-stage');
            const scale = stage ? stage.getBoundingClientRect().width / stage.offsetWidth : 1;
            const t = Number(document.timeline.currentTime);
            track.frames++;
            for (const element of document.querySelectorAll<HTMLElement>('[data-testid^="office-actor-"]')) {
                const id = element.dataset.testid!;
                const box = element.getBoundingClientRect();
                const at = {x: box.x / scale, y: box.y / scale, t};
                const was = last.get(id);
                const from = first.get(id) ?? at;
                first.set(id, from);
                track.reach[id] = Math.max(track.reach[id] ?? 0, Math.hypot(at.x - from.x, at.y - from.y));
                if (was) {
                    const moved = Math.max(0, Math.hypot(at.x - was.x, at.y - was.y) - 1.5);
                    track.fastest = Math.max(track.fastest, (moved / Math.max(8, t - was.t)) * 1000);
                }
                last.set(id, at);
            }
            requestAnimationFrame(look);
        };
        look();
    });
    return () => page.evaluate(() => (window as unknown as {track: Track}).track);
}

function neverJumped(track: Track): void {
    expect(track.frames).toBeGreaterThan(30);
    expect(track.fastest).toBeLessThan(WALK_SPEED * 1.6);
}

test('three hires walk to each other, talk it through and walk home; the note is up at once', async ({page, api}) => {
    /* Given */
    await expect(actor(page, 'secretary')).toHaveAttribute('data-doing', 'desk');
    const seen = await follow(page);

    /* When */
    await api.emit('onWorkforceChanged', {...VIEW, huddles: [TALK], forYou: [NOTE], notesCount: 1});

    /* Then */
    await expect(page.getByRole('button', {name: 'The board: 1 notes for you'})).toBeVisible({timeout: 1_000});
    await expect(speech(page, 'correspondent')).toHaveText('When?', {timeout: 15_000});
    await expect(actor(page, 'secretary')).toHaveAttribute('data-doing', 'there');
    await expect(speech(page, 'secretary')).toHaveText('What is due?', {timeout: 15_000});
    await expect(speech(page, 'runner')).toHaveText('One chore.', {timeout: 5_000});
    await expect(speech(page, 'secretary')).toHaveText('Thursday.', {timeout: 5_000});
    for (const job of ['correspondent', 'secretary', 'runner'] as const) {
        await expect(actor(page, job)).toHaveAttribute('data-doing', 'desk', {timeout: 15_000});
    }
    const track = await seen();
    neverJumped(track);
    expect(Object.values(track.reach).every((px) => px > 100)).toBe(true);
    await expect(page.locator('.office-speech')).toHaveCount(0);
});

test('a break halfway sends them walking home, and only then do they sleep', async ({page, api}) => {
    /* Given */
    const seen = await follow(page);
    await api.emit('onWorkforceChanged', {...VIEW, huddles: [TALK]});
    await expect(actor(page, 'secretary')).toHaveAttribute('data-doing', 'walking');
    await page.waitForTimeout(1_500);

    /* When */
    await api.emit('onWorkforceChanged', {
        ...VIEW,
        huddles: [TALK],
        break: {on: true, reason: 'by-hand', until: null},
    });

    /* Then */
    await expect(page.getByTestId('office')).toHaveAttribute('data-break', 'on');
    await expect(actor(page, 'secretary')).toHaveAttribute('data-doing', 'walking');
    await expect(actor(page, 'secretary').locator('[data-face="awake"]')).toHaveCount(1);
    await expect(actor(page, 'secretary')).toHaveAttribute('data-doing', 'desk', {timeout: 10_000});
    await expect(actor(page, 'secretary').locator('[data-face="asleep"]')).toHaveCount(1);
    neverJumped(await seen());
});

test('called while walking a note to the board, she turns from where she is', async ({page, api}) => {
    /* Given */
    const seen = await follow(page);
    await api.emit('onWorkforceChanged', {...VIEW, forYou: [NOTE], notesCount: 1});
    await expect(actor(page, 'correspondent')).toHaveAttribute('data-errand', 'board');
    await page.waitForTimeout(1_200);

    /* When */
    await api.emit('onWorkforceChanged', {...VIEW, forYou: [NOTE], notesCount: 1, huddles: [TALK]});

    /* Then */
    await expect(actor(page, 'correspondent')).toHaveAttribute('data-errand', 'huddle');
    await expect(page.getByRole('button', {name: 'The board: 1 notes for you'})).toBeVisible();
    await expect(speech(page, 'correspondent')).toHaveText('When?', {timeout: 15_000});
    neverJumped(await seen());
});

test('a new hire is first seen at the door, and walks to its desk', async ({page, api}) => {
    /* Given */
    await api.emit('onWorkforceChanged', {...VIEW, workers: [PATTIE, PATSY]});
    await expect(actor(page, 'runner')).toHaveCount(0);
    const seen = await follow(page);

    /* When */
    await api.emit('onWorkforceChanged', VIEW);

    /* Then */
    await expect(actor(page, 'runner')).toHaveAttribute('data-doing', 'walking');
    await expect(page.getByText('Just hired')).toBeVisible();
    await expect(actor(page, 'runner')).toHaveAttribute('data-doing', 'desk', {timeout: 10_000});
    const track = await seen();
    neverJumped(track);
    expect(track.reach['office-actor-runner']).toBeGreaterThan(200);
});

test.describe('with reduced motion', () => {
    test.use({reducedMotion: 'reduce'});

    test('they fade to the huddle and back, and still say their lines', async ({page, api}) => {
        /* When */
        await api.emit('onWorkforceChanged', {...VIEW, huddles: [TALK]});

        /* Then */
        await expect(speech(page, 'correspondent')).toHaveText('When?', {timeout: 5_000});
        await expect(speech(page, 'runner')).toHaveText('One chore.', {timeout: 8_000});
        await expect(actor(page, 'correspondent')).toHaveAttribute('data-doing', 'desk', {timeout: 8_000});
    });
});

test('the note tells what they said', async ({page, api}) => {
    /* Given */
    await api.emit('onWorkforceChanged', {...VIEW, forYou: [NOTE], notesCount: 1});
    await page.locator('.office-board').click();

    /* When */
    await page.getByText('Talked it through with Patsy and Paz').click();

    /* Then */
    await expect(page.getByText('Paz to Patsy')).toBeVisible();
    await expect(page.getByText('One chore.')).toBeVisible();
});
