/** The user's working hours from the calendar (#562): parsing a look's answer, working time, and reading them through a look. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {WorkerLookRequest, WorkerLookResult} from '../src/application/ports/worker-look';
import {CalendarWorkingHours, KEEP_MS, RETRY_MS} from '../src/application/services/workforce/calendar-working-hours';
import {describeWorkingHours, isWorkingTime, parseWorkingHours} from '../src/domain/workforce/calendar-hours';
import {DEFAULT_WORKING_HOURS} from '../src/domain/workforce/working-hours';
import {silentLog} from './support/fakes';

/** Friday 18 December 2026, local time. */
const friday = (h: number, m = 0): number => new Date(2026, 11, 18, h, m).getTime();
/** Monday 21 December 2026, local time. */
const monday = (h: number, m = 0): number => new Date(2026, 11, 21, h, m).getTime();

test('the calendar\u2019s hours are read per day, and none set means weekdays nine to five', () => {
    /* Given */
    const set =
        '{"workingHours": [{"day": "Tuesday", "start": "08:30", "end": "12:00"}, {"day": "monday", "start": "10:00", "end": "18:00"}]}';

    /* When */
    const hours = parseWorkingHours(set);
    const none = parseWorkingHours('{"workingHours": null}');

    /* Then */
    assert.deepEqual(hours, {days: [1, 2], startMinute: 8 * 60 + 30, endMinute: 18 * 60});
    assert.equal(describeWorkingHours(hours!), 'Mon, Tue 08:30–18:00');
    assert.equal(none, DEFAULT_WORKING_HOURS);
    assert.equal(describeWorkingHours(DEFAULT_WORKING_HOURS), 'Mon, Tue, Wed, Thu, Fri 09:00–17:00');
});

test('an unavailable calendar or an unreadable answer gives no hours to keep', () => {
    /* When */
    const unavailable = parseWorkingHours('{"calendar": "unavailable"}');
    const prose = parseWorkingHours('They seem to work mornings.');

    /* Then */
    assert.equal(unavailable, null);
    assert.equal(prose, null);
});

test('working time is inside a stretch, not before nine, at five or on the weekend', () => {
    /* When */
    const at = [friday(9), friday(16, 59), friday(17), friday(8, 59), new Date(2026, 11, 19, 11).getTime()];

    /* Then */
    assert.deepEqual(
        at.map((t) => isWorkingTime(DEFAULT_WORKING_HOURS, t)),
        [true, true, false, false, false],
    );
});

function fakeLook(...answers: WorkerLookResult[]) {
    const asked: WorkerLookRequest[] = [];
    return {
        asked,
        look: async (request: WorkerLookRequest): Promise<WorkerLookResult> => {
            asked.push(request);
            return answers.shift() ?? {error: 'no answer left'};
        },
    };
}

test('the hours are read once through the worker\u2019s look and kept for half a day', async () => {
    /* Given */
    let now = monday(9);
    const look = fakeLook(
        {ok: true, text: '{"workingHours": [{"day": "monday", "start": "10:00", "end": "16:00"}]}', costUsd: 0.01},
        {ok: true, text: '{"workingHours": null}', costUsd: 0.01},
    );
    const hours = new CalendarWorkingHours({look, worker: 'secretary', clock: {now: () => now}, log: silentLog});

    /* When */
    const first = await hours.read();
    now += KEEP_MS - 1;
    const kept = await hours.read();
    now += 1;
    const again = await hours.read();

    /* Then */
    assert.deepEqual(first, {days: [1], startMinute: 600, endMinute: 960});
    assert.equal(kept, first);
    assert.equal(again, DEFAULT_WORKING_HOURS);
    assert.equal(look.asked.length, 2);
    assert.equal(look.asked[0]!.worker, 'secretary');
});

test('a failed read stands in the default and asks again after an hour', async () => {
    /* Given */
    let now = monday(9);
    const look = fakeLook({error: 'Out of share till Mon'}, {ok: true, text: '{"workingHours": null}', costUsd: 0.01});
    const hours = new CalendarWorkingHours({look, worker: 'secretary', clock: {now: () => now}, log: silentLog});

    /* When */
    const failed = await hours.read();
    await hours.read();
    now += RETRY_MS;
    await hours.read();

    /* Then */
    assert.equal(failed, DEFAULT_WORKING_HOURS);
    assert.equal(look.asked.length, 2);
});
