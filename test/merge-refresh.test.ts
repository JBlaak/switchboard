import {test} from 'node:test';
import assert from 'node:assert/strict';

import {refreshAfterMerge, type MergeRefreshDeps} from '../src/application/services/merge-refresh';
import type {LandedPullRequest} from '../src/domain/merge-manager/model';
import {NO_TRANSITIONS} from '../src/domain/merge-manager/transitions';

/** What a merge does to main's other caches and the renderer's views. */

function landed(repository: string, number: number): LandedPullRequest {
    return {
        key: `${repository.toLowerCase()}#${number}`,
        repository,
        number,
        title: '#' + number,
        url: `https://github.com/${repository}/pull/${number}`,
        headRef: 'branch-' + number,
        lane: 'switchboard',
        landedAt: 0,
        stage: {kind: 'merged', at: 1} as LandedPullRequest['stage'],
        setAside: null,
        errand: null,
    };
}

function setUp() {
    const said: string[] = [];
    const deps: MergeRefreshDeps = {
        overview: {forgetRepository: (repository) => said.push('overview ' + repository)},
        plans: {forgetRepository: (repository) => said.push('plans ' + repository)},
        links: {pullRequestsMerged: (urls) => said.push('links ' + urls.join(','))},
        pollNow: [() => void said.push('poll ci'), async () => void said.push('poll issues')],
        renderer: {pullRequestsMerged: (repositories) => said.push('renderer ' + repositories.join(','))},
    };
    return {said, follow: refreshAfterMerge(deps)};
}

test('a merge forgets its repository once, marks its PRs, polls now, and tells the renderer last', () => {
    /* Given */
    const {said, follow} = setUp();

    /* When */
    follow({merged: [landed('acme/web', 1), landed('Acme/Web', 2), landed('acme/api', 3)], needsYou: []});

    /* Then */
    assert.deepEqual(said, [
        'overview Acme/Web',
        'plans Acme/Web',
        'overview acme/api',
        'plans acme/api',
        'links https://github.com/acme/web/pull/1,https://github.com/Acme/Web/pull/2,https://github.com/acme/api/pull/3',
        'poll ci',
        'poll issues',
        'renderer Acme/Web,acme/api',
    ]);
});

test('a change without a merge (a PR going to Needs you) refreshes nothing', () => {
    /* Given */
    const {said, follow} = setUp();

    /* When */
    follow({...NO_TRANSITIONS, needsYou: [landed('acme/web', 1)]});

    /* Then */
    assert.deepEqual(said, []);
});
