import {test} from 'node:test';
import assert from 'node:assert/strict';
import {onScreenOf} from '../src/renderer/state/on-screen';
import type {MainAreaRoute} from '../src/renderer/state/main-area-slice';

/** What the renderer tells main the main area shows, for main to refresh the polls behind it. */

test('each route tells main the screen behind it', () => {
    /* Given */
    const routes: MainAreaRoute[] = [
        {kind: 'session', sessionId: 's1'},
        {kind: 'sessionWork', sessionId: 's1'},
        {kind: 'mergeManager'},
        {kind: 'issueManager'},
        {kind: 'bugs'},
        {kind: 'tasks'},
        {kind: 'settings'},
        {kind: 'project', projectPath: '/p', view: {kind: 'overview'}},
        {kind: 'scheduleManager', key: null},
        {kind: 'empty'},
    ];

    /* When */
    const screens = routes.map(onScreenOf);

    /* Then */
    assert.deepEqual(screens, [
        {screen: 'session', sessionId: 's1'},
        {screen: 'sessionWork', sessionId: 's1'},
        {screen: 'mergeManager', sessionId: null},
        {screen: 'issueManager', sessionId: null},
        {screen: 'bugs', sessionId: null},
        {screen: 'tasks', sessionId: null},
        {screen: 'other', sessionId: null},
        {screen: 'other', sessionId: null},
        {screen: 'other', sessionId: null},
        {screen: 'other', sessionId: null},
    ]);
});

test("a PR's own page is the PR page, not a session's work page", () => {
    /* Given */
    const route: MainAreaRoute = {kind: 'sessionWork', sessionId: 'pull:octo/repo#12'};

    /* When */
    const screen = onScreenOf(route);

    /* Then */
    assert.equal(screen.screen, 'pullRequest');
});
