/** The break service (#570): power, sleep and the user's buttons, with a fake clock, timers and power source. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    BreakService,
    WORKFORCE_LAST_LOOKS_KEY,
    WORKFORCE_VACATION_KEY,
} from '../src/application/services/workforce/break-service';
import {fakeTimers, silentLog} from './support/fakes';
import {memorySettings} from './support/workforce';
import type {BreakState} from '../src/domain/workforce/break';

/** 20 December 2026 at `hour`:`minute`, local time. */
const at = (hour: number, minute = 0, day = 20) => new Date(2026, 11, day, hour, minute).getTime();
const MINUTE = 60_000;

function world({office = true, now = at(15)} = {}) {
    const clock = {at: now, now: () => clock.at};
    const timers = fakeTimers();
    const settings = memorySettings();
    const hired = {office};
    const breaks = new BreakService({officeShown: () => hired.office, settings, clock, timers, log: silentLog});
    const changes: BreakState[] = [];
    let ended = 0;
    breaks.onChanged((state) => changes.push(state));
    breaks.onBreakEnded(() => ended++);
    /** The fake power source: what `followPowerSource` would say. */
    const power = (onBattery: boolean) => breaks.powerChanged(onBattery);
    return {breaks, clock, timers, settings, hired, changes, ended: () => ended, power};
}

test('with no new job hired, going on battery is no break and tells nobody', () => {
    /* Given */
    const w = world({office: false});

    /* When */
    w.power(true);
    w.breaks.startBreak();

    /* Then */
    assert.equal(w.breaks.breakNow(), false);
    assert.deepEqual(w.changes, []);
});

test('with the office shown, going on battery starts a break and plugging in ends it', () => {
    /* Given */
    const w = world();

    /* When */
    w.power(true);
    const during = w.breaks.breakNow();
    w.power(false);

    /* Then */
    assert.equal(during, true);
    assert.deepEqual(
        w.changes.map((state) => state.reason),
        ['battery', null],
    );
    assert.equal(w.ended(), 1);
});

test('the office appearing on battery starts on a break', () => {
    /* Given */
    const w = world({office: false});
    w.power(true);

    /* When */
    w.hired.office = true;
    w.breaks.officeChanged();

    /* Then */
    assert.deepEqual(w.breaks.state(), {on: true, reason: 'battery', until: null});
});

test('Back to work keeps them going on battery until the Mac sleeps', () => {
    /* Given */
    const w = world();
    w.power(true);

    /* When */
    w.breaks.backToWork();
    const working = w.breaks.breakNow();
    w.breaks.slept();
    w.breaks.woke();

    /* Then */
    assert.equal(working, false);
    assert.equal(w.breaks.breakNow(), true);
    assert.equal(w.ended(), 1);
});

test('a break by hand ends at 08:00 on its timer, and its end is told once', () => {
    /* Given */
    const w = world();
    w.breaks.startBreak();
    const started = w.breaks.state();

    /* When */
    w.clock.at = at(8, 0, 21);
    w.timers.tick();

    /* Then */
    assert.deepEqual(started, {on: true, reason: 'by-hand', until: at(8, 0, 21)});
    assert.equal(w.breaks.breakNow(), false);
    assert.equal(w.ended(), 1);
    assert.equal(w.timers.pending, 0);
});

test('a break by hand that ran out while the Mac slept ends on wake', () => {
    /* Given */
    const w = world();
    w.breaks.startBreak();
    w.breaks.slept();

    /* When */
    w.clock.at = at(9, 30, 21);
    w.breaks.woke();

    /* Then */
    assert.equal(w.breaks.breakNow(), false);
    assert.equal(w.ended(), 1);
});

test('a break by hand ending on battery goes straight into a battery break, not an end', () => {
    /* Given */
    const w = world();
    w.breaks.startBreak();
    w.power(true);

    /* When */
    w.clock.at = at(8, 0, 21);
    w.timers.tick();

    /* Then */
    assert.equal(w.breaks.state().reason, 'battery');
    assert.equal(w.ended(), 0);
});

test('after a break a worker owes one look only when it last looked at least its usual interval ago', () => {
    /* Given */
    const w = world();
    w.breaks.lookedAt('reviewer', at(14));
    w.breaks.lookedAt('runner', at(14, 50));
    w.power(true);
    w.clock.at = at(15, 10);
    w.power(false);

    /* When */
    const reviewer = w.breaks.needsCatchUp('reviewer', 30 * MINUTE);
    const runner = w.breaks.needsCatchUp('runner', 30 * MINUTE);

    /* Then */
    assert.deepEqual([reviewer, runner], [true, false]);
});

test('last looks are kept in settings, so a restart still knows them', () => {
    /* Given */
    const w = world();

    /* When */
    w.breaks.lookedAt('reviewer');

    /* Then */
    assert.deepEqual(w.settings.values[WORKFORCE_LAST_LOOKS_KEY], {reviewer: at(15)});
    const again = new BreakService({
        officeShown: () => true,
        settings: w.settings,
        clock: w.clock,
        timers: w.timers,
        log: silentLog,
    });
    assert.equal(again.lastLook('reviewer'), at(15));
});

// ── Vacation ──

test('a vacation lasts until they are brought back, which is told once', () => {
    /* Given */
    const w = world();
    let back = 0;
    w.breaks.onVacationEnded(() => back++);
    w.breaks.startVacation();

    /* When */
    w.power(true);
    w.breaks.slept();
    w.clock.at = at(9, 0, 28);
    w.breaks.woke();
    w.breaks.startBreak();
    const aWeekLater = w.breaks.state();
    w.breaks.backToWork();

    /* Then */
    assert.deepEqual(aWeekLater, {on: true, reason: 'vacation', until: null});
    assert.equal(w.breaks.breakNow(), false);
    assert.deepEqual([w.ended(), back], [1, 1]);
});

test('the end of an ordinary break is not the end of a vacation', () => {
    /* Given */
    const w = world();
    let back = 0;
    w.breaks.onVacationEnded(() => back++);
    w.breaks.startBreak();

    /* When */
    w.breaks.backToWork();

    /* Then */
    assert.deepEqual([w.ended(), back], [1, 0]);
});

test('a vacation goes on after a restart, until they are brought back', () => {
    /* Given */
    const w = world();
    w.breaks.startVacation();
    const restarted = () =>
        new BreakService({
            officeShown: () => true,
            settings: w.settings,
            clock: w.clock,
            timers: w.timers,
            log: silentLog,
        });

    /* When */
    const again = restarted();
    again.officeChanged();
    const stillAway = again.state().reason;
    again.backToWork();
    const afterReturn = restarted();
    afterReturn.officeChanged();

    /* Then */
    assert.equal(w.settings.values[WORKFORCE_VACATION_KEY], false);
    assert.equal(stillAway, 'vacation');
    assert.equal(afterReturn.breakNow(), false);
});

test('letting the last hire go ends the vacation, so the next hire starts working', () => {
    /* Given */
    const w = world();
    w.breaks.startVacation();

    /* When */
    w.hired.office = false;
    w.breaks.officeChanged();
    w.hired.office = true;
    w.breaks.officeChanged();

    /* Then */
    assert.equal(w.breaks.breakNow(), false);
});

test('with no new job hired there is no vacation to start', () => {
    /* Given */
    const w = world({office: false});

    /* When */
    w.breaks.startVacation();

    /* Then */
    assert.equal(w.breaks.breakNow(), false);
    assert.equal(w.settings.values[WORKFORCE_VACATION_KEY], undefined);
});
