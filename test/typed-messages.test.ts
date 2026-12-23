/** What the user typed to a session, and searching a PR's sessions for it. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PullRequestAsks} from '../src/application/services/workforce/pull-request-asks';
import {fitMessages, typedMessages} from '../src/domain/session/typed-messages';

const user = (content: unknown, extra: object = {}) =>
    JSON.stringify({type: 'user', message: {role: 'user', content}, ...extra});

test('only what the user typed counts, not tool results, reminders, hooks or sub-agents', () => {
    /* Given */
    const lines = [
        user('Follow the system theme'),
        user([{type: 'tool_result', content: 'ok'}]),
        user('A hook said this', {isMeta: true}),
        user('Go and look', {isSidechain: true}),
        user('<task-notification>done</task-notification>'),
        user('<command-name>/task</command-name><command-args>also the icon</command-args>'),
        user([{type: 'text', text: 'And in the menu bar <system-reminder>x</system-reminder>'}, {type: 'image'}]),
        JSON.stringify({type: 'assistant', message: {role: 'assistant', content: 'the "user" asked'}}),
    ];

    /* When */
    const typed = typedMessages(lines);

    /* Then */
    assert.deepEqual(typed, ['Follow the system theme', 'also the icon', 'And in the menu bar']);
});

test('messages are cut to the first few and the newest', () => {
    /* When */
    const kept = fitMessages(['a1', 'b1', 'c1', 'd1', 'e1', 'f1', 'g1'], 12);

    /* Then */
    assert.deepEqual(kept, ['a1', 'b1', 'c1', 'd1', 'f1', 'g1']);
});

test('a transcript longer than one read is searched whole, also across a cut character', async () => {
    /* Given */
    const filler = JSON.stringify({type: 'assistant', text: '€'.repeat(300_000)});
    const text = [user('Eerst dit €'), filler, filler, filler, user('é'.repeat(20)), filler, user('Als laatste')];
    const bytes = Buffer.from(text.join('\n'));
    let reads = 0;
    const asks = new PullRequestAsks({
        sessionsOf: () => [{sessionId: 's', folder: '-code'}],
        transcripts: {
            readFrom: (_folder, _id, start, limit) => {
                reads++;
                return {text: bytes.subarray(start, start + limit).toString('utf8'), size: bytes.length};
            },
        },
    });

    /* When */
    const found = await asks.of('acme/web', 12);

    /* Then */
    assert.deepEqual(found, ['Eerst dit €', 'é'.repeat(20), 'Als laatste']);
    assert.ok(reads > 1);
});
