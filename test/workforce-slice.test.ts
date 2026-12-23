/** The workforce in the renderer (#568): the pushed view, and workers' sessions kept out of the session list. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    initialWorkforceState,
    isWorkerSession,
    rekeyWorkforce,
    workerSessionsChanged,
    workforceReducer,
} from '../src/renderer/state/workforce-slice';
import {listItems, rowId} from '../src/renderer/state/session-list-layout';
import {EMPTY_WORKFORCE_VIEW} from '../src/domain/workforce/view';
import {TIER_REST} from '../src/domain/session/tiers';
import type {BuildInputs} from '../src/renderer/state/session-list-layout';
import type {SessionRow} from '../src/domain/session/session';
import type {WorkforceView} from '../src/domain/workforce/view';

const NOW = 1_700_000_000_000;

function pushed(extra: Partial<WorkforceView> = {}) {
    return workforceReducer(initialWorkforceState, {
        type: 'workforceChanged',
        view: {...EMPTY_WORKFORCE_VIEW, ...extra},
    });
}

function session(id: string): SessionRow {
    return {
        sessionId: id,
        summary: 'Session ' + id,
        firstPrompt: '',
        projectPath: '/repo',
        created: new Date(NOW - 7200_000).toISOString(),
        modified: new Date(NOW - 3600_000).toISOString(),
        messageCount: 1,
        name: null,
        starred: 0,
        archived: 0,
    };
}

function inputs(extra: Partial<BuildInputs> = {}): BuildInputs {
    return {
        filters: {
            showArchived: false,
            showStarredOnly: false,
            showRunningOnly: false,
            showSnoozedOnly: false,
            showTodayOnly: false,
            searchMatchIds: null,
        },
        running: new Set(),
        activeSessionId: null,
        tierOf: () => TIER_REST,
        keyOf: (id) => id,
        errandOf: () => null,
        today: '2023-11-14',
        now: NOW,
        ...extra,
    };
}

const listed = (extra: Partial<BuildInputs> = {}): string[] =>
    listItems(
        [{projectPath: '/repo', folder: '-repo', sessions: [session('mine'), session('patricias')]}],
        inputs(extra),
    ).items.map((item) => item.entry.id);

test("a push replaces the view and the workers' sessions", () => {
    /* When */
    const state = pushed({officeShown: true, notesCount: 2, workerSessions: ['w1']});

    /* Then */
    assert.equal(state.view.officeShown, true);
    assert.equal(state.view.notesCount, 2);
    assert.ok(isWorkerSession(state, 'w1'));
    assert.ok(!isWorkerSession(state, 'mine'));
});

test("a push with the same workers' sessions keeps the set, so the list is not laid out again", () => {
    /* Given */
    const before = pushed({workerSessions: ['w1']});

    /* When */
    const after = workforceReducer(before, {
        type: 'workforceChanged',
        view: {...EMPTY_WORKFORCE_VIEW, notesCount: 3, workerSessions: ['w1']},
    });
    const taken = workforceReducer(after, {type: 'workforceChanged', view: EMPTY_WORKFORCE_VIEW});

    /* Then */
    assert.equal(workerSessionsChanged(before, after), false);
    assert.equal(workerSessionsChanged(after, taken), true);
});

test('other events leave the slice alone', () => {
    /* When */
    const next = workforceReducer(initialWorkforceState, {type: 'projectsChanged'});

    /* Then */
    assert.equal(next, initialWorkforceState);
});

test("a fork keeps a worker's session the worker's", () => {
    /* Given */
    const state = pushed({workerSessions: ['old']});

    /* When */
    const next = rekeyWorkforce(state, 'old', 'new');

    /* Then */
    assert.ok(isWorkerSession(next, 'new'));
    assert.ok(!isWorkerSession(next, 'old'));
    assert.equal(rekeyWorkforce(state, 'other', 'x'), state);
});

test("a worker's session never shows in the session list, not even under a filter", () => {
    /* Given */
    const state = pushed({workerSessions: ['patricias']});
    const isWorker = (id: string) => isWorkerSession(state, id);

    /* When */
    const plain = listed({isWorkerSession: isWorker});
    const searched = listed({
        isWorkerSession: isWorker,
        filters: {...inputs().filters, searchMatchIds: new Set(['mine', 'patricias'])},
    });

    /* Then */
    assert.deepEqual(plain, [rowId('mine')]);
    assert.deepEqual(searched, [rowId('mine')]);
});

test('taken over, the session shows in the list again', () => {
    /* Given */
    const taken = workforceReducer(pushed({workerSessions: ['patricias']}), {
        type: 'workforceChanged',
        view: EMPTY_WORKFORCE_VIEW,
    });

    /* When */
    const ids = listed({isWorkerSession: (id) => isWorkerSession(taken, id)});

    /* Then */
    assert.deepEqual(ids.sort(), [rowId('mine'), rowId('patricias')]);
});

test('with nobody hired every session is listed as before', () => {
    /* When */
    const ids = listed({isWorkerSession: (id) => isWorkerSession(initialWorkforceState, id)});

    /* Then */
    assert.deepEqual(ids.sort(), listed().sort());
});

test('the board keeps its place while a desk covers it, and starts over when opened again', () => {
    /* Given */
    const moved = workforceReducer(pushed(), {type: 'boardMoved', to: {view: 'done', done: 'n1'}});

    /* When */
    const back = workforceReducer(moved, {type: 'deskClosed'});
    const again = workforceReducer(back, {type: 'boardOpened'});

    /* Then */
    assert.deepEqual(back.board, {view: 'done', note: null, done: 'n1'});
    assert.deepEqual(again.board, {view: 'for-you', note: null, done: null});
});
