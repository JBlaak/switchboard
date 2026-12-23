/** The review page's GitHub, with a `gh` that only records what it was asked. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {GhCli, type GhResult} from '../src/infrastructure/github/gh-cli';
import type {UserReview} from '../src/domain/workforce/review-actions';
import {BASE, HEAD} from './support/review-page';

function gh(result: Partial<GhResult>) {
    const calls: string[][] = [];
    const bodies: unknown[] = [];
    const cli = new GhCli({
        run: (args) => {
            calls.push([...args]);
            const input = args.indexOf('--input');
            if (input >= 0) bodies.push(JSON.parse(readFileSync(args[input + 1], 'utf8')));
            return Promise.resolve({missing: false, code: 0, stdout: '', stderr: '', ...result});
        },
    });
    return {cli, calls, bodies};
}

const REVIEW: UserReview = {
    headSha: HEAD,
    verdict: 'APPROVE',
    body: '',
    comments: [
        {path: 'src/a.ts', line: 4, startLine: 2, body: 'Both.'},
        {path: 'src/a.ts', line: 9, startLine: null, body: 'This.'},
    ],
};

test('the review is one request on the commit the user read', async () => {
    /* Given */
    const {cli, calls, bodies} = gh({stdout: '{"html_url":"https://github.com/acme/web/pull/7#r1"}'});

    /* When */
    const answer = await cli.submitUserReview('acme/web', 7, REVIEW);

    /* Then */
    assert.deepEqual(answer, {kind: 'posted', url: 'https://github.com/acme/web/pull/7#r1'});
    assert.equal(calls.length, 1);
    assert.equal(calls[0][3], 'repos/acme/web/pulls/7/reviews');
    assert.deepEqual(bodies, [
        {
            commit_id: HEAD,
            event: 'APPROVE',
            comments: [
                {path: 'src/a.ts', line: 4, side: 'RIGHT', start_line: 2, start_side: 'RIGHT', body: 'Both.'},
                {path: 'src/a.ts', line: 9, side: 'RIGHT', body: 'This.'},
            ],
        },
    ]);
});

test('only an answer from GitHub says a review was not posted', async () => {
    /* Given */
    const results: Partial<GhResult>[] = [
        {code: 1, stderr: 'gh: Unprocessable Entity (HTTP 422)'},
        {code: null, missing: true},
        {code: 1, stderr: 'gh: Bad gateway (HTTP 502)'},
        {code: null, stderr: ''},
        {code: 1, stderr: 'read: connection reset by peer'},
    ];

    /* When */
    const kinds: string[] = [];
    for (const result of results) {
        const {cli, calls} = gh(result);
        kinds.push((await cli.submitUserReview('acme/web', 7, REVIEW)).kind);
        assert.equal(calls.length, 1);
    }

    /* Then */
    assert.deepEqual(kinds, ['refused', 'refused', 'unanswered', 'unanswered', 'unanswered']);
});

test("a worker's own review still cannot approve", async () => {
    /* Given */
    const {cli, calls} = gh({});

    /* When */
    const answer = await cli.postReview('acme/web', 7, {
        headSha: HEAD,
        summary: 'Good.',
        verdict: 'APPROVE' as never,
        comments: [],
    });

    /* Then */
    assert.equal(answer.ok, false);
    assert.equal(calls.length, 0);
});

test('the compared files read as the page shows them', async () => {
    /* Given */
    const {cli, calls} = gh({
        stdout: JSON.stringify([
            {filename: 'b.ts', previous_filename: 'a.ts', status: 'renamed', additions: 1, deletions: 2, patch: '@@'},
            {filename: 'x.png', status: 'changed', additions: 0, deletions: 0},
        ]),
    });

    /* When */
    const files = await cli.comparedFiles('acme/web', BASE, HEAD);
    const unsafe = await cli.comparedFiles('acme/web', '../../x', HEAD);

    /* Then */
    assert.deepEqual(files, [
        {path: 'b.ts', previousPath: 'a.ts', status: 'renamed', additions: 1, deletions: 2, patch: '@@'},
        {path: 'x.png', previousPath: null, status: 'modified', additions: 0, deletions: 0, patch: null},
    ]);
    assert.equal(unsafe, null);
    assert.equal(calls.length, 1);
});
