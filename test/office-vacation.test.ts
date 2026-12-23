/** The office on vacation (domain/office/vacation): who goes, who stays in, and that everybody has an adventure. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HIDDEN_OFFICE, NO_BREAK, newcomers} from '../src/domain/office/model';
import {OFFICE_JOBS} from '../src/domain/office/scene';
import {ADVENTURES, officeWhileAway, returned, travellersOf} from '../src/domain/office/vacation';
import type {OfficeBreak, OfficeModel} from '../src/domain/office/model';

const VACATION: OfficeBreak = {on: true, reason: 'vacation', until: null};

function office(pause: OfficeBreak): OfficeModel {
    return {
        ...HIDDEN_OFFICE,
        shown: true,
        workers: OFFICE_JOBS.map((job) => ({id: job, job, name: job, status: '', state: 'idle'})),
        sofa: [{id: 's1', name: 'Fix login'}],
        break: pause,
    };
}

test('everyone but the Merge manager travels, each on an adventure of its own', () => {
    /* When */
    const travellers = travellersOf(office(VACATION));

    /* Then */
    assert.deepEqual(
        travellers.map(({worker}) => worker.job).sort(),
        OFFICE_JOBS.filter((job) => job !== 'merge').sort(),
    );
    assert.equal(new Set(Object.values(ADVENTURES).map(({line}) => line)).size, 7);
    assert.equal(new Set(Object.values(ADVENTURES).map(({motion}) => motion)).size, 7);
});

test('nobody travels while working or on an ordinary break', () => {
    /* When */
    const working = travellersOf(office(NO_BREAK));
    const resting = travellersOf(office({on: true, reason: 'battery', until: null}));

    /* Then */
    assert.deepEqual([working, resting], [[], []]);
});

test('while they are away only the Merge manager is at a desk, and the sofa is empty', () => {
    /* When */
    const away = officeWhileAway(office(VACATION));

    /* Then */
    assert.deepEqual(
        away.workers.map(({job}) => job),
        ['merge'],
    );
    assert.deepEqual(away.sofa, []);
});

test('brought back, everyone who was away comes in from the door', () => {
    /* Given */
    const away = officeWhileAway(office(VACATION));
    const working = office(NO_BREAK);

    /* When */
    const arriving = newcomers(away, working);

    /* Then */
    assert.equal(returned(away, working), true);
    assert.deepEqual(
        arriving,
        OFFICE_JOBS.filter((job) => job !== 'merge'),
    );
});
