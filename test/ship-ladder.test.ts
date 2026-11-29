import {test} from 'node:test';
import assert from 'node:assert/strict';

import {ladderOf} from '../src/domain/ship/ladder';

const FIXED = ['Idea', 'Planned', 'Building', 'PR', 'Checks', 'Approved', 'Merged'];

test('a deployments ladder has one rung per environment after Merged', () => {
    /* Given */
    const environments = [
        {name: 'staging', label: 'Staging'},
        {name: 'production', label: 'Production'},
    ];

    /* When */
    const ladder = ladderOf('deployments', environments);

    /* Then */
    assert.deepEqual(
        ladder.map((rung) => rung.label),
        [...FIXED, 'Staging', 'Production'],
    );
    assert.deepEqual(ladder[7], {kind: 'environment', label: 'Staging', environment: 'staging'});
    assert.deepEqual(ladder[8], {kind: 'environment', label: 'Production', environment: 'production'});
    assert.deepEqual(
        ladder.slice(0, 7).map((rung) => rung.kind),
        ['idea', 'planned', 'building', 'pr', 'checks', 'approved', 'merged'],
    );
});

test('a tags ladder ends in one Released rung', () => {
    /* Given */
    const environments = [{name: 'staging', label: 'Staging'}];

    /* When */
    const ladder = ladderOf('tags', environments);

    /* Then */
    assert.equal(ladder.length, 8);
    assert.deepEqual(ladder[7], {kind: 'environment', label: 'Released', environment: 'release'});
});

test('a none ladder stops at Merged', () => {
    /* Given */
    const environments = [{name: 'production', label: 'Production'}];

    /* When */
    const ladder = ladderOf('none', environments);

    /* Then */
    assert.deepEqual(
        ladder.map((rung) => rung.label),
        FIXED,
    );
});
