/** The review page's IPC handlers: every call goes through, and a wrong argument never reaches the service. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {INVOKE} from '../src/ipc/channels';
import {registerReviewPageHandlers} from '../src/main/ipc/review-page-handlers';
import type {InvokeHandler} from '../src/main/ipc/support/registrar';
import type {ReviewPageService} from '../src/application/services/workforce/review-page-service';
import {raiseOf} from './support/review-page';

function setup() {
    const handlers = new Map<string, InvokeHandler>();
    const calls: unknown[][] = [];
    const reviewPages = new Proxy({} as ReviewPageService, {
        get:
            (_target, name) =>
            (...args: unknown[]) =>
                calls.push([name, ...args]),
    });
    registerReviewPageHandlers(
        {handle: (channel, handler) => handlers.set(channel, handler), on: () => {}},
        {reviewPages},
    );
    const call = (channel: string, ...args: unknown[]) =>
        (handlers.get(channel) as (...a: unknown[]) => unknown)(...args);
    return {call, calls, handlers};
}

test('every call of the page has a handler that passes it on', () => {
    /* Given */
    const {call, calls, handlers} = setup();

    /* When */
    call(INVOKE.reviewRaise, 'n1', raiseOf());
    call(INVOKE.reviewPost, 'n1', 'abc', 'APPROVE', 'Good.');
    call(INVOKE.reviewLand, 'n1', 'abc');
    call(INVOKE.reviewSendToSession, 'n1', 'abc', 'Hi.');
    call(INVOKE.reviewFix, 'n1', 'abc', 'Rename it.');
    call(INVOKE.reviewExplain, 'n1', 'Why?', null);

    /* Then */
    assert.equal(handlers.size, 14);
    assert.deepEqual(calls, [
        ['reviewRaise', 'n1', raiseOf()],
        ['reviewPost', 'n1', 'abc', 'APPROVE', 'Good.'],
        ['reviewLand', 'n1', 'abc'],
        ['reviewSendToSession', 'n1', 'abc', 'Hi.'],
        ['reviewFix', 'n1', 'abc', 'Rename it.'],
        ['reviewExplain', 'n1', 'Why?', null],
    ]);
});

test('a head, a verdict, an answer or a raise that is not one is refused, never guessed', () => {
    /* Given */
    const {call, calls} = setup();

    /* When */
    const wrong = [
        () => call(INVOKE.reviewPost, 'n1', 'abc', undefined, 'Good.'),
        () => call(INVOKE.reviewPost, 'n1', 'abc', 'approve', 'Good.'),
        () => call(INVOKE.reviewPost, 'n1', '', 'APPROVE', 'Good.'),
        () => call(INVOKE.reviewLand, 'n1'),
        () => call(INVOKE.reviewSendToSession, 'n1', undefined, 'Hi.'),
        () => call(INVOKE.reviewFix, 'n1', 'abc', ''),
        () => call(INVOKE.reviewPostArrived, 'n1', undefined),
        () => call(INVOKE.reviewRaise, 'n1', {...raiseOf(), body: ' '}),
        () => call(INVOKE.reviewPage, ''),
    ];

    /* Then */
    for (const attempt of wrong) assert.throws(attempt);
    assert.deepEqual(calls, []);
});
