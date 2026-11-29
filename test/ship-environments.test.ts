import {test} from 'node:test';
import assert from 'node:assert/strict';

import {orderEnvironments} from '../src/domain/ship/environments';

test('environments go low to high: development, staging, production', () => {
    /* Given */
    const names = ['production', 'staging', 'development'];

    /* When */
    const ordered = orderEnvironments(names);

    /* Then */
    assert.deepEqual(ordered, [
        {name: 'development', label: 'Development'},
        {name: 'staging', label: 'Staging'},
        {name: 'production', label: 'Production'},
    ]);
});

test('PR previews, preview and review apps and branch environments are left out', () => {
    /* Given */
    const names = ['pr-123', 'app-pr-7', 'preview-feature', 'Preview', 'review-app-42', 'feature/login', 'production'];

    /* When */
    const ordered = orderEnvironments(names);

    /* Then */
    assert.deepEqual(
        ordered.map((environment) => environment.name),
        ['production'],
    );
});

test('unknown names sit before production, alphabetically', () => {
    /* Given */
    const names = ['prod', 'zeta', 'github-pages', 'qa', 'uat'];

    /* When */
    const ordered = orderEnvironments(names);

    /* Then */
    assert.deepEqual(
        ordered.map((environment) => environment.name),
        ['qa', 'uat', 'github-pages', 'zeta', 'prod'],
    );
});

test('labels are in sentence case with dashes as spaces', () => {
    /* Given */
    const names = ['github-pages', 'PRODUCTION', 'live_eu'];

    /* When */
    const labels = orderEnvironments(names).map((environment) => environment.label);

    /* Then */
    assert.deepEqual(labels, ['Github pages', 'Live eu', 'Production']);
});

test('spellings that differ only in case are one environment, the first kept', () => {
    /* Given */
    const names = ['Staging', 'staging', 'STAGING'];

    /* When */
    const ordered = orderEnvironments(names);

    /* Then */
    assert.deepEqual(ordered, [{name: 'Staging', label: 'Staging'}]);
});
