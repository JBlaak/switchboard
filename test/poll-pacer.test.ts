import {test, mock} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {PollPacer} from '../src/application/services/poll-pacer';
import {systemClock} from '../src/application/ports/clock';
import {systemTimers} from '../src/infrastructure/system/timers';
import type {PollerName} from '../src/domain/power/poll-pace';

/**
 * The paced Timers the polling services are handed: full speed on mains,
 * five times slower on battery while the window is not watched, caught up
 * when it is again, and refreshed by attention at most once per 20 s.
 */

const MINUTE = 60_000;

function setUp(t: TestContext) {
    mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const pacer = new PollPacer({timers: systemTimers, clock: systemClock});
    const counts = new Map<string, number>();
    const every = (name: PollerName, ms: number) => {
        counts.set(name, 0);
        return pacer.timers(name).setInterval(() => counts.set(name, (counts.get(name) ?? 0) + 1), ms);
    };
    t.after(() => mock.timers.reset());
    // A second at a time: a timeout set while the mock ticks waits for the next tick.
    const tick = (ms: number) => {
        for (let left = ms; left > 0; left -= 1_000) mock.timers.tick(Math.min(1_000, left));
    };
    return {pacer, every, runs: (name: PollerName) => counts.get(name) ?? 0, tick};
}

test('on mains power a poll runs at its own pace while the window is not watched', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('merge-manager', MINUTE);
    h.pacer.windowWatched(false);

    /* When */
    h.tick(3 * MINUTE);

    /* Then */
    assert.equal(h.runs('merge-manager'), 3);
});

test('on battery a poll runs at its own pace while the window is watched', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('merge-manager', MINUTE);
    h.pacer.powerChanged(true);

    /* When */
    h.tick(3 * MINUTE);

    /* Then */
    assert.equal(h.runs('merge-manager'), 3);
});

test('on battery with the window left a poll runs five times slower, never not at all', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('merge-manager', MINUTE);
    h.pacer.powerChanged(true);
    h.pacer.windowWatched(false);

    /* When */
    h.tick(4 * MINUTE);
    const beforeFive = h.runs('merge-manager');
    h.tick(MINUTE);

    /* Then */
    assert.equal(beforeFive, 0);
    assert.equal(h.runs('merge-manager'), 1);
});

test('watched again after a slow stretch, a poll that is due runs at once', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('pr-watch', MINUTE);
    h.pacer.powerChanged(true);
    h.pacer.windowWatched(false);
    h.tick(3 * MINUTE);

    /* When */
    h.pacer.windowWatched(true);

    /* Then */
    assert.equal(h.runs('pr-watch'), 1);
});

test('watched again before its own interval is up, a poll waits out the rest of it', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('pr-watch', MINUTE);
    h.pacer.powerChanged(true);
    h.pacer.windowWatched(false);
    h.tick(40_000);

    /* When */
    h.pacer.windowWatched(true);
    const atOnce = h.runs('pr-watch');
    h.tick(20_000);

    /* Then */
    assert.equal(atOnce, 0);
    assert.equal(h.runs('pr-watch'), 1);
});

test('plugging in catches up a poll the battery had slowed', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('inbox', 5 * MINUTE);
    h.pacer.powerChanged(true);
    h.pacer.windowWatched(false);
    h.tick(6 * MINUTE);

    /* When */
    h.pacer.powerChanged(false);

    /* Then */
    assert.equal(h.runs('inbox'), 1);
});

test('a cleared interval runs no more', (t) => {
    /* Given */
    const h = setUp(t);
    const handle = h.every('tasks', MINUTE);

    /* When */
    h.pacer.timers('tasks').clearInterval(handle);
    h.tick(3 * MINUTE);
    const refreshed = h.pacer.refresh('tasks');

    /* Then */
    assert.equal(h.runs('tasks'), 0);
    assert.equal(refreshed, false);
});

test('focusing the window refreshes the sidebar polls, but not within 20 s of their last run', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('pr-watch', MINUTE);
    h.every('merge-queue', MINUTE);
    h.every('inbox', 5 * MINUTE);
    h.tick(10_000);

    /* When */
    h.pacer.windowFocused();
    const tooSoon = h.runs('pr-watch');
    h.tick(15_000);
    h.pacer.windowFocused();

    /* Then */
    assert.equal(tooSoon, 0);
    assert.equal(h.runs('pr-watch'), 1);
    assert.equal(h.runs('merge-queue'), 1);
    assert.equal(h.runs('inbox'), 0);
});

test('a refresh counts as the run: the next one is a full interval later', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('pr-watch', MINUTE);
    h.tick(30_000);
    h.pacer.windowFocused();

    /* When */
    h.tick(59_000);
    const before = h.runs('pr-watch');
    h.tick(1_000);

    /* Then */
    assert.equal(before, 1);
    assert.equal(h.runs('pr-watch'), 2);
});

test('cmd-tabbing back and forth refreshes once per gap', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('pr-watch', MINUTE);
    h.pacer.powerChanged(true);
    h.tick(25_000);

    /* When */
    for (let i = 0; i < 5; i++) {
        h.pacer.windowWatched(false);
        h.tick(1_000);
        h.pacer.windowWatched(true);
        h.pacer.windowFocused();
    }

    /* Then */
    assert.equal(h.runs('pr-watch'), 1);
});

test('coming back to a due poll runs it once, whichever of catch-up and focus comes first', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('merge-queue', MINUTE);
    h.pacer.powerChanged(true);
    h.pacer.windowWatched(false);
    h.tick(2 * MINUTE);

    /* When */
    h.pacer.windowFocused();
    h.pacer.windowWatched(true);

    /* Then */
    assert.equal(h.runs('merge-queue'), 1);
});

test('opening a screen refreshes the polls behind it, once until another screen', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('inbox', 5 * MINUTE);
    h.every('bug-fix', 5 * MINUTE);
    h.every('issue-manager', 5 * MINUTE);
    h.tick(150_000);

    /* When */
    h.pacer.screenShown({screen: 'bugs', sessionId: null});
    h.tick(30_000);
    h.pacer.screenShown({screen: 'bugs', sessionId: null});

    /* Then */
    assert.equal(h.runs('inbox'), 1);
    assert.equal(h.runs('bug-fix'), 1);
    assert.equal(h.runs('issue-manager'), 0);
});

test('the inbox is refreshed by attention at most once per two minutes', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('inbox', 5 * MINUTE);
    h.tick(150_000);
    h.pacer.screenShown({screen: 'bugs', sessionId: null});

    /* When */
    h.tick(60_000);
    h.pacer.screenShown({screen: 'issueManager', sessionId: null});
    h.tick(70_000);
    h.pacer.screenShown({screen: 'bugs', sessionId: null});

    /* Then */
    assert.equal(h.runs('inbox'), 2);
});

test('switching to another session refreshes its PR status', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('pr-watch', MINUTE);
    h.pacer.screenShown({screen: 'session', sessionId: 's1'});
    h.tick(25_000);

    /* When */
    h.pacer.screenShown({screen: 'session', sessionId: 's2'});

    /* Then */
    assert.equal(h.runs('pr-watch'), 1);
});

test('focusing the window refreshes the screen it shows too', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('session-work', MINUTE);
    h.pacer.screenShown({screen: 'sessionWork', sessionId: 's1'});
    h.tick(30_000);

    /* When */
    h.pacer.windowFocused();

    /* Then */
    assert.equal(h.runs('session-work'), 1);
});

test('a poller that is not polling is not refreshed', (t) => {
    /* Given */
    const h = setUp(t);
    let refreshed = 0;
    h.pacer.refreshWith('merge-manager', () => refreshed++);

    /* When */
    h.tick(MINUTE);
    h.pacer.windowFocused();

    /* Then */
    assert.equal(refreshed, 0);
});

test('a poller with its own refresh is refreshed by it, and its interval starts over', (t) => {
    /* Given */
    const h = setUp(t);
    let refreshed = 0;
    h.every('merge-manager', MINUTE);
    h.pacer.refreshWith('merge-manager', () => refreshed++);
    h.tick(30_000);

    /* When */
    h.pacer.windowFocused();
    h.tick(59_000);
    const before = h.runs('merge-manager');
    h.tick(1_000);

    /* Then */
    assert.equal(refreshed, 1);
    assert.equal(before, 0);
    assert.equal(h.runs('merge-manager'), 1);
});

test('timeouts are the host’s, unpaced', (t) => {
    /* Given */
    const h = setUp(t);
    h.pacer.powerChanged(true);
    h.pacer.windowWatched(false);
    let fired = false;
    h.pacer.timers('merge-manager').setTimeout(() => (fired = true), 1_000);

    /* When */
    h.tick(1_000);

    /* Then */
    assert.equal(fired, true);
});

// ── Workforce breaks (#570) ──

test('on a break every poll stops but the Merge manager’s', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('merge-manager', MINUTE);
    h.every('inbox', MINUTE);
    h.every('pr-watch', MINUTE);

    /* When */
    h.pacer.breakChanged(true);
    h.tick(10 * MINUTE);

    /* Then */
    assert.deepEqual([h.runs('merge-manager'), h.runs('inbox'), h.runs('pr-watch')], [10, 0, 0]);
});

test('on a break attention refreshes nothing it stopped', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('pr-watch', MINUTE);
    h.every('merge-manager', MINUTE);
    h.pacer.breakChanged(true);
    h.tick(MINUTE / 2);

    /* When */
    h.pacer.windowFocused();

    /* Then */
    assert.deepEqual([h.runs('pr-watch'), h.runs('merge-manager')], [0, 1]);
});

test('when a break ends, a poll whose interval passed runs once at once', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('inbox', 5 * MINUTE);
    h.pacer.breakChanged(true);
    h.tick(60 * MINUTE);

    /* When */
    h.pacer.breakChanged(false);
    const atOnce = h.runs('inbox');
    h.tick(4 * MINUTE);

    /* Then */
    assert.equal(atOnce, 1);
    assert.equal(h.runs('inbox'), 1);
});

test('when a short break ends, a poll not yet due carries on at its pace', (t) => {
    /* Given */
    const h = setUp(t);
    h.every('inbox', 5 * MINUTE);
    h.pacer.breakChanged(true);
    h.tick(2 * MINUTE);

    /* When */
    h.pacer.breakChanged(false);
    const atOnce = h.runs('inbox');
    h.tick(3 * MINUTE);

    /* Then */
    assert.equal(atOnce, 0);
    assert.equal(h.runs('inbox'), 1);
});

test('on vacation the hires’ polls stop, and the user’s own go on', (t) => {
    /* Given */
    const h = setUp(t);
    const hires = ['inbox', 'issue-manager', 'bug-fix', 'workers'] as const;
    const others = ['merge-manager', 'merge-queue', 'pr-watch', 'tasks'] as const;
    for (const name of [...hires, ...others]) h.every(name, MINUTE);

    /* When */
    h.pacer.breakChanged(true, true);
    h.tick(3 * MINUTE);
    const away = [hires.map(h.runs), others.map(h.runs)];
    h.pacer.breakChanged(false);

    /* Then */
    assert.deepEqual(away, [
        [0, 0, 0, 0],
        [3, 3, 3, 3],
    ]);
    assert.deepEqual(hires.map(h.runs), [1, 1, 1, 1]);
});
