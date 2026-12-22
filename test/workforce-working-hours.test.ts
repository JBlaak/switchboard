/** The user's working day (#562): working time between two moments, and the "waited N working hours" rule. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_WORKING_HOURS, waitedWorkingHours, workingMsBetween} from '../src/domain/workforce/working-hours';

const HOUR = 3_600_000;
/** Local time in the week of Monday 21 December 2026. */
const at = (day: number, hour: number, minute = 0): number => new Date(2026, 11, day, hour, minute).getTime();

test('time inside one working day counts in full', () => {
    /* Given */
    const from = at(22, 10);

    /* When */
    const worked = workingMsBetween(from, at(22, 12, 30));

    /* Then */
    assert.equal(worked, 2.5 * HOUR);
});

test('the evening and night do not count', () => {
    /* Given */
    const from = at(21, 16);

    /* When */
    const worked = workingMsBetween(from, at(22, 10));

    /* Then */
    assert.equal(worked, 2 * HOUR);
});

test('the weekend does not count', () => {
    /* Given */
    const friday = at(25, 16, 30);

    /* When */
    const worked = workingMsBetween(friday, at(28, 9, 30));

    /* Then */
    assert.equal(worked, 1 * HOUR);
});

test('nothing counts outside working hours, or backwards', () => {
    /* Given */
    const saturday = at(26, 10);

    /* When */
    const weekend = workingMsBetween(saturday, at(27, 18));
    const backwards = workingMsBetween(at(22, 12), at(22, 10));

    /* Then */
    assert.equal(weekend, 0);
    assert.equal(backwards, 0);
});

test("the calendar's own working hours replace the default", () => {
    /* Given */
    const mornings = {days: [1, 2, 3, 4], startMinute: 8 * 60, endMinute: 12 * 60};

    /* When */
    const thursday = workingMsBetween(at(24, 7), at(24, 15), mornings);
    const friday = workingMsBetween(at(25, 7), at(25, 15), mornings);

    /* Then */
    assert.equal(thursday, 4 * HOUR);
    assert.equal(friday, 0);
});

test('a message has waited 2 working hours only once they passed inside working hours', () => {
    /* Given */
    const since = at(21, 16, 30);

    /* When */
    const nextMorningEarly = waitedWorkingHours(since, at(22, 10), 2, DEFAULT_WORKING_HOURS);
    const nextMorningLater = waitedWorkingHours(since, at(22, 10, 30), 2, DEFAULT_WORKING_HOURS);

    /* Then */
    assert.equal(nextMorningEarly, false);
    assert.equal(nextMorningLater, true);
});
