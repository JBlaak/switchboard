/** The sweep of the Reviewer's scratch worktrees, and what the board says of her: fake git and notes. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ReviewWorktreeSweep} from '../src/application/services/workforce/review-worktree-sweep';
import {workforceView} from '../src/domain/workforce/view';
import {silentLog} from './support/fakes';
import type {Note} from '../src/domain/workforce/notes';

const NOW = new Date(2026, 11, 23, 12, 0, 0).getTime();
const AT = '/code/web/.claude/worktrees/';
const tree = (stamp: string) => `${AT}worker-reviewer-${stamp}`;

function note(extra: Partial<Note>, worktree: string | null = null): Note {
    return {
        id: 'n',
        worker: 'reviewer',
        kind: 'prepared',
        title: '',
        detail: '',
        draft: {kind: 'story', owner: 'own', repository: 'acme/web', number: 7, headSha: 'a', story: null, worktree},
        source: null,
        sessionId: null,
        createdAt: NOW,
        answeredAt: null,
        state: 'for-you',
        outcome: null,
        sentLink: null,
        reason: null,
        changes: [],
        redrafting: false,
        memoryDiff: null,
        ...extra,
    };
}

function sweepOf(paths: string[], notes: Note[], sessionPaths: string[] = [], refuse: string[] = []) {
    const removed: string[] = [];
    const branches: string[] = [];
    const sweep = new ReviewWorktreeSweep({
        workforce: {history: () => notes},
        checkoutOf: () => Promise.resolve('/code/web'),
        git: {
            worktrees: () => Promise.resolve(paths.map((path) => ({path}) as never)),
            removeWorktree: (_repository, path) => {
                if (refuse.includes(path)) return Promise.resolve({ok: false, reason: 'it has changes'});
                removed.push(path);
                return Promise.resolve({ok: true});
            },
            deleteBranch: (_repository, branch) => {
                branches.push(branch);
                return Promise.resolve({ok: true});
            },
        },
        sessionPaths: () => sessionPaths,
        clock: {now: () => NOW},
        log: silentLog,
    });
    return {sweep, removed, branches};
}

test('an old worktree of hers goes with its branch; every other one stays', async () => {
    /* Given */
    const old = tree('20261220-101500');
    const waiting = tree('20261220-111500');
    const taken = tree('20261220-121500');
    const used = tree('20261220-131500');
    const fresh = tree('20261223-111500');
    const others = ['/code/web', `${AT}my-feature`, `${AT}worker-runner-20261220-101500`];
    const {sweep, removed, branches} = sweepOf(
        [old, waiting, taken, used, fresh, ...others],
        [note({}, waiting), note({state: 'done', outcome: 'taken-over'}, taken), note({state: 'done'}, old)],
        [`${used}/packages/app`],
    );
    /* When */
    await sweep.sweep();
    /* Then */
    assert.deepEqual(removed, [old]);
    assert.deepEqual(branches, ['worker/reviewer-20261220-101500']);
});

test('a worktree git will not remove keeps its branch', async () => {
    /* Given */
    const dirty = tree('20261220-101500');
    const {sweep, removed, branches} = sweepOf([dirty], [note({state: 'done'}, dirty)], [], [dirty]);
    /* When */
    await sweep.sweep();
    /* Then */
    assert.deepEqual([removed, branches], [[], []]);
});

test('the board says what she holds back and which note she is preparing', () => {
    /* Given */
    const reviewer = {held: 'Not ready yet: 1 draft', isPreparing: (_: string, number: number) => number === 7};
    /* When */
    const hired = workforceView(['reviewer'], [note({})], [], NOW, undefined, undefined, undefined, reviewer);
    const alone = workforceView(['reviewer'], [note({})], [], NOW);
    /* Then */
    assert.equal(hired.reviewHeld, 'Not ready yet: 1 draft');
    assert.equal(hired.forYou[0]!.redrafting, true);
    assert.equal(alone.reviewHeld, undefined);
    assert.equal(alone.forYou[0]!.redrafting, false);
});
