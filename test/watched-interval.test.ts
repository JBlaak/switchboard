import {test, mock} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {isWatched, setWatchedInterval} from '../src/renderer/lib/watched-interval';
import type {WatchedDocument} from '../src/renderer/lib/watched-interval';
import type {LoopWindow} from '../src/renderer/lib/motion/loops';
import type {PowerFollower} from '../src/renderer/lib/power';

/**
 * The renderer's GitHub polls: their own pace on mains, watched or not; on
 * battery five times slower while the window is not watched; and caught up
 * when the window is watched again, at most once per 20 s.
 */

type Listener = () => void;
type State = {hidden: boolean; focused: boolean; onBattery: boolean; onBreak?: boolean};

const MINUTE = 60_000;

function fakeWindow(): LoopWindow & {fire(type: 'focus' | 'blur'): void; count(): number} {
    const listeners = new Map<string, Set<Listener>>();
    return {
        addEventListener: (type, listener) => {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type)!.add(listener);
        },
        removeEventListener: (type, listener) => listeners.get(type)?.delete(listener),
        fire: (type) => listeners.get(type)?.forEach((listener) => listener()),
        count: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
    };
}

function fakeDocument(state: State): WatchedDocument & {fire(): void; count(): number} {
    const listeners = new Set<Listener>();
    return {
        get hidden() {
            return state.hidden;
        },
        hasFocus: () => state.focused,
        addEventListener: (_type, listener) => listeners.add(listener),
        removeEventListener: (_type, listener) => listeners.delete(listener),
        fire: () => listeners.forEach((listener) => listener()),
        count: () => listeners.size,
    };
}

function fakePower(state: State): PowerFollower & {fire(): void; count(): number} {
    const listeners = new Set<Listener>();
    return {
        onBattery: () => state.onBattery,
        onBreak: () => state.onBreak ?? false,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        fire: () => listeners.forEach((listener) => listener()),
        count: () => listeners.size,
    };
}

/** A watched interval of a minute on fake timers, with its window, document, power and tick count. */
function setUp(t: TestContext, initial: State) {
    mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const state = {...initial};
    const win = fakeWindow();
    const doc = fakeDocument(state);
    const power = fakePower(state);
    let ticks = 0;
    const stop = setWatchedInterval(() => ticks++, MINUTE, win, doc, power);
    t.after(() => (stop(), mock.timers.reset()));
    // A second at a time: a timeout set while the mock ticks waits for the next tick.
    const tick = (ms: number) => {
        for (let left = ms; left > 0; left -= 1_000) mock.timers.tick(Math.min(1_000, left));
    };
    /** Change the state and tell the listeners, as the window and main would. */
    const set = (change: Partial<State>) => {
        Object.assign(state, change);
        if ('focused' in change) win.fire(change.focused ? 'focus' : 'blur');
        if ('hidden' in change) doc.fire();
        if ('onBattery' in change || 'onBreak' in change) power.fire();
    };
    return {win, doc, power, stop, tick, set, ticks: () => ticks};
}

const WATCHED_ON_MAINS: State = {hidden: false, focused: true, onBattery: false};

test('the window is watched only while shown and in focus', () => {
    /* Given */
    const cases: Array<[{hidden: boolean; focused: boolean}, boolean]> = [
        [{hidden: false, focused: true}, true],
        [{hidden: false, focused: false}, false],
        [{hidden: true, focused: true}, false],
        [{hidden: true, focused: false}, false],
    ];

    /* When */
    const answers = cases.map(([state]) => isWatched({hidden: state.hidden, hasFocus: () => state.focused}));

    /* Then */
    assert.deepEqual(
        answers,
        cases.map(([, watched]) => watched),
    );
});

test('a watched window ticks on every interval', (t) => {
    /* Given */
    const poll = setUp(t, WATCHED_ON_MAINS);

    /* When */
    poll.tick(3 * MINUTE);

    /* Then */
    assert.equal(poll.ticks(), 3);
});

test('on mains power it keeps ticking while the window is out of focus or hidden', (t) => {
    /* Given */
    const poll = setUp(t, {hidden: true, focused: false, onBattery: false});

    /* When */
    poll.tick(3 * MINUTE);

    /* Then */
    assert.equal(poll.ticks(), 3);
});

test('on battery a watched window ticks on every interval', (t) => {
    /* Given */
    const poll = setUp(t, {...WATCHED_ON_MAINS, onBattery: true});

    /* When */
    poll.tick(3 * MINUTE);

    /* Then */
    assert.equal(poll.ticks(), 3);
});

test('on battery it ticks five times slower while the window is out of focus', (t) => {
    /* Given */
    const poll = setUp(t, {hidden: false, focused: false, onBattery: true});

    /* When */
    poll.tick(4 * MINUTE);
    const beforeFive = poll.ticks();
    poll.tick(MINUTE);

    /* Then */
    assert.equal(beforeFive, 0);
    assert.equal(poll.ticks(), 1);
});

test('on battery it ticks five times slower while the window is hidden', (t) => {
    /* Given */
    const poll = setUp(t, {hidden: true, focused: true, onBattery: true});

    /* When */
    poll.tick(10 * MINUTE);

    /* Then */
    assert.equal(poll.ticks(), 2);
});

test('coming back after a slow stretch runs once at once', (t) => {
    /* Given */
    const poll = setUp(t, {hidden: false, focused: false, onBattery: true});
    poll.tick(2.5 * MINUTE);

    /* When */
    poll.set({focused: true});

    /* Then */
    assert.equal(poll.ticks(), 1);
});

test('showing a hidden window after a slow stretch runs once at once', (t) => {
    /* Given */
    const poll = setUp(t, {hidden: true, focused: true, onBattery: true});
    poll.tick(MINUTE);

    /* When */
    poll.set({hidden: false});

    /* Then */
    assert.equal(poll.ticks(), 1);
});

test('coming back within 20 s of the last tick does not run', (t) => {
    /* Given */
    const poll = setUp(t, {hidden: false, focused: false, onBattery: true});
    poll.tick(10_000);

    /* When */
    poll.set({focused: true});

    /* Then */
    assert.equal(poll.ticks(), 0);
});

test('on mains power coming back refreshes too, once the last tick is 20 s old', (t) => {
    /* Given */
    const poll = setUp(t, {hidden: false, focused: false, onBattery: false});
    poll.tick(30_000);

    /* When */
    poll.set({focused: true});
    poll.tick(59_000);
    const before = poll.ticks();
    poll.tick(1_000);

    /* Then */
    assert.equal(before, 1);
    assert.equal(poll.ticks(), 2);
});

test('flipping focus back and forth catches up only once', (t) => {
    /* Given */
    const poll = setUp(t, {hidden: false, focused: false, onBattery: true});
    poll.tick(MINUTE);

    /* When */
    for (let i = 0; i < 5; i++) {
        poll.set({focused: true});
        poll.set({hidden: false});
        poll.set({focused: false});
        poll.tick(1_000);
    }

    /* Then */
    assert.equal(poll.ticks(), 1);
});

test('a visibility change while still out of focus waits for the focus', (t) => {
    /* Given */
    const poll = setUp(t, {hidden: true, focused: false, onBattery: true});
    poll.tick(MINUTE);

    /* When */
    poll.set({hidden: false});
    const whileUnfocused = poll.ticks();
    poll.set({focused: true});

    /* Then */
    assert.equal(whileUnfocused, 0);
    assert.equal(poll.ticks(), 1);
});

test('plugging in catches up a tick the battery had slowed', (t) => {
    /* Given */
    const poll = setUp(t, {hidden: false, focused: false, onBattery: true});
    poll.tick(2 * MINUTE);

    /* When */
    poll.set({onBattery: false});

    /* Then */
    assert.equal(poll.ticks(), 1);
});

test('the stop clears the timer and removes its listeners', (t) => {
    /* Given */
    const poll = setUp(t, WATCHED_ON_MAINS);

    /* When */
    poll.stop();
    poll.tick(3 * MINUTE);

    /* Then */
    assert.equal(poll.ticks(), 0);
    assert.equal(poll.win.count(), 0);
    assert.equal(poll.doc.count(), 0);
    assert.equal(poll.power.count(), 0);
});

test('on a workforce break it does not tick, and a tick due when the break ends runs at once', (t) => {
    /* Given */
    const h = setUp(t, WATCHED_ON_MAINS);
    h.set({onBreak: true});
    h.tick(5 * MINUTE);
    const during = h.ticks();

    /* When */
    h.set({onBreak: false});

    /* Then */
    assert.equal(during, 0);
    assert.equal(h.ticks(), 1);
});
