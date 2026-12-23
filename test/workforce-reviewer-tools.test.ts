import assert from 'node:assert/strict';
import {test} from 'node:test';
import {jobSpec} from '../src/domain/workforce/catalogue';

test('the Reviewer reads an issue but cannot change one', () => {
    /* Given */
    const {allowedTools, deniedTools = []} = jobSpec('reviewer');
    const issue = (tools: readonly string[]) => tools.filter((tool) => tool.startsWith('Bash(gh issue'));

    /* When */
    const allowed = issue(allowedTools);
    const denied = issue(deniedTools);

    /* Then */
    assert.deepEqual(allowed, ['Bash(gh issue view:*)']);
    for (const write of ['close', 'comment', 'create', 'delete', 'edit', 'reopen', 'transfer']) {
        assert.ok(denied.includes(`Bash(gh issue ${write}:*)`), write);
    }
    assert.ok(!denied.some((tool) => /gh issue(:| view)/.test(tool)), 'a refusal would win from the allowed read');
});
