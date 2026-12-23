/** The review page's state: the acts under their Undo, what was typed, and acts a closed window left. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    EMPTY_DRAFT,
    actFor,
    chosenVerdict,
    initialReviewState,
    reviewReducer,
} from '../src/renderer/state/review-slice';
import type {ReviewSliceState, StartedAct} from '../src/renderer/state/review-slice';
import type {RendererEvent} from '../src/renderer/state/events';

const POST: StartedAct = {
    id: 'a1',
    noteId: 'n1',
    where: 'shop #42',
    headSha: 'abc',
    act: {kind: 'post', verdict: 'COMMENT', body: 'Nice.'},
    text: 'Commenting on shop #42',
};

function run(...events: RendererEvent[]): ReviewSliceState {
    return events.reduce((state, event) => reviewReducer(Object.freeze(state), event), initialReviewState);
}

const typed: RendererEvent = {type: 'reviewDraftChanged', noteId: 'n1', draft: {body: 'Nice.'}};

test('one act waits per PR, and another PR has its own', () => {
    /* When */
    const state = run(
        {type: 'reviewActStarted', act: POST},
        {type: 'reviewActStarted', act: {...POST, id: 'a2'}},
        {type: 'reviewActStarted', act: {...POST, id: 'a3', noteId: 'n2'}},
    );
    /* Then */
    assert.deepEqual(
        state.acts.map((act) => act.id),
        ['a1', 'a3'],
    );
});

test('Undo takes an act back while it waits, not once it is with main', () => {
    /* When */
    const undone = run({type: 'reviewActStarted', act: POST}, {type: 'reviewActUndone', id: 'a1'});
    const late = run(
        {type: 'reviewActStarted', act: POST},
        {type: 'reviewActSending', id: 'a1'},
        {type: 'reviewActUndone', id: 'a1'},
    );
    /* Then */
    assert.equal(actFor(undone, 'n1'), null);
    assert.equal(actFor(late, 'n1')?.phase, 'sending');
});

test('what was typed goes once it went through, and stays when it did not', () => {
    /* When */
    const [through, not] = [null, 'GitHub said no.'].map((error) =>
        run(typed, {type: 'reviewActStarted', act: POST}, {type: 'reviewActFinished', id: 'a1', error}),
    );
    /* Then */
    assert.deepEqual(through!.drafts.n1, EMPTY_DRAFT);
    assert.equal(through!.notices[0]!.text, 'Review posted on shop #42');
    assert.equal(not!.drafts.n1!.body, 'Nice.');
    assert.equal(not!.notices[0]!.text, 'shop #42 was not posted: GitHub said no.');
});

test('an act the window closed on is told and not done, its text back and its verdict not', () => {
    /* When */
    const state = run({type: 'reviewActsLost', acts: [POST]});
    /* Then */
    assert.deepEqual(state.acts, []);
    assert.equal(state.notices[0]!.tone, 'failed');
    assert.deepEqual(state.drafts.n1, {...EMPTY_DRAFT, body: 'Nice.'});
});

test('a verdict counts only on the commit it was chosen on', () => {
    /* Given */
    const draft = {...EMPTY_DRAFT, verdict: {headSha: 'abc', choice: 'APPROVE' as const}};
    /* When / Then */
    assert.equal(chosenVerdict(EMPTY_DRAFT, 'abc'), null);
    assert.equal(chosenVerdict(draft, 'abc'), 'APPROVE');
    assert.equal(chosenVerdict(draft, 'def'), null);
});

test('a raise being written is kept until it is raised or cancelled, and longer when more was typed meanwhile', () => {
    /* Given */
    const raise = {id: 'r1', about: 'd1', anchor: null, body: 'Drop', headSha: 'abc'};
    const typed: RendererEvent = {type: 'reviewRaiseTyped', noteId: 'n1', raise};
    const more: RendererEvent = {type: 'reviewRaiseTyped', noteId: 'n1', raise: {...raise, body: 'Drop it.'}};
    const kept: RendererEvent = {type: 'reviewRaiseClosed', noteId: 'n1', id: 'r1', kept: 'Drop'};
    /* When / Then */
    assert.deepEqual(run(typed, more).writing.n1, [{...raise, body: 'Drop it.'}]);
    assert.deepEqual(run(typed, kept).writing.n1, []);
    assert.equal(run(typed, more, kept).writing.n1!.length, 1);
    assert.deepEqual(run(typed, more, {...kept, kept: null}).writing.n1, []);
});

test('instructions for a Fix stay until its session runs, and are not lost to another act', () => {
    /* Given */
    const fix: RendererEvent = {type: 'reviewDraftChanged', noteId: 'n1', draft: {fix: 'Rename it.'}};
    const started: RendererEvent = {type: 'reviewFixStarted', noteId: 'n1'};
    const ended = (error: string | null): RendererEvent => ({
        type: 'reviewFixEnded',
        id: 'f1',
        noteId: 'n1',
        where: 'shop #42',
        error,
    });

    /* When */
    const failed = run(fix, started, ended('its branch is in a fork.'));
    const runs = run(fix, started, ended(null));
    const posted = run(fix, {type: 'reviewActStarted', act: POST}, {type: 'reviewActFinished', id: 'a1', error: null});

    /* Then */
    assert.deepEqual(run(fix, started, started).fixing, ['n1']);
    assert.deepEqual([failed.fixing, failed.drafts.n1!.fix], [[], 'Rename it.']);
    assert.equal(failed.notices[0]!.text, 'No session was started for shop #42: its branch is in a fork.');
    assert.deepEqual([runs.fixing, runs.drafts.n1!.fix, runs.notices[0]!.tone], [[], '', 'done']);
    assert.equal(posted.drafts.n1!.fix, 'Rename it.');
});
