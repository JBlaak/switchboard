/** Breaks (#570): the pure model — battery, Back to work, a break by hand until 08:00, catch-up looks. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    INITIAL_BREAK,
    NO_BREAK,
    backToWork,
    breakState,
    needsCatchUp,
    nextMorning,
    powerChanged,
    settled,
    slept,
    startByHand,
    startVacation,
    storedLastLooks,
} from '../src/domain/workforce/break';

/** 20 December 2026 at `hour`:`minute`, local time. */
const at = (hour: number, minute = 0, day = 20) => new Date(2026, 11, day, hour, minute).getTime();
const MINUTE = 60_000;

test('on battery the office is on a break, with no end', () => {
    /* Given */
    const model = powerChanged(INITIAL_BREAK, true);

    /* When */
    const state = breakState(model, at(10), true);

    /* Then */
    assert.deepEqual(state, {on: true, reason: 'battery', until: null});
});

test('before the office shows there is never a break, on battery or by hand', () => {
    /* Given */
    const model = startByHand(powerChanged(INITIAL_BREAK, true), at(10));

    /* When */
    const state = breakState(model, at(10), false);

    /* Then */
    assert.deepEqual(state, NO_BREAK);
});

test('Back to work on battery keeps them working until the Mac is plugged in', () => {
    /* Given */
    const working = backToWork(powerChanged(INITIAL_BREAK, true));

    /* When */
    const unpluggedAgain = powerChanged(powerChanged(working, false), true);

    /* Then */
    assert.deepEqual(breakState(working, at(10), true), NO_BREAK);
    assert.deepEqual(breakState(unpluggedAgain, at(10), true), {on: true, reason: 'battery', until: null});
});

test('Back to work on battery lasts until the Mac sleeps', () => {
    /* Given */
    const working = backToWork(powerChanged(INITIAL_BREAK, true));

    /* When */
    const afterSleep = slept(working);

    /* Then */
    assert.deepEqual(breakState(afterSleep, at(10), true), {on: true, reason: 'battery', until: null});
});

test('a break by hand lasts until 08:00 the next morning', () => {
    /* Given */
    const model = startByHand(INITIAL_BREAK, at(15));

    /* When */
    const evening = breakState(model, at(23), true);
    const morning = breakState(settled(model, at(8, 0, 21)), at(8, 0, 21), true);

    /* Then */
    assert.deepEqual(evening, {on: true, reason: 'by-hand', until: at(8, 0, 21)});
    assert.deepEqual(morning, NO_BREAK);
});

test('the next morning is today’s 08:00 before eight, and tomorrow’s from eight on', () => {
    /* When */
    const early = nextMorning(at(6, 30));
    const atEight = nextMorning(at(8));
    const late = nextMorning(at(23, 59));

    /* Then */
    assert.deepEqual([early, atEight, late], [at(8), at(8, 0, 21), at(8, 0, 21)]);
});

test('Back to work ends a break by hand', () => {
    /* Given */
    const model = startByHand(INITIAL_BREAK, at(15));

    /* When */
    const state = breakState(backToWork(model), at(15, 5), true);

    /* Then */
    assert.deepEqual(state, NO_BREAK);
});

test('a break by hand outlasts sleep and plugging in', () => {
    /* Given */
    const model = startByHand(powerChanged(INITIAL_BREAK, true), at(15));

    /* When */
    const state = breakState(powerChanged(slept(model), false), at(16), true);

    /* Then */
    assert.equal(state.reason, 'by-hand');
});

test('a break by hand clears Back to work, so battery takes over when it ends', () => {
    /* Given */
    const model = startByHand(backToWork(powerChanged(INITIAL_BREAK, true)), at(15));

    /* When */
    const next = settled(model, at(8, 0, 21));

    /* Then */
    assert.deepEqual(breakState(next, at(8, 0, 21), true), {on: true, reason: 'battery', until: null});
});

test('Back to work on mains does not outlast a later unplugging', () => {
    /* Given */
    const model = backToWork(INITIAL_BREAK);

    /* When */
    const state = breakState(powerChanged(model, true), at(10), true);

    /* Then */
    assert.equal(state.reason, 'battery');
});

test('a catch-up look is owed only when the last look is at least its usual interval ago', () => {
    /* Given */
    const interval = 30 * MINUTE;

    /* When */
    const overdue = needsCatchUp(at(9), interval, at(10));
    const recent = needsCatchUp(at(9, 45), interval, at(10));
    const never = needsCatchUp(null, interval, at(10));

    /* Then */
    assert.deepEqual([overdue, recent, never], [true, false, true]);
});

test('stored last looks keep only times', () => {
    /* When */
    const looks = [storedLastLooks({reviewer: 5, runner: 'x'}), storedLastLooks(null), storedLastLooks([1])];

    /* Then */
    assert.deepEqual(looks, [{reviewer: 5}, {}, {}]);
});

// ── Vacation ──

test('a vacation has no end, and outranks battery, sleep and a break by hand', () => {
    /* Given */
    const model = startVacation(startByHand(powerChanged(INITIAL_BREAK, true), at(15)));

    /* When */
    const weeksLater = at(8, 0, 20) + 30 * 24 * 60 * MINUTE;
    const state = breakState(settled(slept(model), weeksLater), weeksLater, true);

    /* Then */
    assert.deepEqual(state, {on: true, reason: 'vacation', until: null});
});

test('bringing them back ends a vacation, on battery too', () => {
    /* Given */
    const onMains = startVacation(INITIAL_BREAK);
    const onBattery = startVacation(powerChanged(INITIAL_BREAK, true));

    /* When */
    const states = [onMains, onBattery].map((model) => breakState(backToWork(model), at(15), true));

    /* Then */
    assert.deepEqual(states, [NO_BREAK, NO_BREAK]);
});

test('before the office shows there is no vacation', () => {
    /* When */
    const state = breakState(startVacation(INITIAL_BREAK), at(10), false);

    /* Then */
    assert.deepEqual(state, NO_BREAK);
});
