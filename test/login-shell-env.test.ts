import {test} from 'node:test';
import assert from 'node:assert/strict';

import {
    loginShellEnv,
    pathFromShellOutput,
    sshAuthSockFromShellOutput,
    withFallbackPath,
} from '../src/infrastructure/shell/login-shell-env';
import type {ShellRunner} from '../src/infrastructure/shell/login-shell-env';

test('the login PATH is read from between the markers, whatever the shell printed around it', () => {
    /* Given */
    const output = 'Welcome back!\n__SWITCHBOARD_PATH__/opt/homebrew/bin:/usr/bin\n__SWITCHBOARD_PATH__bye\n';

    /* When */
    const loginPath = pathFromShellOutput(output);

    /* Then */
    assert.equal(loginPath, '/opt/homebrew/bin:/usr/bin');
});

test('output without markers yields no login PATH', () => {
    /* When */
    const loginPath = pathFromShellOutput('no markers here');

    /* Then */
    assert.equal(loginPath, null);
});

test('an empty PATH between the markers yields no login PATH', () => {
    /* When */
    const loginPath = pathFromShellOutput('__SWITCHBOARD_PATH____SWITCHBOARD_PATH__');

    /* Then */
    assert.equal(loginPath, null);
});

test("without a login PATH, Homebrew's directories are added to the one the app has", () => {
    /* When */
    const neither = withFallbackPath('/usr/bin:/bin');
    const oneAlready = withFallbackPath('/usr/local/bin:/usr/bin');
    const none = withFallbackPath(undefined);

    /* Then */
    assert.equal(neither, '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin');
    assert.equal(oneAlready, '/usr/local/bin:/usr/bin:/opt/homebrew/bin');
    assert.equal(none, '/opt/homebrew/bin:/usr/local/bin');
});

test("the login shell's SSH agent is read from between its own markers, next to the PATH", () => {
    /* Given */
    const output =
        '__SWITCHBOARD_PATH__/usr/bin__SWITCHBOARD_PATH__' +
        '__SWITCHBOARD_SSH_AUTH_SOCK__/Users/me/Library/Group Containers/1password/t/agent.sock\n__SWITCHBOARD_SSH_AUTH_SOCK__';

    /* When */
    const sshAuthSock = sshAuthSockFromShellOutput(output);
    const loginPath = pathFromShellOutput(output);

    /* Then */
    assert.equal(sshAuthSock, '/Users/me/Library/Group Containers/1password/t/agent.sock');
    assert.equal(loginPath, '/usr/bin');
});

test('a login shell without an SSH agent yields none', () => {
    /* When */
    const sshAuthSock = sshAuthSockFromShellOutput(
        '__SWITCHBOARD_PATH__/usr/bin__SWITCHBOARD_PATH__' +
            '__SWITCHBOARD_SSH_AUTH_SOCK____SWITCHBOARD_SSH_AUTH_SOCK__',
    );

    /* Then */
    assert.equal(sshAuthSock, null);
});

test("without a login PATH, Claude's own installer directory under home is added too", () => {
    /* When */
    const withHome = withFallbackPath('/usr/bin', '/Users/me');
    const alreadyThere = withFallbackPath('/Users/me/.local/bin:/usr/bin', '/Users/me');

    /* Then */
    assert.equal(withHome, '/usr/bin:/opt/homebrew/bin:/usr/local/bin:/Users/me/.local/bin');
    assert.equal(alreadyThere, '/Users/me/.local/bin:/usr/bin:/opt/homebrew/bin:/usr/local/bin');
});

const silent = {info() {}, warn() {}, error() {}, debug() {}} as never;

function scriptedShell(answers: Array<{err: Error | null; stdout: string}>): {run: ShellRunner; calls: () => number} {
    let calls = 0;
    const run: ShellRunner = (_shell, _args, _env, done) => {
        const answer = answers[Math.min(calls, answers.length - 1)];
        calls++;
        done(answer.err, answer.stdout);
    };
    return {run, calls: () => calls};
}

test('a failed login shell read is not remembered: the next call asks the shell again', async () => {
    /* Given */
    const shell = scriptedShell([
        {err: new Error('Command failed'), stdout: ''},
        {err: null, stdout: '__SWITCHBOARD_PATH__/Users/me/.local/bin:/usr/bin__SWITCHBOARD_PATH__'},
    ]);
    const env = loginShellEnv(() => '/bin/zsh', {PATH: '/usr/bin', HOME: '/Users/me'}, silent, shell.run);

    /* When */
    const first = await env();
    const second = await env();

    /* Then */
    assert.equal(first.PATH, '/usr/bin:/opt/homebrew/bin:/usr/local/bin:/Users/me/.local/bin');
    assert.equal(second.PATH, '/Users/me/.local/bin:/usr/bin');
    assert.equal(shell.calls(), 2);
});

test('a login shell read that worked is remembered', async () => {
    /* Given */
    const shell = scriptedShell([{err: null, stdout: '__SWITCHBOARD_PATH__/opt/homebrew/bin:/usr/bin__SWITCHBOARD_PATH__'}]);
    const env = loginShellEnv(() => '/bin/zsh', {PATH: '/usr/bin'}, silent, shell.run);

    /* When */
    await env();
    const second = await env();

    /* Then */
    assert.equal(second.PATH, '/opt/homebrew/bin:/usr/bin');
    assert.equal(shell.calls(), 1);
});
