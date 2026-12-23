/** What the review page says, its keys, its queue, the acts' refusals and questions, and the code beside it. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    actProblem,
    actQuestion,
    canPrepare,
    nextStory,
    raiseAbout,
    raiseDraft,
    reviewKeyAction,
    stillAsked,
    storyQueue,
    storyVersion,
    strayRaises,
    withAgreed,
    withRaise,
    withoutRaise,
} from '../src/domain/workforce/review-view';
import {hunksAt, pickLine, plainLines, reviewFileDiff, stepLine} from '../src/domain/workforce/review-code';
import {boardKeyAction, boardKeys, noteActions} from '../src/domain/workforce/board';
import {EMPTY_REVIEW_STATE} from '../src/domain/workforce/review-page';
import {
    COLLEAGUE,
    EXTERNAL,
    FILES,
    NOTES,
    OWN,
    STORY,
    SYNC_TEXT,
    UNPREPARED,
    pageView,
    storyNote,
} from '../component/support/review';
import type {Raise} from '../src/domain/workforce/review-page';

const raise: Raise = {id: 'r1', about: 'd1', anchor: null, body: 'Drop it.', headSha: OWN.headSha};
const page = {inField: false, asking: false, panel: false};

// ── Keys and the queue ──

test('Esc puts away one thing at a time and then goes back to the whiteboard', () => {
    /* Given */
    const places = [
        {inField: true, asking: true, panel: true},
        {...page, asking: true, panel: true},
        {...page, panel: true},
        page,
    ];
    /* When */
    const did = places.map((place) => reviewKeyAction('Escape', place)?.kind);
    /* Then */
    assert.deepEqual(did, ['leave-field', 'close-asking', 'close-panel', 'back']);
});

test('J and K step, but are only letters in a field', () => {
    /* When */
    const steps = ['j', 'k'].map((key) => reviewKeyAction(key, page));
    const typed = ['j', 'k'].map((key) => reviewKeyAction(key, {...page, inField: true}));
    /* Then */
    assert.deepEqual(steps, [
        {kind: 'step', step: 1},
        {kind: 'step', step: -1},
    ]);
    assert.deepEqual(typed, [null, null]);
    assert.equal(reviewKeyAction('l', page), null);
});

test('the queue is the stories on the whiteboard, and stops at its ends', () => {
    /* Given */
    const reply = {...NOTES[0]!, id: 'reply', draft: {text: 'Hi'}};
    const queue = storyQueue([NOTES[0]!, reply, NOTES[1]!]);
    /* When */
    const steps = [
        nextStory(queue, 'own', 1),
        nextStory(queue, 'own', -1),
        nextStory(queue, 'colleague', 1),
        nextStory(queue, 'gone', 1),
    ];
    /* Then */
    assert.deepEqual(queue, ['own', 'colleague']);
    assert.deepEqual(steps, ['colleague', null, null, 'own']);
});

test('on the board a story opens, lands when it is yours, prepares when it is not, and has no yes, change or no', () => {
    /* Given */
    const keys = ['o', 'Enter', 'l', 'p', 'd', 'y', 'c', 'n', 't'];
    const did = (draft: typeof OWN) => keys.map((key) => boardKeyAction(key, storyNote('x', draft))?.kind ?? null);
    /* When / Then */
    assert.equal(noteActions(storyNote('x', OWN)), 'story');
    assert.deepEqual(did(OWN), ['openReview', 'openReview', 'land', null, 'dismiss', null, null, null, null]);
    assert.deepEqual(did(UNPREPARED), ['openReview', 'openReview', null, 'prepare', 'dismiss', null, null, null, null]);
    assert.deepEqual(
        [OWN, COLLEAGUE, UNPREPARED].map((draft) =>
            boardKeys(storyNote('x', draft))
                .map(([key]) => key)
                .join(''),
        ),
        ['OLSD', 'OSD', 'OPSD'],
    );
});

test('an external author is never offered Prepare it', () => {
    /* When / Then */
    assert.equal(canPrepare(UNPREPARED), true);
    assert.equal(canPrepare(EXTERNAL), false);
    assert.equal(canPrepare(OWN), false);
});

// ── Raises ──

test('a raise is kept once by its id, found by what it is about on this head only, and taken back', () => {
    /* When */
    const twice = withRaise(withRaise(EMPTY_REVIEW_STATE, raise), {...raise, body: 'Keep it.'});
    /* Then */
    assert.deepEqual(
        twice.raises.map((entry) => entry.body),
        ['Keep it.'],
    );
    assert.equal(raiseAbout(twice, OWN.headSha, 'd1')?.id, 'r1');
    assert.equal(raiseAbout(twice, 'newer', 'd1'), null);
    assert.deepEqual(withoutRaise(twice, 'r1').raises, []);
});

test('a raise starts from the finding and its fix, or the decision itself', () => {
    /* When / Then */
    assert.match(raiseDraft(STORY.findings[0]!), /^Two calls.*\n\nAdd a unique index/s);
    assert.equal(raiseDraft(STORY.decisions[0]!), 'Should the nightly sync stay?');
});

// ── Acts ──

test('landing asks about open decisions and nothing once they are answered, and never goes past newer commits', () => {
    /* Given */
    const open = pageView('own', OWN);
    const settled = withAgreed(withRaise(EMPTY_REVIEW_STATE, raise), OWN.headSha, 'd2', true);
    /* When */
    const questions = [actQuestion({kind: 'land'}, open), actQuestion({kind: 'land'}, {...open, state: settled})];
    /* Then */
    assert.deepEqual(questions, ['2 decisions still open. Land anyway?', null]);
    assert.equal(actProblem({kind: 'land'}, open), null);
    assert.match(actProblem({kind: 'land'}, {...open, newerHead: 'ffee'})!, /newer commits/);
});

test('a yes counts only for the act, the story and the words it was asked about', () => {
    /* Given */
    const view = pageView('own', OWN);
    const send = {kind: 'send', extra: 'Hi.'} as const;
    const asked = {act: send, story: storyVersion(OWN), text: actQuestion(send, view)!};
    const pushed = {...view, note: {...OWN, headSha: 'newer'}};
    const again = {...view, note: {...OWN, story: {...STORY, decisions: STORY.decisions.slice(0, 1)}}};
    const answered = {...view, state: withAgreed(EMPTY_REVIEW_STATE, OWN.headSha, 'd1', true)};
    /* When / Then */
    assert.equal(stillAsked(asked, send, view), true);
    assert.equal(stillAsked(asked, {...send, extra: 'Hi!'}, view), false);
    for (const now of [pushed, again, answered, null]) assert.equal(stillAsked(asked, send, now), false);
});

test('a comment being written shows only with its own question, lines and commit; elsewhere it stands apart', () => {
    /* Given */
    const anchor = {path: 'a.php', startLine: 3, endLine: 4};
    const lines = {...raise, id: 'r2', about: null, anchor};
    const at = {note: OWN, state: EMPTY_REVIEW_STATE, picked: anchor, box: false};
    const placed = (entry: Raise, now = at) => strayRaises([entry], now).map(({place}) => place);
    /* When / Then */
    assert.deepEqual(placed(raise), []);
    assert.deepEqual(placed({...raise, about: 'gone'}), [null]);
    assert.deepEqual(placed({...raise, headSha: 'older'}), [null]);
    assert.deepEqual(placed(lines), []);
    assert.deepEqual(placed(lines, {...at, picked: {...anchor, endLine: 5}}), ['lines']);
    assert.deepEqual(placed({...lines, headSha: 'older'}), [null]);
    const kept = {...at, state: withRaise(EMPTY_REVIEW_STATE, {...lines, headSha: 'older'})};
    assert.deepEqual(placed({...lines, headSha: 'older'}, kept), ['box']);
    assert.deepEqual(placed({...lines, headSha: 'older'}, {...kept, box: true}), []);
});

test('the arrows pick the next line shown, and with shift add it', () => {
    /* Given */
    const shown = plainLines('a.php', '1\n2\n3\n4');
    const two = {startLine: 2, endLine: 3};
    /* When / Then */
    assert.deepEqual(stepLine(shown, null, 1, false), {startLine: 1, endLine: 1});
    assert.deepEqual(stepLine(shown, null, -1, true), {startLine: 4, endLine: 4});
    assert.deepEqual(stepLine(shown, two, 1, false), {startLine: 4, endLine: 4});
    assert.deepEqual(stepLine(shown, two, -1, true), {startLine: 1, endLine: 3});
    assert.deepEqual(stepLine(shown, {startLine: 4, endLine: 4}, 1, false), {startLine: 4, endLine: 4});
});

test('a review needs something to say unless it approves, and is never posted past newer commits or an unanswered one', () => {
    /* Given */
    const view = pageView('colleague', COLLEAGUE);
    const post = (verdict: 'COMMENT' | 'REQUEST_CHANGES' | 'APPROVE', body = '') =>
        ({kind: 'post', verdict, body}) as const;
    /* When / Then */
    assert.notEqual(actProblem(post('COMMENT'), view), null);
    assert.notEqual(actProblem(post('REQUEST_CHANGES'), view), null);
    assert.equal(actProblem(post('APPROVE'), view), null);
    assert.equal(actProblem(post('COMMENT', 'Nice.'), view), null);
    assert.match(actProblem(post('APPROVE'), {...view, newerHead: 'ffee'})!, /newer commits/);
    const unconfirmed = {...view.state, unconfirmedPost: {headSha: 'x', at: 0}};
    assert.match(actProblem(post('APPROVE'), {...view, state: unconfirmed})!, /last review arrived/);
    assert.notEqual(actProblem({kind: 'send', extra: ' '}, view), null);
    assert.equal(actProblem({kind: 'send', extra: 'Rename it.'}, view), null);
});

// ── The code beside it ──

test("GitHub's patch is read into numbered hunks, and an anchor finds the ones that show it", () => {
    /* When */
    const diff = reviewFileDiff(FILES[1]!);
    /* Then */
    assert.equal(diff.path, 'app/Services/OrderSync.php');
    assert.equal(diff.hunks[0]!.lines.length, 17);
    assert.equal(hunksAt(diff, {startLine: 17, endLine: 24}).length, 1);
    assert.equal(hunksAt(diff, {startLine: 1, endLine: 5}).length, 0);
    assert.deepEqual(reviewFileDiff(FILES[0]!).hunks, []);
});

test('lines are shown with a few around them, kept inside the file', () => {
    /* When */
    const some = plainLines('a.php', SYNC_TEXT, {startLine: 2, endLine: 3});
    const all = plainLines('a.php', SYNC_TEXT);
    /* Then */
    const numbers = some.hunks[0]!.lines.map((line) => line.newLine);
    assert.deepEqual([numbers[0], numbers.at(-1)], [1, 7]);
    assert.equal(all.hunks[0]!.lines.length, 26);
    assert.deepEqual(plainLines('a.php', '').hunks, []);
});

test('a click picks a line, and with shift stretches to it either way', () => {
    /* When */
    const one = pickLine({startLine: 3, endLine: 9}, 5, false);
    const up = pickLine(one, 2, true);
    const down = pickLine(up, 8, true);
    /* Then */
    assert.deepEqual(
        [one, up, down],
        [
            {startLine: 5, endLine: 5},
            {startLine: 2, endLine: 5},
            {startLine: 2, endLine: 8},
        ],
    );
});
