import {test} from 'node:test';
import assert from 'node:assert/strict';

import {TouchIdWatch, type WatchedSession} from '../src/application/services/touch-id-watch';
import {
    approvalDialog,
    DialogSettling,
    NO_REASON,
    PanelDismissal,
    panelFrame,
    RAN_BY_YOU,
    rowLines,
    shownCommand,
    touchIdNeed,
    type Process,
    type Rect,
    type TouchIdRow,
} from '../src/domain/onepassword/touch-id';
import {masked} from '../src/domain/onepassword/masked';
import {parsePs} from '../src/infrastructure/system/ps-process-table';
import type {BashCall} from '../src/domain/onepassword/bash-calls';
import {fakeTimers, silentLog} from './support/fakes';

/**
 * The Touch ID panel: which processes wait on 1Password, which session runs
 * them, what a row says and where the panel goes.
 */

// ── Which processes wait ──

test('an op waits for a secret, wherever it is installed, but not the op daemon', () => {
    /* Then */
    assert.equal(touchIdNeed('op read op://Private/GitHub/token'), 'secret');
    assert.equal(touchIdNeed('/opt/homebrew/bin/op item get AWS'), 'secret');
    assert.equal(touchIdNeed('op daemon --timeout 10m'), null);
});

test('an ssh waits for the SSH key; ssh-agent, sshd and the rest do not', () => {
    /* Then */
    assert.equal(touchIdNeed('/usr/bin/ssh git@github.com git-receive-pack JBlaak/Patch.git'), 'ssh');
    assert.equal(touchIdNeed('ssh-agent -s'), null);
    assert.equal(touchIdNeed('/usr/sbin/sshd -i'), null);
    assert.equal(touchIdNeed('git push origin main'), null);
    assert.equal(touchIdNeed('grep -rn op src'), null);
});

test('the command shown drops the arguments that carry values, and masks secrets', () => {
    /* Then */
    assert.equal(
        shownCommand('/usr/local/bin/op read op://Private/npm/token --account=my'),
        'op read op://Private/npm/token',
    );
    assert.equal(shownCommand('op item get --token ghp_abcdefghijklmnopqrstu'), 'op item get --token ••••');
    assert.equal(masked('curl -H "Authorization: Bearer abc"'), 'curl -H "Authorization: ••••"');
});

test('ps output parses into pid, parent and the full command line', () => {
    /* When */
    const processes = parsePs('  101     1 /bin/zsh -l\n 202   101 op read op://a/b c\n\n');

    /* Then */
    assert.deepEqual(processes, [
        {pid: 101, parent: 1, command: '/bin/zsh -l'},
        {pid: 202, parent: 101, command: 'op read op://a/b c'},
    ]);
});

// ── What a row says ──

test("a session's row leads with why, Claude's sentence under it, then the session and the command", () => {
    /* Given */
    const row: TouchIdRow = {
        need: 'secret',
        session: 'switchboard · Release v2.20',
        command: 'op read op://x',
        reason: NO_REASON,
        sentence: 'Let me read the token.',
    };

    /* When */
    const lines = rowLines(row);

    /* Then */
    assert.deepEqual(
        lines.map((line) => [line.label, line.text]),
        [
            ['Why', NO_REASON],
            ['Claude said', 'Let me read the token.'],
            ['Session', 'switchboard · Release v2.20'],
            ['Runs', 'op read op://x'],
        ],
    );
});

test('a row without a session warns that no Switchboard session runs it', () => {
    /* When */
    const lines = rowLines({need: 'secret', session: null, command: 'op whoami'});

    /* Then */
    assert.equal(lines[0]!.kind, 'warning');
    assert.equal(lines[0]!.text, 'An op that no Switchboard session runs');
    assert.match(lines[1]!.text, /cancel it/);
});

// ── Closing the panel ──

test('a closed row stays hidden while it waits, a new one brings the panel back, and a finished one is forgotten', () => {
    /* Given */
    const first: TouchIdRow = {need: 'secret', session: 'a', command: 'op read x', reason: 'r'};
    const second: TouchIdRow = {need: 'secret', session: 'b', command: 'op read y', reason: 'r'};
    const dismissal = new PanelDismissal();
    dismissal.dismiss([first]);

    /* Then */
    assert.deepEqual(dismissal.visible([first]), []);
    assert.deepEqual(dismissal.visible([second, first]), [second]);
    assert.deepEqual(dismissal.visible([]), []);
    assert.deepEqual(dismissal.visible([first]), [first]);
});

// ── 1Password's dialog ──

test("the dialog is 1Password's frontmost floating window, not its main window or a speck", () => {
    /* Given */
    const windows = [
        {owner: 'Wispr Flow', layer: 1000, bounds: rect(0, 0, 120, 72)},
        {owner: '1Password', layer: 0, bounds: rect(100, 100, 900, 600)},
        {owner: '1Password', layer: 8, bounds: rect(500, 300, 20, 20)},
        {owner: '1Password', layer: 8, bounds: rect(560, 280, 400, 260)},
    ];

    /* Then */
    assert.deepEqual(approvalDialog(windows), rect(560, 280, 400, 260));
    assert.equal(approvalDialog(windows.slice(0, 2)), null);
});

test('the dialog counts once its bounds hold still', () => {
    /* Given */
    const settling = new DialogSettling();

    /* Then */
    assert.equal(settling.observe(rect(0, 0, 300, 200)), null);
    assert.equal(settling.observe(rect(0, 0, 400, 260)), null);
    assert.equal(settling.observe(rect(0, 0, 400, 260)), null);
    assert.deepEqual(settling.observe(rect(0, 0, 400, 260)), rect(0, 0, 400, 260));
    assert.equal(settling.observe(null), null);
});

test('the panel goes centred under the dialog, above it without room, and at the top without one', () => {
    /* Given */
    const area = rect(0, 25, 1800, 1100);
    const size = {width: 480, height: 200};

    /* Then */
    assert.deepEqual(panelFrame(size, rect(700, 300, 400, 260), area), rect(660, 570, 480, 200));
    assert.deepEqual(panelFrame(size, rect(700, 850, 400, 260), area), rect(660, 640, 480, 200));
    assert.deepEqual(panelFrame(size, null, area), rect(660, 37, 480, 200));
    assert.deepEqual(panelFrame(size, rect(-100, 300, 200, 200), area).x, 12);
});

// ── The watch ──

interface Harness {
    watch: TouchIdWatch;
    table: Process[];
    shows: {rows: TouchIdRow[]; dialog: Rect | null}[];
    dialog: (bounds: Rect | null) => void;
    looking: () => boolean;
    advance: (ms: number) => void;
    calls: Map<string, BashCall>;
    read: () => Promise<void>;
    readonly last: TouchIdRow[];
}

function harness(sessions: WatchedSession[] = [session('s1', 100)]): Harness {
    let now = 1_000_000;
    let changed: ((bounds: Rect | null) => void) | null = null;
    const table: Process[] = [];
    const shows: Harness['shows'] = [];
    const calls = new Map<string, BashCall>();
    const watch = new TouchIdWatch({
        processes: {list: async () => [...table]},
        dialogs: {
            start: (listener) => {
                changed = listener;
            },
            stop: () => {
                changed = null;
            },
        },
        panel: {show: (rows, dialog) => shows.push({rows, dialog})},
        clock: {now: () => now},
        timers: fakeTimers(),
        sessions: () => sessions,
        running: (key) => calls.get(key),
        log: silentLog,
    });
    // Running, without its own first read: the tests read by hand.
    (watch as unknown as {running: boolean}).running = true;
    return {
        watch,
        table,
        shows,
        calls,
        dialog: (bounds) => changed?.(bounds),
        looking: () => changed !== null,
        advance: (ms) => {
            now += ms;
        },
        read: async () => {
            await watch.poll();
            now += 700;
        },
        get last() {
            return shows.at(-1)?.rows ?? [];
        },
    };
}

function session(key: string, pid: number, name: string | null = 'Release'): WatchedSession {
    return {key, pid, projectPath: '/Users/me/Development/switchboard', name};
}

function rect(x: number, y: number, width: number, height: number): Rect {
    return {x, y, width, height};
}

function call(description: string | undefined, sentence?: string): BashCall {
    return {toolUseId: 't', command: 'op read x', description, agent: undefined, background: false, sentence};
}

const DIALOG = rect(700, 300, 400, 260);

test("an op from a session shows beside 1Password's dialog with the session and Claude's reason", async () => {
    /* Given */
    const h = harness();
    h.calls.set('s1', call('Read the npm token to publish'));
    h.table.push({pid: 100, parent: 1, command: 'claude'}, {pid: 150, parent: 100, command: '/bin/zsh -c op read x'});
    h.table.push({pid: 200, parent: 150, command: '/opt/homebrew/bin/op read op://Work/npm/token'});

    /* When */
    await h.read();
    const afterOneRead = h.last;
    await h.read();
    h.dialog(DIALOG);

    /* Then */
    assert.deepEqual(afterOneRead, []);
    assert.deepEqual(h.shows.at(-1), {
        rows: [
            {
                need: 'secret',
                session: 'switchboard · Release',
                command: 'op read op://Work/npm/token',
                reason: 'Read the npm token to publish',
            },
        ],
        dialog: DIALOG,
    });
});

test('an op that finishes at once never shows, and the dialog is not looked for', async () => {
    /* Given */
    const h = harness();
    h.table.push({pid: 200, parent: 100, command: 'op whoami'});

    /* When */
    await h.read();
    h.table.length = 0;
    await h.read();

    /* Then */
    assert.equal(h.looking(), false);
    assert.ok(h.shows.every((show) => show.rows.length === 0));
});

test('a waiting op shows at the top of the screen when no dialog is found in time', async () => {
    /* Given */
    const h = harness();
    h.table.push({pid: 200, parent: 100, command: 'op read x'});
    await h.read();
    await h.read();

    /* When */
    const beforeWait = h.last;
    h.advance(3_000);
    await h.read();

    /* Then */
    assert.deepEqual(beforeWait, []);
    assert.equal(h.last.length, 1);
    assert.equal(h.shows.at(-1)!.dialog, null);
});

test('an op no session runs shows with no session, and one with no Bash call says the user ran it', async () => {
    /* Given */
    const h = harness();
    h.table.push({pid: 300, parent: 1, command: 'op read y'}, {pid: 200, parent: 100, command: 'op read x'});

    /* When */
    await h.read();
    await h.read();
    h.dialog(DIALOG);

    /* Then */
    assert.deepEqual(h.last, [
        {need: 'secret', session: 'switchboard · Release', command: 'op read x', reason: RAN_BY_YOU},
        {need: 'secret', session: null, command: 'op read y'},
    ]);
});

test("a session's ssh shows only once 1Password's dialog comes up", async () => {
    /* Given */
    const h = harness();
    h.calls.set('s1', {...call('Push the release branch'), command: 'git push origin main'});
    h.table.push({pid: 210, parent: 100, command: 'git push origin main'});
    h.table.push({pid: 211, parent: 210, command: '/usr/bin/ssh git@github.com git-receive-pack JBlaak/x.git'});
    await h.read();
    await h.read();

    /* When */
    const beforeDialog = h.last;
    h.advance(3_000);
    await h.read();
    const stillNoDialog = h.last;
    h.dialog(DIALOG);

    /* Then */
    assert.deepEqual(beforeDialog, []);
    assert.deepEqual(stillNoDialog, []);
    assert.deepEqual(h.last, [
        {
            need: 'ssh',
            session: 'switchboard · Release',
            command: 'ssh git@github.com git-receive-pack JBlaak/x.git',
            reason: 'Push the release branch',
        },
    ]);
});

test("a long-running ssh does not take the credit for another request's dialog", async () => {
    /* Given */
    const h = harness();
    h.table.push({pid: 211, parent: 100, command: 'ssh me@vm tail -f log'});
    await h.read();
    await h.read();
    h.advance(60_000);
    await h.read();
    const lookingForOldSsh = h.looking();

    /* When */
    h.table.push({pid: 300, parent: 1, command: 'op read y'});
    await h.read();
    await h.read();
    h.dialog(DIALOG);

    /* Then */
    assert.equal(lookingForOldSsh, false);
    assert.deepEqual(h.last, [{need: 'secret', session: null, command: 'op read y'}]);
});

test("an ssh the user runs outside Switchboard's sessions never shows", async () => {
    /* Given */
    const h = harness();
    h.table.push({pid: 400, parent: 1, command: 'ssh me@host'});

    /* When */
    await h.read();
    await h.read();
    h.dialog(DIALOG);

    /* Then */
    assert.equal(h.looking(), false);
    assert.deepEqual(h.last, []);
});

test('the close button hides the rows on show; a new request brings the panel back with only itself', async () => {
    /* Given */
    const h = harness();
    h.table.push({pid: 200, parent: 100, command: 'op read x'});
    await h.read();
    await h.read();
    h.dialog(DIALOG);

    /* When */
    h.watch.close();
    const closed = h.last;
    h.table.push({pid: 300, parent: 1, command: 'op read y'});
    await h.read();
    await h.read();

    /* Then */
    assert.deepEqual(closed, []);
    assert.deepEqual(
        h.last.map((row) => row.command),
        ['op read y'],
    );
});

test('the panel hides once the request is answered and the op exits', async () => {
    /* Given */
    const h = harness();
    h.table.push({pid: 200, parent: 100, command: 'op read x'});
    await h.read();
    await h.read();
    h.dialog(DIALOG);

    /* When */
    h.table.length = 0;
    await h.read();

    /* Then */
    assert.deepEqual(h.shows.at(-1), {rows: [], dialog: null});
    assert.equal(h.looking(), false);
});
