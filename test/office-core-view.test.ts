import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {officeModelOf, officeViewOfCore} from '../src/domain/office/model';
import {EMPTY_WORKFORCE_VIEW} from '../src/domain/workforce/view';
import type {WorkforceView} from '../src/domain/workforce/view';
import type {Note} from '../src/domain/workforce/notes';

describe('officeViewOfCore', () => {
    it('keeps the office hidden while the core says no new job is hired', () => {
        /* Given */
        const core: WorkforceView = EMPTY_WORKFORCE_VIEW;

        /* When */
        const model = officeModelOf(officeViewOfCore(core), []);

        /* Then */
        assert.equal(model.shown, false);
    });

    it('seats every hired worker and marks those with a note up', () => {
        /* Given */
        const core: WorkforceView = {
            ...EMPTY_WORKFORCE_VIEW,
            officeShown: true,
            workers: [
                {job: 'merge', name: 'Pax', title: 'Merge manager', manager: true, status: 'Landing #556'},
                {job: 'reviewer', name: 'Patricia', title: 'Reviewer', manager: false, status: 'Reading #812'},
            ] as unknown as WorkforceView['workers'],
            forYou: [{worker: 'reviewer'} as Note],
        };

        /* When */
        const model = officeModelOf(officeViewOfCore(core), []);

        /* Then */
        assert.equal(model.shown, true);
        assert.deepEqual(
            model.workers.map((worker) => [worker.id, worker.status, worker.state]),
            [
                ['merge', 'Landing #556', 'idle'],
                ['reviewer', 'Reading #812', 'note'],
            ],
        );
    });

    it('turns a break by hand into the office break with its end', () => {
        /* Given */
        const core: WorkforceView = {
            ...EMPTY_WORKFORCE_VIEW,
            officeShown: true,
            break: {on: true, reason: 'by-hand', until: 1234},
        };

        /* When */
        const model = officeModelOf(officeViewOfCore(core), []);

        /* Then */
        assert.deepEqual(model.break, {on: true, reason: 'hand', until: 1234});
    });
});
