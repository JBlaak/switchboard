import {test} from 'node:test';
import assert from 'node:assert/strict';
import {asOnScreen, pollInterval, pollersOnFocus, pollersOnScreen, sameScreen} from '../src/domain/power/poll-pace';

/**
 * The background polls' pace: full speed on mains, full speed on battery while
 * the window is watched, five times slower on battery while it is not.
 */

test('on mains power a poll keeps its pace, watched or not', () => {
    /* Given */
    const base = 60_000;

    /* When */
    const watched = pollInterval(base, {onBattery: false, watched: true});
    const unwatched = pollInterval(base, {onBattery: false, watched: false});

    /* Then */
    assert.equal(watched, 60_000);
    assert.equal(unwatched, 60_000);
});

test('on battery a poll keeps its pace while the window is watched', () => {
    /* Given */
    const base = 120_000;

    /* When */
    const interval = pollInterval(base, {onBattery: true, watched: true});

    /* Then */
    assert.equal(interval, 120_000);
});

test('on battery a poll slows to five times its pace while nobody watches', () => {
    /* Given */
    const base = 60_000;

    /* When */
    const interval = pollInterval(base, {onBattery: true, watched: false});

    /* Then */
    assert.equal(interval, 300_000);
});

test('opening a screen refreshes the polls behind it', () => {
    /* Given */
    const screens = [
        {screen: 'session', sessionId: 's1'},
        {screen: 'sessionWork', sessionId: 's1'},
        {screen: 'pullRequest', sessionId: 'pr:o/r#1'},
        {screen: 'mergeManager', sessionId: null},
        {screen: 'issueManager', sessionId: null},
        {screen: 'bugs', sessionId: null},
        {screen: 'tasks', sessionId: null},
        {screen: 'other', sessionId: null},
    ] as const;

    /* When */
    const pollers = screens.map((onScreen) => pollersOnScreen(onScreen));

    /* Then */
    assert.deepEqual(pollers, [
        ['pr-watch'],
        ['session-work', 'pr-watch'],
        ['pull-request-page'],
        ['merge-manager'],
        ['inbox', 'issue-manager'],
        ['inbox', 'bug-fix'],
        ['tasks'],
        [],
    ]);
});

test('focusing the window refreshes the sidebar and the screen, each once', () => {
    /* Given */
    const onScreen = {screen: 'sessionWork', sessionId: 's1'} as const;

    /* When */
    const pollers = pollersOnFocus(onScreen);

    /* Then */
    assert.deepEqual(pollers, ['pr-watch', 'merge-queue', 'merge-manager', 'session-work']);
});

test('another session is another screen', () => {
    /* Given */
    const first = {screen: 'session', sessionId: 's1'} as const;

    /* When */
    const same = sameScreen(first, {screen: 'session', sessionId: 's1'});
    const other = sameScreen(first, {screen: 'session', sessionId: 's2'});

    /* Then */
    assert.equal(same, true);
    assert.equal(other, false);
});

test('only a well-formed screen comes across IPC', () => {
    /* Given */
    const values: unknown[] = [
        {screen: 'bugs', sessionId: null},
        {screen: 'session', sessionId: 's1'},
        {screen: 'nowhere', sessionId: null},
        {screen: 'session', sessionId: 7},
        null,
        'bugs',
    ];

    /* When */
    const parsed = values.map(asOnScreen);

    /* Then */
    assert.deepEqual(parsed, [
        {screen: 'bugs', sessionId: null},
        {screen: 'session', sessionId: 's1'},
        null,
        null,
        null,
        null,
    ]);
});
