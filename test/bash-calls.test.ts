import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {ActiveSession} from '../src/application/model/active-session';
import {SessionRegistry} from '../src/application/model/session-registry';
import {BashCallLog} from '../src/application/services/bash-call-log';
import {BashCalls, lastSentenceInTranscript, parseBashHook} from '../src/domain/onepassword/bash-calls';
import {QUESTION_HOOK_TOKEN_HEADER, questionHookSettings} from '../src/domain/questions/question';
import {QuestionHookServer} from '../src/infrastructure/http/question-hook-server';
import {fakePty, silentLog} from './support/fakes';

/**
 * The Bash calls each session has running, which say why it asks 1Password
 * for Touch ID.
 */

function hook(event: string, command: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        hook_event_name: event,
        tool_name: 'Bash',
        tool_use_id: extra.id ?? 'tu-1',
        tool_input: {command, description: extra.description, run_in_background: extra.background},
        transcript_path: extra.transcript,
    };
}

test('a Bash hook parses for PreToolUse, PostToolUse and PostToolUseFailure only', () => {
    /* Then */
    assert.deepEqual(parseBashHook(hook('PreToolUse', 'op read x', {description: '  Read  the token '})), {
        event: 'PreToolUse',
        toolUseId: 'tu-1',
        command: 'op read x',
        description: 'Read the token',
        agent: undefined,
        background: false,
        transcriptPath: null,
    });
    assert.equal(parseBashHook(hook('PostToolUseFailure', 'x'))?.event, 'PostToolUseFailure');
    assert.equal(parseBashHook({...hook('PreToolUse', 'x'), tool_name: 'Read'}), null);
    assert.equal(parseBashHook(hook('Stop', 'x')), null);
});

test('the call that runs an op is the one whose command holds it, of several running', () => {
    /* Given */
    const calls = new BashCalls();
    calls.started(
        parseBashHook(hook('PreToolUse', 'op read op://a/b/c', {id: '1', description: 'Read a'}))!,
        undefined,
    );
    calls.started(parseBashHook(hook('PreToolUse', 'npm test', {id: '2', description: 'Run tests'}))!, undefined);

    /* Then */
    assert.equal(calls.running('/opt/homebrew/bin/op read op://a/b/c')?.description, 'Read a');
    assert.equal(calls.running('/usr/bin/ssh git@github.com')?.description, 'Run tests');
});

test('an ssh is put down to the call that runs git, scp or rsync', () => {
    /* Given */
    const calls = new BashCalls();
    calls.started(
        parseBashHook(hook('PreToolUse', 'git push origin main', {id: '1', description: 'Push'}))!,
        undefined,
    );
    calls.started(parseBashHook(hook('PreToolUse', 'sleep 5', {id: '2', description: 'Wait'}))!, undefined);

    /* Then */
    assert.equal(calls.running('/usr/bin/ssh git@github.com git-receive-pack x')?.description, 'Push');
});

test('a call ends by its id, a background call stays, and a turn moving on clears the rest', () => {
    /* Given */
    const calls = new BashCalls();
    calls.started(parseBashHook(hook('PreToolUse', 'op read x', {id: '1'}))!, undefined);
    calls.started(parseBashHook(hook('PreToolUse', 'op read x', {id: '2'}))!, undefined);
    calls.started(parseBashHook(hook('PreToolUse', 'op run -- server', {id: '3', background: true}))!, undefined);

    /* When */
    calls.ended(parseBashHook(hook('PostToolUse', 'op read x', {id: '2'}))!);
    calls.ended(parseBashHook(hook('PostToolUse', 'op run -- server', {id: '3', background: true}))!);
    const afterEnds = calls.size;
    calls.turnMoved();

    /* Then */
    assert.equal(afterEnds, 2);
    assert.equal(calls.size, 1);
    assert.equal(calls.running('op run -- server')?.command, 'op run -- server');
});

test("Claude's last sentence comes from the newest text before the call, not past a prompt", () => {
    /* Given */
    const assistant = (text: string) => JSON.stringify({type: 'assistant', message: {content: [{type: 'text', text}]}});
    const toolResult = JSON.stringify({type: 'user', message: {content: [{type: 'tool_result', content: 'ok'}]}});
    const prompt = JSON.stringify({type: 'user', message: {content: 'go on'}});

    /* Then */
    assert.equal(
        lastSentenceInTranscript(['{cut', assistant('First. I will read the token now.'), toolResult]),
        'I will read the token now.',
    );
    assert.equal(lastSentenceInTranscript([assistant('Old.'), prompt]), undefined);
});

test('the log keeps the sentence only for a call without a description', () => {
    /* Given */
    const registry = new SessionRegistry();
    registry.add('s1', session());
    const transcript = JSON.stringify({type: 'assistant', message: {content: [{type: 'text', text: 'Reading it.'}]}});
    const log = new BashCallLog({registry, transcripts: {read: () => transcript}});

    /* When */
    log.hear('s1', parseBashHook(hook('PreToolUse', 'op read x', {id: '1', transcript: '/t.jsonl'}))!);

    /* Then */
    assert.equal(log.running('s1', 'op read x')?.sentence, 'Reading it.');
});

test('the hook settings send Bash calls quietly to the bash route as they start and end', () => {
    /* When */
    const settings = JSON.parse(
        questionHookSettings({ask: 'a', stop: 's', prompt: 'p', subagent: 'g', bash: 'http://h/bash/1'}, 'tok'),
    );

    /* Then */
    for (const event of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']) {
        const bash = settings.hooks[event].find((entry: {matcher?: string}) => entry.matcher === 'Bash');
        assert.equal(bash.hooks[0].url, 'http://h/bash/1', event);
        assert.equal(bash.hooks[0].statusMessage, undefined, event);
        assert.ok(bash.hooks[0].timeout <= 10, event);
    }
    const without = JSON.parse(questionHookSettings({ask: 'a', stop: 's', prompt: 'p', subagent: 'g'}, 'tok'));
    assert.equal(without.hooks.PostToolUse, undefined);
});

test('the bash route answers at once and tells the log', async () => {
    /* Given */
    const heard: string[] = [];
    const server = new QuestionHookServer({
        receiver: {
            receive: () => ({withdraw() {}}),
            turnEnded() {},
            promptSubmitted() {},
            subagentChanged() {},
        },
        bashCalls: {
            hear: (launchId, event) => heard.push(`${launchId}:${event.event}:${event.command}`),
            turnMoved: (launchId) => heard.push(`${launchId}:turn`),
            agentStopped() {},
        },
        log: silentLog,
    });
    await server.start();

    try {
        /* When */
        const reply = await post(server, '/bash/s1', hook('PreToolUse', 'op read x'));
        await post(server, '/prompt/s1', {hook_event_name: 'UserPromptSubmit', prompt: 'hi'});

        /* Then */
        assert.deepEqual(reply, {});
        assert.deepEqual(heard, ['s1:PreToolUse:op read x', 's1:turn']);
    } finally {
        await server.stop();
    }
});

function session(): ActiveSession {
    return new ActiveSession({
        pty: fakePty(),
        projectPath: '/p',
        projectFolder: null,
        knownTranscriptIds: null,
        sessionSlug: null,
        isPlainTerminal: false,
        remote: null,
        openedAt: 0,
    });
}

function post(server: QuestionHookServer, path: string, body: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const request = http.request(
            `${server.url}${path}`,
            {method: 'POST', headers: {'content-type': 'application/json', [QUESTION_HOOK_TOKEN_HEADER]: server.token}},
            (response) => {
                let text = '';
                response.on('data', (chunk) => (text += chunk));
                response.on('end', () => resolve(text ? JSON.parse(text) : null));
            },
        );
        request.on('error', reject);
        request.end(JSON.stringify(body));
    });
}
