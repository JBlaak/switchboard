/** Unified diffs for worker memory (#571): made, read back and applied, forgiving about line numbers only. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyUnifiedDiff, parseUnifiedDiff, unifiedDiff} from '../src/domain/workforce/unified-diff';

const BEFORE = ['# Memory', '', '## Learned', '', '- one', '- two', '- three', '- four', '- five', ''].join('\n');

function applied(original: string, diff: string): string {
    const result = applyUnifiedDiff(original, diff);
    if ('error' in result) assert.fail(result.error);
    return result.text;
}

test('a diff made between two texts turns the first into the second', () => {
    /* Given */
    const after = BEFORE.replace('- two\n', '').replace('- five\n', '- five\n- six\n');

    /* When */
    const diff = unifiedDiff('general.md', BEFORE, after);

    /* Then */
    assert.match(diff, /^--- a\/general\.md\n\+\+\+ b\/general\.md\n@@ -/);
    assert.match(diff, /^-- two$/m);
    assert.match(diff, /^\+- six$/m);
    assert.equal(applied(BEFORE, diff), after);
});

test('two texts that are the same make no diff', () => {
    /* When */
    const diff = unifiedDiff('general.md', BEFORE, BEFORE);

    /* Then */
    assert.equal(diff, '');
});

test('changes far apart make separate hunks, and both apply', () => {
    /* Given */
    const long = Array.from({length: 40}, (_, i) => `- line ${i}`).join('\n') + '\n';
    const after = long.replace('- line 2\n', '- line two\n').replace('- line 35\n', '- line thirty-five\n');

    /* When */
    const diff = unifiedDiff('general.md', long, after);

    /* Then */
    assert.equal((diff.match(/^@@ /gm) ?? []).length, 2);
    assert.equal(applied(long, diff), after);
});

test('a diff into an empty file adds its lines', () => {
    /* Given */
    const after = '# New\n- a line\n';

    /* When */
    const diff = unifiedDiff('owner-repo.md', '', after);

    /* Then */
    assert.equal(applied('', diff), after);
});

test('a hunk whose line numbers are off still applies where its lines are', () => {
    /* Given */
    const diff = ['@@ -1,3 +1,3 @@', ' - three', '-- four', '+- FOUR', ' - five'].join('\n');

    /* When */
    const text = applied(BEFORE, diff);

    /* Then */
    assert.match(text, /^- FOUR$/m);
    assert.doesNotMatch(text, /^- four$/m);
});

test('a hunk whose lines are no longer in the file does not apply', () => {
    /* Given */
    const diff = ['@@ -5,2 +5,2 @@', ' - one', '-- seven', '+- SEVEN'].join('\n');

    /* When */
    const result = applyUnifiedDiff(BEFORE, diff);

    /* Then */
    assert.deepEqual(result, {error: 'The change no longer fits the file: it was edited since.'});
});

test('text that is not a diff, or a diff changing nothing, is not read as one', () => {
    /* When */
    const prose = parseUnifiedDiff('@@ -1 +1 @@\nhello there');
    const empty = parseUnifiedDiff('--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n same');

    /* Then */
    assert.ok('error' in prose);
    assert.deepEqual(empty, {error: 'That diff changes nothing.'});
});

test('a diff covering two files is refused', () => {
    /* Given */
    const diff = ['--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a', '+b', '--- a/y', '+++ b/y', '@@ -1 +1 @@', '-c', '+d'];

    /* When */
    const result = parseUnifiedDiff(diff.join('\n'));

    /* Then */
    assert.deepEqual(result, {error: 'A memory change covers one file only.'});
});
