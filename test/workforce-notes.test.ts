/** A note's life (#568): putting up, Yes, Change, No because, Take over, Dismiss, stale, Done today. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    NO_LONGER_NEEDED,
    canSend,
    changed,
    dismissed,
    doneToday,
    dropped,
    notesForYou,
    placeNote,
    redrafted,
    sent,
    snoozed,
    snoozedNotes,
    startOfDay,
    takenOver,
    wentStale,
} from '../src/domain/workforce/notes';
import type {Note, NoteInput, NoteResult} from '../src/domain/workforce/notes';

/** 20 December 2026, 10:00 local time. */
const MORNING = new Date(2026, 11, 20, 10, 0).getTime();
const MINUTE = 60_000;

function input(extra: Partial<NoteInput> = {}): NoteInput {
    return {
        worker: 'reviewer',
        kind: 'prepared',
        title: 'Review #12',
        detail: 'Two comments',
        draft: {verdict: 'comment', comments: ['Rename this']},
        source: {key: 'pr:owner/repo#12', version: 'oid-1'},
        sessionId: 's1',
        ...extra,
    };
}

function put(extra: Partial<NoteInput> = {}, at = MORNING, id = 'n1'): Note {
    return placeNote([], input(extra), id, at).note;
}

function ok(result: NoteResult): Note {
    if ('error' in result) assert.fail(result.error);
    return result.note;
}

// ── Putting up ──

test('a note about something new goes up for you', () => {
    /* When */
    const placed = placeNote([], input(), 'n1', MORNING);

    /* Then */
    assert.equal(placed.kind, 'new');
    assert.equal(placed.note.id, 'n1');
    assert.equal(placed.note.state, 'for-you');
    assert.equal(placed.note.outcome, null);
    assert.equal(placed.note.createdAt, MORNING);
    assert.deepEqual(placed.note.changes, []);
});

test('a note about a source already for you updates that note in its place', () => {
    /* Given */
    const first = put();

    /* When */
    const placed = placeNote(
        [first],
        input({title: 'Review #12 again', source: {key: 'pr:owner/repo#12', version: 'oid-2'}}),
        'n2',
        MORNING + MINUTE,
    );

    /* Then */
    assert.equal(placed.kind, 'updated');
    assert.equal(placed.note.id, 'n1');
    assert.equal(placed.note.title, 'Review #12 again');
    assert.equal(placed.note.createdAt, MORNING);
});

test('the same source at the same version, answered already, does not go up again', () => {
    /* Given */
    const answered = ok(dropped(put(), 'not mine', MORNING + MINUTE));

    /* When */
    const placed = placeNote([answered], input(), 'n2', MORNING + 2 * MINUTE);

    /* Then */
    assert.equal(placed.kind, 'unchanged');
    assert.equal(placed.note, answered);
});

test('a note that went stale comes back at the same version only for a job that asks for it, a dropped one never', () => {
    /* Given */
    const stale = ok(wentStale(put(), MORNING + MINUTE));
    const no = ok(dropped(put(), 'not mine', MORNING + MINUTE));
    const at = MORNING + 2 * MINUTE;

    /* When */
    const back = placeNote([stale], input({afterStale: true}), 'n2', at);
    const refused = placeNote([no], input({afterStale: true}), 'n2', at);
    // Pattie, Patsy, Paz: nothing of theirs asks for it.
    const others = (['correspondent', 'secretary', 'runner'] as const).flatMap((worker) =>
        [stale, no].map((note) => placeNote([{...note, worker}], input({worker}), 'n2', at).kind),
    );

    /* Then */
    assert.deepEqual([back.kind, back.note.id, back.note.state], ['new', 'n2', 'for-you']);
    assert.equal('afterStale' in back.note, false);
    assert.equal(refused.kind, 'unchanged');
    assert.deepEqual(others, Array(6).fill('unchanged'));
});

test('the same source after it moved on goes up as a new note', () => {
    /* Given */
    const answered = ok(sent(put(), null, MORNING + MINUTE));

    /* When */
    const placed = placeNote(
        [answered],
        input({source: {key: 'pr:owner/repo#12', version: 'oid-2'}}),
        'n2',
        MORNING + 2 * MINUTE,
    );

    /* Then */
    assert.equal(placed.kind, 'new');
    assert.equal(placed.note.id, 'n2');
});

test('a dismissed Needs you note comes back when its source changes, and not before', () => {
    /* Given */
    const stuck = put({kind: 'needs-you', worker: 'merge', source: {key: 'pr:owner/repo#3', version: 'a'}});
    const away = ok(dismissed(stuck, MORNING + MINUTE));

    /* When */
    const same = placeNote(
        [away],
        input({kind: 'needs-you', worker: 'merge', source: {key: 'pr:owner/repo#3', version: 'a'}}),
        'n2',
        MORNING + 2 * MINUTE,
    );
    const moved = placeNote(
        [away],
        input({kind: 'needs-you', worker: 'merge', source: {key: 'pr:owner/repo#3', version: 'b'}}),
        'n2',
        MORNING + 2 * MINUTE,
    );

    /* Then */
    assert.equal(same.kind, 'unchanged');
    assert.equal(moved.kind, 'updated');
    assert.equal(moved.note.id, stuck.id);
    assert.equal(moved.note.state, 'for-you');
    assert.equal(moved.note.outcome, null);
    assert.equal(moved.note.answeredAt, null);
});

test("another worker's note about the same source is its own", () => {
    /* Given */
    const first = put();

    /* When */
    const placed = placeNote([first], input({worker: 'runner'}), 'n2', MORNING);

    /* Then */
    assert.equal(placed.kind, 'new');
});

// ── Answering ──

test('Yes sent: done with the link, the draft as it was', () => {
    /* Given */
    const note = put();

    /* When */
    const done = ok(sent(note, 'https://github.com/owner/repo/pull/12#review', MORNING + MINUTE));

    /* Then */
    assert.equal(done.state, 'done');
    assert.equal(done.outcome, 'sent');
    assert.equal(done.sentLink, 'https://github.com/owner/repo/pull/12#review');
    assert.equal(done.answeredAt, MORNING + MINUTE);
    assert.equal(done.draft, note.draft);
});

test('a Needs you note has nothing to send', () => {
    /* Given */
    const note = put({kind: 'needs-you'});

    /* When */
    const result = sent(note, null, MORNING);

    /* Then */
    assert.ok('error' in result);
    assert.match(canSend(note) ?? '', /nothing to send/);
});

test('Change keeps the note for you with the instruction, until it is redrafted', () => {
    /* Given */
    const note = put();

    /* When */
    const asked = ok(changed(note, '  Be kinder  ', MORNING + MINUTE));
    const back = ok(redrafted(asked, {verdict: 'comment', comments: ['Maybe rename this?']}, 'One comment'));

    /* Then */
    assert.equal(asked.state, 'for-you');
    assert.equal(asked.redrafting, true);
    assert.deepEqual(asked.changes, [{instruction: 'Be kinder', at: MORNING + MINUTE}]);
    assert.match(canSend(asked) ?? '', /redrafted/);
    assert.equal(back.id, note.id);
    assert.equal(back.redrafting, false);
    assert.deepEqual(back.draft, {verdict: 'comment', comments: ['Maybe rename this?']});
    assert.equal(back.detail, 'One comment');
    assert.equal(canSend(back), null);
});

test('Change needs words', () => {
    /* When */
    const result = changed(put(), '   ', MORNING);

    /* Then */
    assert.deepEqual(result, {error: 'Say what to change.'});
});

test('No, because drops the note with the reason', () => {
    /* When */
    const done = ok(dropped(put(), ' Not my area ', MORNING + MINUTE));

    /* Then */
    assert.equal(done.state, 'done');
    assert.equal(done.outcome, 'dropped');
    assert.equal(done.reason, 'Not my area');
});

test('Take over ends the note', () => {
    /* When */
    const done = ok(takenOver(put(), MORNING + MINUTE));

    /* Then */
    assert.equal(done.outcome, 'taken-over');
    assert.equal(done.sessionId, 's1');
});

test('a prepared or a Needs you note can be dismissed, an answered one cannot', () => {
    /* Given */
    const answered = ok(dismissed(put(), MORNING));

    /* When */
    const prepared = ok(dismissed(put(), MORNING));
    const stuck = ok(dismissed(put({kind: 'needs-you'}), MORNING));
    const again = dismissed(answered, MORNING + MINUTE);

    /* Then */
    assert.equal(prepared.outcome, 'dismissed');
    assert.equal(stuck.outcome, 'dismissed');
    assert.ok('error' in again);
});

test('a dismissed prepared note is not put up again at the same version', () => {
    /* Given */
    const away = ok(dismissed(put({source: {key: 'pr:owner/repo#4', version: 'a'}}), MORNING));

    /* When */
    const same = placeNote([away], input({source: {key: 'pr:owner/repo#4', version: 'a'}}), 'n2', MORNING + MINUTE);

    /* Then */
    assert.equal(same.kind, 'unchanged');
});

test('a stale note is done as no longer needed', () => {
    /* When */
    const done = ok(wentStale(put(), MORNING + MINUTE));

    /* Then */
    assert.equal(done.outcome, 'stale');
    assert.equal(done.reason, NO_LONGER_NEEDED);
});

test('an answered note answers nothing more', () => {
    /* Given */
    const done = ok(dropped(put(), 'no', MORNING));

    /* When */
    const results = [
        sent(done, null, MORNING),
        changed(done, 'x', MORNING),
        dropped(done, 'x', MORNING),
        takenOver(done, MORNING),
        wentStale(done, MORNING),
    ];

    /* Then */
    for (const result of results) assert.deepEqual(result, {error: 'That note was answered already.'});
});

// ── The board ──

test('notes for you are the unanswered ones, newest first', () => {
    /* Given */
    const older = put({source: {key: 'a', version: null}}, MORNING, 'older');
    const newer = put({source: {key: 'b', version: null}}, MORNING + MINUTE, 'newer');
    const answered = ok(dropped(put({source: {key: 'c', version: null}}, MORNING, 'answered'), 'no', MORNING));

    /* When */
    const ids = notesForYou([older, answered, newer], MORNING).map((note) => note.id);

    /* Then */
    assert.deepEqual(ids, ['newer', 'older']);
});

test('Done today holds what was answered since midnight, newest first', () => {
    /* Given */
    const yesterday = ok(sent(put({}, MORNING, 'yesterday'), null, new Date(2026, 11, 19, 23, 59).getTime()));
    const early = ok(sent(put({}, MORNING, 'early'), null, new Date(2026, 11, 20, 0, 1).getTime()));
    const later = ok(dropped(put({}, MORNING, 'later'), 'no', MORNING));
    const open = put({}, MORNING, 'open');

    /* When */
    const ids = doneToday([yesterday, early, later, open], MORNING + MINUTE).map((note) => note.id);

    /* Then */
    assert.deepEqual(ids, ['later', 'early']);
});

test('Done today clears at the first look after midnight', () => {
    /* Given */
    const lateNight = new Date(2026, 11, 20, 23, 50).getTime();
    const done = ok(sent(put(), 'link', lateNight));

    /* When */
    const before = doneToday([done], new Date(2026, 11, 20, 23, 59).getTime());
    const after = doneToday([done], new Date(2026, 11, 21, 0, 0).getTime());

    /* Then */
    assert.equal(before.length, 1);
    assert.equal(after.length, 0);
    assert.equal(startOfDay(lateNight), new Date(2026, 11, 20).getTime());
});

// ── Snooze ──

const AFTERNOON = new Date(2026, 11, 20, 15, 0);

test('a snoozed note is away until its time, then for you again in its old place', () => {
    /* Given */
    const note = ok(snoozed(put(), AFTERNOON.toISOString()));
    const newer = put({source: {key: 'pr:owner/repo#13', version: 'a'}}, MORNING + MINUTE, 'n2');

    /* When */
    const before = [notesForYou([note, newer], MORNING), snoozedNotes([note, newer], MORNING)];
    const after = [notesForYou([note, newer], AFTERNOON.getTime()), snoozedNotes([note, newer], AFTERNOON.getTime())];

    /* Then */
    const ids = (lists: Note[][]) => lists.map((list) => list.map((entry) => entry.id));
    assert.deepEqual(ids(before), [['n2'], ['n1']]);
    assert.deepEqual(ids(after), [['n2', 'n1'], []]);
});

test('Wake brings a snoozed note back at once', () => {
    /* When */
    const note = ok(snoozed(ok(snoozed(put(), AFTERNOON.toISOString())), null));

    /* Then */
    assert.deepEqual(notesForYou([note], MORNING), [note]);
});

test('a snoozed note stays snoozed when its worker brings it up to date, and answering it ends the snooze', () => {
    /* Given */
    const note = ok(snoozed(put(), AFTERNOON.toISOString()));

    /* When */
    const updated = placeNote([note], input({source: {key: 'pr:owner/repo#12', version: 'oid-2'}}), 'x', MORNING);
    const ended = ok(dropped(updated.note, '', MORNING));

    /* Then */
    assert.equal(updated.kind, 'updated');
    assert.equal(updated.note.snoozedUntil, AFTERNOON.toISOString());
    assert.equal(ended.snoozedUntil, null);
});

test('an answered note cannot be snoozed', () => {
    /* When */
    const result = snoozed(ok(dismissed(put(), MORNING)), AFTERNOON.toISOString());

    /* Then */
    assert.ok('error' in result);
});
