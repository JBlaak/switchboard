/** The board (#573): Yes labels, Done today lines, memory changes, the break's wording, Tonight and the keys. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    boardKeyAction,
    breakExplanation,
    breakLine,
    canChange,
    diffRows,
    keptChoice,
    memoryCause,
    noteActions,
    noteYesLabel,
    notesLine,
    stepNote,
    toRemember,
    tonightRuns,
    yesLabel,
} from '../src/domain/workforce/board';
import {placeNote} from '../src/domain/workforce/notes';
import type {Note, NoteInput} from '../src/domain/workforce/notes';

/** 20 December 2026, 10:00 local time. */
const MORNING = new Date(2026, 11, 20, 10, 0).getTime();
const HOUR = 3_600_000;

function note(extra: Partial<Note> = {}, input: Partial<NoteInput> = {}): Note {
    const placed = placeNote(
        [],
        {
            worker: 'reviewer',
            kind: 'prepared',
            title: 'Review ready for #12',
            detail: 'Two comments',
            draft: {},
            source: {key: 'pr:owner/repo#12', version: 'a'},
            sessionId: 's1',
            ...input,
        },
        'n1',
        MORNING,
    ).note;
    return {...placed, ...extra};
}

// ── Labels ──

test('Yes says what each new job sends, and plain Yes for the managers', () => {
    /* When */
    const labels = (['reviewer', 'correspondent', 'secretary', 'runner', 'bug'] as const).map(yesLabel);

    /* Then */
    assert.deepEqual(labels, ['Post review', 'Send reply', 'Send response', 'Start', 'Yes']);
});

test('a note is answered by its kind: prepared, Needs you, or a memory tidy-up', () => {
    /* Given */
    const prepared = note();
    const stuck = note({kind: 'needs-you'});
    const tidy = note({source: {key: 'memory:reviewer/general.md', version: null}});

    /* When */
    const kinds = [prepared, stuck, tidy].map(noteActions);

    /* Then */
    assert.deepEqual(kinds, ['prepared', 'needs-you', 'memory']);
});

test('notes answered today with a memory change waiting are still for you to answer', () => {
    /* Given */
    const diff = {file: 'general.md', diff: '+ No string comments'};
    const waiting = note({state: 'done', outcome: 'dropped', memoryDiff: diff});
    const answered = note({state: 'done', outcome: 'sent'});

    /* When */
    const remember = toRemember([waiting, answered]);

    /* Then */
    assert.deepEqual(remember, [waiting]);
    assert.equal(memoryCause(waiting), 'from your No, because…');
    assert.equal(memoryCause(note({state: 'done', outcome: 'taken-over'})), 'from your Take over');
    assert.equal(memoryCause(note({changes: [{instruction: 'shorter', at: MORNING}]})), 'from your Change');
});

test('a memory diff is drawn as added, removed, context and header lines', () => {
    /* When */
    const rows = diffRows('--- a/general.md\n+++ b/general.md\n@@ -1,1 +1,2 @@\n ## How\n-old\n+new\n');

    /* Then */
    assert.deepEqual(
        rows.map((row) => row.tone),
        ['meta', 'meta', 'meta', 'context', 'remove', 'add'],
    );
});

// ── The break and the counts ──

test('the sidebar line says why the break: on battery, or until when', () => {
    /* Given */
    const until = new Date(2026, 11, 21, 8, 0).getTime();

    /* When */
    const battery = breakLine({on: true, reason: 'battery', until: null});
    const byHand = breakLine({on: true, reason: 'by-hand', until});
    const none = breakLine({on: false, reason: null, until: null});

    /* Then */
    assert.equal(battery, 'On a break · on battery');
    assert.equal(byHand, 'On a break · until 08:00');
    assert.equal(none, null);
    assert.match(breakExplanation({on: true, reason: 'battery', until: null}), /plug in/);
    assert.match(breakExplanation({on: true, reason: 'by-hand', until}), /08:00/);
});

test('the count reads as notes for you', () => {
    /* When */
    const lines = [0, 1, 3].map(notesLine);

    /* Then */
    assert.deepEqual(lines, ['Nothing for you', '1 note for you', '3 notes for you']);
});

// ── Tonight ──

test("Tonight lists the schedules on and due in tonight's window, soonest first", () => {
    /* Given */
    const window = {start: MORNING + 12 * HOUR, end: MORNING + 22 * HOUR};
    const schedule = (key: string, at: number | null, enabled = true) => ({
        key,
        nextRunAt: at,
        settings: {name: key, enabled},
    });

    /* When */
    const runs = tonightRuns(
        [
            schedule('tests', MORNING + 18 * HOUR),
            schedule('sweep', MORNING + 17 * HOUR),
            schedule('paused', MORNING + 17 * HOUR, false),
            schedule('tomorrow', MORNING + 30 * HOUR),
            schedule('never', null),
        ],
        window,
        MORNING,
    );

    /* Then */
    assert.deepEqual(
        runs.map((run) => run.name),
        ['sweep', 'tests'],
    );
});

// ── Keys ──

test('on a prepared note Y, C, N, T and D answer it, and Y waits while it is redrafted', () => {
    /* Given */
    const prepared = note();

    /* When */
    const actions = ['y', 'c', 'n', 't', 'd'].map((key) => boardKeyAction(key, prepared)?.kind ?? null);
    const redrafting = boardKeyAction('y', note({redrafting: true}));

    /* Then */
    assert.deepEqual(actions, ['yes', 'change', 'no', 'takeOver', 'dismiss']);
    assert.equal(redrafting, null);
});

test("Pattie's archive suggestion says Archive and has no Change", () => {
    /* Given */
    const draft = {action: 'archive', threadId: 'thread-1', latest: 'message-1'};
    const archive = note({worker: 'correspondent', draft});
    const reply = note({worker: 'correspondent', draft: {service: 'slack', channel: 'C1', text: 'Hi'}});

    /* When */
    const labels = [archive, reply].map(noteYesLabel);
    const keys = ['y', 'c', 'n'].map((key) => boardKeyAction(key, archive)?.kind ?? null);

    /* Then */
    assert.deepEqual(labels, ['Archive', 'Send reply']);
    assert.deepEqual([archive, reply].map(canChange), [false, true]);
    assert.deepEqual(keys, ['yes', null, 'no']);
});

test('on a Needs you note O opens its session, T takes over and D dismisses; a memory note takes no keys', () => {
    /* Given */
    const stuck = note({kind: 'needs-you'});
    const tidy = note({source: {key: 'memory:reviewer/general.md', version: null}});

    /* When */
    const actions = ['o', 't', 'd', 'y'].map((key) => boardKeyAction(key, stuck)?.kind ?? null);
    const memory = ['y', 't'].map((key) => boardKeyAction(key, tidy));

    /* Then */
    assert.deepEqual(actions, ['open', 'takeOver', 'dismiss', null]);
    assert.deepEqual(memory, [null, null]);
    assert.equal(boardKeyAction('o', note({kind: 'needs-you', sessionId: null})), null);
});

test('J and K step through the notes and stop at the ends', () => {
    /* Given */
    const ids = ['a', 'b', 'c'];

    /* When */
    const first = stepNote(ids, null, 1);
    const next = stepNote(ids, 'a', 1);
    const end = stepNote(ids, 'c', 1);
    const back = stepNote(ids, 'a', -1);

    /* Then */
    assert.deepEqual([first, next, end, back], ['a', 'b', 'c', 'a']);
    assert.equal(stepNote([], null, 1), null);
    assert.deepEqual(boardKeyAction('j', null), {kind: 'step', step: 1});
});

test('1 and 2 switch the view, with or without a note chosen', () => {
    /* When */
    const actions = [boardKeyAction('1', null), boardKeyAction('2', note())];

    /* Then */
    assert.deepEqual(actions, [
        {kind: 'view', view: 'for-you'},
        {kind: 'view', view: 'done'},
    ]);
});

test('after an answer the next note opens, or the one before at the end', () => {
    /* Given */
    const before = ['a', 'b', 'c'];

    /* When */
    const kept = keptChoice(before, ['new', 'a', 'b', 'c'], 'a');
    const next = keptChoice(before, ['a', 'c'], 'b');
    const last = keptChoice(before, ['a', 'b'], 'c');
    const none = keptChoice(before, [], 'a');
    const first = keptChoice([], ['a', 'b'], null);

    /* Then */
    assert.deepEqual([kept, next, last, none, first], ['a', 'c', 'b', null, 'a']);
});

test('S snoozes a note of any kind, but not a memory change', () => {
    /* Given */
    const tidy = note({source: {key: 'memory:reviewer/general.md', version: null}});

    /* When */
    const actions = [note(), note({kind: 'needs-you'}), tidy].map((entry) => boardKeyAction('s', entry)?.kind ?? null);

    /* Then */
    assert.deepEqual(actions, ['snooze', 'snooze', null]);
});
