import {test} from 'node:test';
import assert from 'node:assert/strict';

import {SessionRegistry} from '../src/application/model/session-registry';
import {SessionLauncher} from '../src/application/services/session-launcher';
import {withSessionPrompt} from '../src/domain/launch/session-options';
import {resolveSessionPrompt} from '../src/domain/settings/settings';
import {fakeRenderer, fakeTerminals, fakeTimers, silentLog} from './support/fakes';
import type {RemoteConnectionState} from '../src/application/model/active-session';
import type {SessionLauncherDeps} from '../src/application/services/session-launcher';
import type {SessionOptions} from '../src/domain/launch/session-options';

/**
 * The session prompt (Settings → Sessions) is appended to the system prompt of
 * every Claude session Switchboard opens.
 */

function harness(sessionPrompt: string) {
    const terminals = fakeTerminals();
    const launcher = new SessionLauncher({
        registry: new SessionRegistry(),
        terminals,
        shells: {list: () => [], resolve: () => ({id: 'zsh', name: 'zsh', path: '/bin/zsh'})},
        transcripts: {listSessionIds: () => [], readSlug: () => null},
        settings: {shellProfileId: () => null},
        lifecycle: {wire() {}},
        remote: {},
        renderer: fakeRenderer(),
        questions: {settingsFor: () => null},
        git: {worktreeRoot: async (cwd: string) => cwd},
        clock: {now: () => 0},
        timers: fakeTimers(),
        log: silentLog,
        fileExists: () => true,
        sessionPrompt: () => sessionPrompt,
    } as unknown as SessionLauncherDeps);

    /** The shell command the one spawn ran. */
    const command = (): string => terminals.spawns[0].args.at(-1) as string;

    const open = (options?: SessionOptions, isNew = true) =>
        launcher.open({sessionId: 'abc', projectPath: '/repo', isNew, options});

    return {open, command};
}

test('a new session starts with the session prompt appended to its system prompt', async () => {
    /* Given */
    const h = harness('Answer in British English.');

    /* When */
    const result = await h.open({});

    /* Then */
    assert.equal(result.ok, true);
    assert.match(h.command(), /'--append-system-prompt' 'Answer in British English\.'/);
});

test('a resumed session gets the session prompt again', async () => {
    /* Given */
    const h = harness('Answer in British English.');

    /* When */
    await h.open(undefined, false);

    /* Then */
    assert.match(h.command(), /'--resume' 'abc' '--append-system-prompt' 'Answer in British English\.'/);
});

test('a session started with no options still gets the session prompt', async () => {
    /* Given */
    const h = harness('Be brief.');

    /* When */
    await h.open(undefined);

    /* Then */
    assert.match(h.command(), /'--append-system-prompt' 'Be brief\.'/);
});

test('without a session prompt no system prompt is appended', async () => {
    /* Given */
    const h = harness('   ');

    /* When */
    await h.open({});

    /* Then */
    assert.doesNotMatch(h.command(), /--append-system-prompt/);
});

test('a plain terminal gets no session prompt', async () => {
    /* Given */
    const h = harness('Be brief.');

    /* When */
    await h.open({type: 'terminal'});

    /* Then */
    assert.doesNotMatch(h.command() ?? '', /Be brief/);
});

test('the session prompt goes after a launch’s own appended prompt', () => {
    /* Given */
    const options: SessionOptions = {appendSystemPrompt: 'Work on issue #12.', chrome: true};

    /* When */
    const merged = withSessionPrompt(options, '  Be brief.  ');

    /* Then */
    assert.deepEqual(merged, {appendSystemPrompt: 'Work on issue #12.\n\nBe brief.', chrome: true});
});

test('a blank session prompt leaves the options as they were', () => {
    /* Given */
    const options: SessionOptions = {chrome: true};

    /* When */
    const merged = withSessionPrompt(options, '\n ');

    /* Then */
    assert.equal(merged, options);
});

test('the stored session prompt is read trimmed, and anything but text is none', () => {
    /* Given */
    const stored = [{sessionPrompt: '  Be brief.\n'}, {sessionPrompt: 42}, {}, null];

    /* When */
    const resolved = stored.map(resolveSessionPrompt);

    /* Then */
    assert.deepEqual(resolved, ['Be brief.', '', '', '']);
});

test('a session on a legacy ssh remote is dialled with the session prompt, a remote shell without it', async () => {
    /* Given */
    const dialled: (string | undefined)[] = [];
    const launcher = new SessionLauncher({
        registry: new SessionRegistry(),
        shells: {list: () => [], resolve: () => ({id: 'zsh', name: 'zsh', path: '/bin/zsh'})},
        settings: {
            shellProfileId: () => null,
            touchRemoteSession: (_path: string, _id: string, kind: string) => ({kind}),
        },
        lifecycle: {wire() {}},
        remote: {
            spawn: (_id: string, state: RemoteConnectionState) => {
                dialled.push(state.appendSystemPrompt);
                return {};
            },
            sendStatus() {},
        },
        renderer: fakeRenderer(),
        clock: {now: () => 0},
        log: silentLog,
        sessionPrompt: () => 'Be brief.',
    } as unknown as SessionLauncherDeps);
    const open = (sessionId: string, remoteKind: string) =>
        launcher.open({
            sessionId,
            projectPath: 'ssh://pi@pi.local/~/site',
            isNew: true,
            options: {type: 'remote', remoteKind},
        });

    /* When */
    await open('a', 'claude');
    await open('b', 'shell');

    /* Then */
    assert.deepEqual(dialled, ['Be brief.', undefined]);
});
