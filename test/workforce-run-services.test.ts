/** Headless runs, workers' looks and drafts, and work errands (#569); a fake process runner, fake clock and ports. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {CommandEnding, CommandRunner} from '../src/application/ports/claude-cli';
import type {TimerHandle, Timers} from '../src/application/ports/clock';
import type {WorkErrandStore} from '../src/application/ports/work-errand-store';
import {HeadlessRun, KILL_GRACE_MS} from '../src/application/services/headless-run';
import type {HeadlessLook, HeadlessResult} from '../src/application/services/headless-run';
import {WorkErrands} from '../src/application/services/workforce/work-errands';
import {WorkerRuns} from '../src/application/services/workforce/worker-runs';
import type {Gate} from '../src/domain/workforce/budget';
import {jobSpec} from '../src/domain/workforce/catalogue';
import type {JobId} from '../src/domain/workforce/catalogue';
import {FINISH_WORK_QUALIFIED_NAME} from '../src/domain/workforce/finish-work';
import type {WorkErrand} from '../src/domain/workforce/finish-work';
import type {LedgerEntry} from '../src/domain/workforce/ledger';
import type {NoteInput, NoteResult} from '../src/domain/workforce/notes';
import {silentLog} from './support/fakes';

const NOW = new Date(2026, 11, 16, 12, 0, 0).getTime();

/** Timers fired by hand, by their delay. */
class HandTimers implements Timers {
    private seq = 0;
    public readonly pending = new Map<number, {fn: () => void; ms: number}>();
    public setTimeout(fn: () => void, ms: number): TimerHandle {
        this.pending.set(++this.seq, {fn, ms});
        return this.seq;
    }
    public clearTimeout(handle: TimerHandle | null | undefined): void {
        if (handle != null) this.pending.delete(handle as number);
    }
    public setInterval(fn: () => void, ms: number): TimerHandle {
        return this.setTimeout(fn, ms);
    }
    public clearInterval(handle: TimerHandle | null | undefined): void {
        this.clearTimeout(handle);
    }
    public fire(ms: number): void {
        for (const [id, timer] of [...this.pending]) {
            if (timer.ms !== ms) continue;
            this.pending.delete(id);
            timer.fn();
        }
    }
}

interface Started {
    args: readonly string[];
    cwd: string;
    kills: string[];
    end(ending?: Partial<CommandEnding>): void;
}

function handRunner(): CommandRunner & {started: Started[]} {
    const started: Started[] = [];
    return {
        started,
        run(args, cwd, _name, onDone) {
            const kills: string[] = [];
            started.push({
                args,
                cwd,
                kills,
                end: (ending = {}) =>
                    onDone({exitCode: 0, signal: null, stdout: '', stderr: '', startError: null, ...ending}),
            });
            return {kill: (signal) => void kills.push(signal)};
        },
    };
}

const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

function result(text: string, cost = 0.01): string {
    return [
        JSON.stringify({
            type: 'system',
            subtype: 'init',
            mcp_servers: [{name: 'claude.ai Gmail', status: 'needs-auth'}],
        }),
        JSON.stringify({type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: cost}),
    ].join('\n');
}

function headless(options: {busy?: () => boolean} = {}) {
    const runner = handRunner();
    const timers = new HandTimers();
    const seeded: {folder: string; sessionId: string; lines: readonly unknown[]}[] = [];
    const worktrees: string[] = [];
    let ids = 0;
    const run = new HeadlessRun({
        runner,
        timers,
        clock: {now: () => NOW},
        log: silentLog,
        ids: {newId: () => `id-${++ids}`},
        transcripts: {seedSession: (folder, sessionId, lines) => void seeded.push({folder, sessionId, lines})},
        git: {
            worktreeRoot: async (path) => path,
            defaultBranch: async () => 'main',
            commitSha: async (_root, ref) => (ref === 'origin/main' ? 'abc' : null),
            fetchBranch: async () => ({ok: true}),
            addWorktree: async (_root, path) => {
                worktrees.push(path);
                return {ok: true};
            },
        },
        othersBusy: options.busy,
    });
    return {run, runner, timers, seeded, worktrees};
}

// ── HeadlessRun ──

test('a run past its limit gets SIGTERM, then SIGKILL after the grace, and ends as stopped by it', async () => {
    /* Given */
    const h = headless();
    const endings: {limitHit: boolean}[] = [];
    h.run.start({args: ['-p', 'x'], cwd: '/p', name: 'slow', limitMinutes: 30, onEnd: (e) => endings.push(e)});
    const started = h.runner.started[0];

    /* When */
    h.timers.fire(30 * 60_000);
    const afterTerm = [...started.kills];
    h.timers.fire(KILL_GRACE_MS);
    started.end({exitCode: null, signal: 'SIGKILL'});

    /* Then */
    assert.deepEqual(afterTerm, ['SIGTERM']);
    assert.deepEqual(started.kills, ['SIGTERM', 'SIGKILL']);
    assert.deepEqual(
        endings.map((e) => e.limitHit),
        [true],
    );
    assert.equal(h.timers.pending.size, 0);
});

test('a run is quiet only when nothing ran beside it and no session was working', () => {
    /* Given */
    let busy = false;
    const h = headless({busy: () => busy});
    const quiet: Record<string, boolean> = {};
    const start = (name: string) =>
        h.run.start({args: [], cwd: '/p', name, limitMinutes: null, onEnd: (e) => (quiet[name] = e.quiet)});

    /* When */
    start('alone');
    h.runner.started[0].end();
    start('first');
    start('overlapping');
    h.runner.started[1].end();
    h.runner.started[2].end();
    start('while busy');
    busy = true;
    h.runner.started[3].end();

    /* Then */
    assert.deepEqual(quiet, {alone: true, first: false, overlapping: false, 'while busy': false});
    assert.equal(h.run.live, 0);
});

test('a look runs one-off -p with its tools and answers its text, cost and connectors', async () => {
    /* Given */
    const h = headless();

    /* When */
    const pending = h.run.look({
        name: 'Pattie look',
        prompt: 'Anything waiting?',
        data: 'thread text',
        tools: ['Read'],
        connectors: ['Gmail'],
        cwd: '/home',
    });
    h.runner.started[0].end({stdout: result('email=unavailable', 0.013)});
    const look = await pending;

    /* Then */
    const args = h.runner.started[0].args;
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
    assert.equal(args[args.indexOf('--allowedTools') + 1], 'Read,ToolSearch');
    assert.match(args[args.length - 1], /<<<SWITCHBOARD-DATA-BEGIN>>>\nthread text\n/);
    assert.deepEqual(
        [look.status, look.text, look.cost?.costUsd, look.connectors, look.sessionId],
        ['done', 'email=unavailable', 0.013, {Gmail: 'needs-auth'}, null],
    );
});

test('a draft makes a scratch worktree, seeds its session there and resumes it', async () => {
    /* Given */
    const h = headless();

    /* When */
    const pending = h.run.draft({
        job: 'reviewer',
        name: 'Patricia draft',
        start: {kind: 'new', projectPath: '/repo', task: 'Review PR 12', data: 'diff'},
        instruction: 'Draft the review',
        tools: ['Read'],
        connectors: [],
    });
    await flush();
    h.runner.started[0].end({stdout: result('Two comments')});
    const draft = await pending;

    /* Then */
    assert.equal(h.worktrees.length, 1);
    assert.match(h.worktrees[0], /^\/repo\/\.claude\/worktrees\/worker-reviewer-\d{8}-\d{6}$/);
    assert.equal(h.runner.started[0].cwd, h.worktrees[0]);
    assert.equal(h.seeded[0].sessionId, draft.sessionId);
    assert.deepEqual(h.runner.started[0].args.slice(0, 3), ['--resume', draft.sessionId, '-p']);
    assert.match(JSON.stringify(h.seeded[0].lines), /Review PR 12/);
    assert.equal(h.timers.pending.size, 0);
    assert.deepEqual([draft.status, draft.text, draft.worktree], ['done', 'Two comments', h.worktrees[0]]);
});

test('a second session beside a draft works in its folder and makes no worktree of its own', async () => {
    /* Given */
    const h = headless();

    /* When */
    const pending = h.run.draft({
        job: 'reviewer',
        name: 'Patricia draft',
        start: {kind: 'beside', cwd: '/repo/.claude/worktrees/worker-reviewer-1', task: 'Disprove these', data: 'f1'},
        instruction: 'Check them',
        tools: ['Read'],
        connectors: [],
    });
    await flush();
    h.runner.started[0].end({stdout: result('{}')});
    const draft = await pending;

    /* Then */
    assert.deepEqual(h.worktrees, []);
    assert.equal(h.runner.started[0].cwd, '/repo/.claude/worktrees/worker-reviewer-1');
    assert.match(JSON.stringify(h.seeded[0].lines), /Disprove these/);
    assert.equal(draft.worktree, null);
});

// ── WorkerRuns ──

function fakeBudget(gate: Gate = {ok: true}) {
    const recorded: Omit<LedgerEntry, 'id'>[] = [];
    return {
        recorded,
        canStart: async () => gate,
        record: (input: Omit<LedgerEntry, 'id'>) => {
            recorded.push(input);
            return {...input, id: 'x'};
        },
        readWeek: async () => ({percent: 40, reset: null}),
        remainingUsd: () => 0.75,
    };
}

function fakeWorkforce() {
    const notes: NoteInput[] = [];
    const tagged: [string, JobId][] = [];
    return {
        notes,
        tagged,
        putUp: (input: NoteInput): NoteResult => {
            notes.push(input);
            return {error: 'not kept in this fake'};
        },
        tagSession: (sessionId: string, worker: JobId) => void tagged.push([sessionId, worker]),
    };
}

function doneResult(extra: Partial<HeadlessResult> = {}): HeadlessResult {
    return {
        status: 'done',
        reason: null,
        text: 'ok',
        cost: {costUsd: 0.02, usage: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}, models: []},
        connectors: {},
        sessionId: null,
        worktree: null,
        quiet: true,
        startedAt: NOW - 1000,
        endedAt: NOW,
        ...extra,
    };
}

test("a look runs with the worker's own tools and budget, and goes in the ledger", async () => {
    /* Given */
    const budget = fakeBudget();
    const looks: unknown[] = [];
    const runs = new WorkerRuns({
        headless: {
            look: async (request) => {
                looks.push(request);
                return doneResult({text: 'Nothing new.'});
            },
            draft: async () => doneResult(),
        },
        budget,
        workforce: fakeWorkforce(),
        lookCwd: '/home',
        log: silentLog,
    });

    /* When */
    const answer = await runs.look({worker: 'reviewer', prompt: 'Anything?'});

    /* Then */
    assert.deepEqual(answer, {ok: true, text: 'Nothing new.', costUsd: 0.02});
    assert.deepEqual(looks[0], {
        name: 'Patricia look',
        prompt: 'Anything?',
        data: null,
        model: 'haiku',
        tools: jobSpec('reviewer').allowedTools,
        connectors: [],
        systemPrompt: null,
        maxBudgetUsd: 0.75,
        cwd: '/home',
        settingSources: 'user',
        deniedTools: [...jobSpec('reviewer').deniedTools!, 'Agent'],
    });
    assert.deepEqual(
        budget.recorded.map((e) => [e.worker, e.step, e.costUsd, e.weekBefore, e.weekAfter, e.quiet]),
        [['reviewer', 'look', 0.02, 40, 40, true]],
    );
});

test("a run given the job's send tool is a send: only that tool, send rules, even out of share, in the ledger as a look", async () => {
    /* Given */
    const budget = fakeBudget({stop: 'share', until: null});
    const looks: unknown[] = [];
    const runs = new WorkerRuns({
        headless: {
            look: async (request) => {
                looks.push(request);
                return doneResult({text: '{"responded": true}'});
            },
            draft: async () => doneResult(),
        },
        budget,
        workforce: fakeWorkforce(),
        lookCwd: '/home',
        log: silentLog,
    });
    const respond = 'mcp__claude_ai_Google_Calendar__respond_to_event';

    /* When */
    const answer = await runs.look({
        worker: 'secretary',
        prompt: 'Respond',
        data: 'See you there',
        tools: [respond, 'mcp__claude_ai_Google_Calendar__delete_event'],
    });

    /* Then */
    assert.deepEqual(answer, {ok: true, text: '{"responded": true}', costUsd: 0.02});
    assert.deepEqual(looks[0], {
        name: 'Patsy send',
        prompt: 'Respond',
        data: 'See you there',
        model: 'haiku',
        tools: [respond],
        connectors: ['Google Calendar'],
        systemPrompt: null,
        maxBudgetUsd: 0.75,
        cwd: '/home',
        sending: true,
    });
    assert.deepEqual(
        budget.recorded.map((e) => [e.worker, e.step]),
        [['secretary', 'look']],
    );
});

test("a look narrowed to the job's read tools is still gated by its share", async () => {
    /* Given */
    let ran = false;
    const runs = new WorkerRuns({
        headless: {
            look: async () => {
                ran = true;
                return doneResult();
            },
            draft: async () => doneResult(),
        },
        budget: fakeBudget({stop: 'share', until: new Date(2026, 11, 21, 9).getTime()}),
        workforce: fakeWorkforce(),
        lookCwd: '/home',
        log: silentLog,
    });

    /* When */
    const answer = await runs.look({
        worker: 'secretary',
        prompt: 'Anything?',
        tools: ['mcp__claude_ai_Google_Calendar__list_events'],
    });

    /* Then */
    assert.deepEqual(answer, {error: 'Out of share till Mon'});
    assert.equal(ran, false);
});

test('a worker out of share runs no look and says till when', async () => {
    /* Given */
    let ran = false;
    const runs = new WorkerRuns({
        headless: {
            look: async () => {
                ran = true;
                return doneResult();
            },
            draft: async () => doneResult(),
        },
        budget: fakeBudget({stop: 'share', until: new Date(2026, 11, 21, 9).getTime()}),
        workforce: fakeWorkforce(),
        lookCwd: '/home',
        log: silentLog,
    });

    /* When */
    const answer = await runs.look({worker: 'reviewer', prompt: 'Anything?'});

    /* Then */
    assert.deepEqual(answer, {error: 'Out of share till Mon'});
    assert.equal(ran, false);
});

test("a look gets the job's tools but never its send tools, unless it names the one it needs", async () => {
    /* Given */
    const looks: Array<{tools: readonly string[]}> = [];
    const runs = new WorkerRuns({
        headless: {
            look: async (request) => {
                looks.push(request);
                return doneResult({text: '{}'});
            },
            draft: async () => doneResult(),
        },
        budget: fakeBudget(),
        workforce: fakeWorkforce(),
        lookCwd: '/home',
        log: silentLog,
    });
    const send = jobSpec('correspondent').sendTools[0];

    /* When */
    await runs.look({worker: 'correspondent', prompt: 'sweep'});
    await runs.look({worker: 'correspondent', prompt: 'send', tools: [send, 'Bash', 'mcp__other__write']});

    /* Then */
    assert.deepEqual(looks[0].tools, jobSpec('correspondent').allowedTools);
    assert.ok(!looks[0].tools.some((tool) => jobSpec('correspondent').sendTools.includes(tool)));
    assert.deepEqual(looks[1].tools, [send]);
});

/** Runs whose task list is a config file that notes when it is removed. */
function taskListRuns(options: {setUp?: boolean; fails?: boolean} = {}) {
    const looks: HeadlessLook[] = [];
    const removed: number[] = [];
    const runs = new WorkerRuns({
        headless: {
            look: async (request) => {
                looks.push(request);
                assert.equal(removed.length, 0, 'the config is there while the look runs');
                if (options.fails) throw new Error('no claude');
                return doneResult();
            },
            draft: async () => doneResult(),
        },
        budget: fakeBudget(),
        workforce: fakeWorkforce(),
        lookCwd: '/home',
        log: silentLog,
        taskList: () =>
            options.setUp === false
                ? null
                : {
                      server: 'my tasks',
                      config: {path: '/tmp/tasks.json', remove: () => void removed.push(looks.length)},
                  },
    });
    return {runs, looks, removed};
}

test('a look asked with the task list can only read it, and its config is removed after', async () => {
    /* Given */
    const {runs, looks, removed} = taskListRuns();

    /* When */
    await runs.look({worker: 'runner', prompt: 'Which tasks are due?', taskList: true});

    /* Then */
    assert.equal(looks[0].mcpConfigPath, '/tmp/tasks.json');
    assert.deepEqual(looks[0].tools, [...jobSpec('runner').allowedTools, 'mcp__my_tasks__list', 'mcp__my_tasks__get']);
    assert.deepEqual(removed, [1]);
});

test('the task list config is removed when the look could not run', async () => {
    /* Given */
    const {runs, removed} = taskListRuns({fails: true});

    /* When */
    const answer = await runs.look({worker: 'runner', prompt: 'p', taskList: true});

    /* Then */
    assert.deepEqual(answer, {error: 'no claude'});
    assert.deepEqual(removed, [1]);
});

test('a look gets no task list when it did not ask for it or none is set up', async () => {
    /* Given */
    const asked = taskListRuns({setUp: false});
    const notAsked = taskListRuns();

    /* When */
    await asked.runs.look({worker: 'runner', prompt: 'p', taskList: true});
    await notAsked.runs.look({worker: 'runner', prompt: 'p'});

    /* Then */
    for (const look of [asked.looks[0], notAsked.looks[0]]) {
        assert.equal(look.mcpConfigPath, undefined);
        assert.deepEqual(look.tools, jobSpec('runner').allowedTools);
    }
});

test('a connector that needs signing in puts up one reconnect note until it reads again', async () => {
    /* Given */
    const workforce = fakeWorkforce();
    let health: HeadlessResult['connectors'] = {Gmail: 'needs-auth', Slack: 'ok'};
    const runs = new WorkerRuns({
        headless: {look: async () => doneResult({connectors: health}), draft: async () => doneResult()},
        budget: fakeBudget(),
        workforce,
        lookCwd: '/home',
        log: silentLog,
    });

    /* When */
    await runs.look({worker: 'correspondent', prompt: 'sweep'});
    await runs.look({worker: 'correspondent', prompt: 'sweep'});
    health = {Gmail: 'ok'};
    await runs.look({worker: 'correspondent', prompt: 'sweep'});
    health = {Gmail: 'needs-auth'};
    await runs.look({worker: 'correspondent', prompt: 'sweep'});

    /* Then */
    assert.deepEqual(
        workforce.notes.map((n) => [n.worker, n.kind, n.title, n.source?.key]),
        [
            ['correspondent', 'needs-you', 'Reconnect Gmail at claude.ai', 'connector:Gmail'],
            ['correspondent', 'needs-you', 'Reconnect Gmail at claude.ai', 'connector:Gmail'],
        ],
    );
});

test("a draft's session is tagged as the worker's, and a failed draft says why", async () => {
    /* Given */
    const workforce = fakeWorkforce();
    const runs = new WorkerRuns({
        headless: {
            look: async () => doneResult(),
            draft: async () => doneResult({status: 'limit', reason: 'its 30 min limit', text: null, sessionId: 'd1'}),
        },
        budget: fakeBudget(),
        workforce,
        lookCwd: '/home',
        log: silentLog,
    });

    /* When */
    const answer = await runs.draft({
        worker: 'reviewer',
        start: {kind: 'new', projectPath: '/repo', task: 'Review'},
        instruction: 'Draft',
    });

    /* Then */
    assert.deepEqual(answer, {error: 'its 30 min limit', sessionId: 'd1', worktree: null});
    assert.deepEqual(workforce.tagged, [['d1', 'reviewer']]);
});

test('a draft ended by the usage limit or its own budget says no other can run now; a plain failure does not', async () => {
    /* Given */
    const h = headless();
    const runs = new WorkerRuns({
        headless: h.run,
        budget: fakeBudget(),
        workforce: fakeWorkforce(),
        lookCwd: '/home',
        log: silentLog,
    });
    const ended = (extra: object) => JSON.stringify({type: 'result', is_error: true, ...extra});
    const endings = [
        {stdout: ended({subtype: 'success', result: "You've hit your session limit · resets 3am"}), exitCode: 1},
        {stdout: ended({subtype: 'success', result: 'Claude AI usage limit reached|1700000000'}), exitCode: 1},
        {stdout: ended({subtype: 'error_max_budget_usd'}), exitCode: 1},
        {stdout: ended({subtype: 'success', result: 'API Error: 500'}), exitCode: 1},
        {stdout: result('The page says when you hit your usage limit.'), exitCode: 0},
    ];

    /* When */
    const answers = [];
    for (const [i, ending] of endings.entries()) {
        const pending = runs.draft({
            worker: 'reviewer',
            start: {kind: 'beside', cwd: '/repo', task: 'Review'},
            instruction: 'Draft',
        });
        await flush();
        h.runner.started[i].end(ending);
        answers.push(await pending);
    }

    /* Then */
    assert.deepEqual(
        answers.map((answer) => ('error' in answer ? (answer.ranOut ?? false) : 'ok')),
        [true, true, true, false, 'ok'],
    );
});

test("a draft that brings its own memory block runs with it instead of the worker's general memory", async () => {
    /* Given */
    const drafts: {systemPrompt?: string | null}[] = [];
    const runs = new WorkerRuns({
        headless: {
            look: async () => doneResult(),
            draft: async (request) => {
                drafts.push(request);
                return doneResult();
            },
        },
        budget: fakeBudget(),
        workforce: fakeWorkforce(),
        lookCwd: '/home',
        log: silentLog,
        systemPrompt: () => 'General memory',
    });

    /* When */
    await runs.draft({
        worker: 'reviewer',
        start: {kind: 'new', projectPath: '/repo', task: 'Review'},
        instruction: 'Draft',
        systemPrompt: 'General and acme/web memory',
    });
    await runs.draft({
        worker: 'reviewer',
        start: {kind: 'new', projectPath: '/repo', task: 'Review'},
        instruction: 'Draft',
    });

    /* Then */
    assert.deepEqual(
        drafts.map((d) => d.systemPrompt),
        ['General and acme/web memory', 'General memory'],
    );
});

// ── Work errands ──

class MemoryErrands implements WorkErrandStore {
    public readonly byId = new Map<string, WorkErrand>();
    public all(): WorkErrand[] {
        return [...this.byId.values()];
    }
    public save(errand: WorkErrand): void {
        this.byId.set(errand.id, errand);
    }
}

function errands(options: {gate?: Gate; started?: boolean} = {}) {
    const store = new MemoryErrands();
    const budget = fakeBudget(options.gate);
    const workforce = fakeWorkforce();
    const starts: {sessionId: string; worktree: string; options: Record<string, unknown>}[] = [];
    const archived: string[] = [];
    let ids = 0;
    const usage = {input_tokens: 1_000_000, output_tokens: 0};
    const service = new WorkErrands({
        store,
        sessions: {
            start: async (request) => {
                starts.push(request as never);
                return options.started === false ? {ok: false, reason: 'no PTY'} : {ok: true};
            },
        },
        archive: {
            request: (id) => {
                archived.push(id);
                return {ok: true, message: 'Archived at the end of this turn.'};
            },
        },
        worktrees: {makeWorktree: async (_project, place) => ({path: place.path})},
        budget,
        workforce,
        transcripts: {
            readFrom: () => ({
                text: JSON.stringify({type: 'assistant', message: {id: 'm1', model: 'claude-opus-5-5', usage}}),
                size: 1,
            }),
        },
        ids: {newId: () => `w${++ids}`},
        clock: {now: () => NOW},
        log: silentLog,
    });
    return {service, store, budget, workforce, starts, archived};
}

test("work starts in dontAsk with the job's work tools and finish_work, tagged as the worker's", async () => {
    /* Given */
    const e = errands();

    /* When */
    const started = await e.service.start({
        worker: 'runner',
        projectPath: '/repo',
        title: 'Bump the lockfile',
        task: 'Bump the lockfile and open a draft PR.',
        data: 'task notes',
    });

    /* Then */
    assert.ok(started.ok);
    const options = e.starts[0].options as {permissionMode: string; allowedTools: string[]; initialPrompt: string};
    assert.equal(options.permissionMode, 'dontAsk');
    assert.deepEqual(options.allowedTools, [...jobSpec('runner').workTools!, FINISH_WORK_QUALIFIED_NAME]);
    assert.match(options.initialPrompt, /<<<SWITCHBOARD-DATA-BEGIN>>>\ntask notes/);
    assert.deepEqual(e.workforce.tagged, [[e.starts[0].sessionId, 'runner']]);
    assert.equal(e.service.isWork(e.starts[0].sessionId), true);
});

test('finish_work records the outcome, tells the job, archives and puts the cost in the ledger', async () => {
    /* Given */
    const e = errands();
    const started = await e.service.start({worker: 'runner', projectPath: '/repo', title: 'Chore', task: 'Do it'});
    assert.ok(started.ok);
    const heard: WorkErrand[] = [];
    e.service.onFinished((errand) => heard.push(errand));

    /* When */
    const reply = e.service.finish(started.errand.sessionId, {
        outcome: 'done',
        note: 'Opened a draft PR.',
        link: 'https://github.com/o/r/pull/3',
    });

    /* Then */
    assert.deepEqual(reply, {ok: true, message: 'Recorded: done. Archived at the end of this turn.'});
    assert.deepEqual(heard[0].finished, {
        outcome: 'done',
        note: 'Opened a draft PR.',
        link: 'https://github.com/o/r/pull/3',
        at: NOW,
    });
    assert.deepEqual(e.archived, [started.errand.sessionId]);
    assert.deepEqual(
        e.budget.recorded.map((r) => [r.worker, r.step, r.costUsd, r.quiet]),
        [['runner', 'work', 4, false]],
    );
    assert.equal(e.service.isWork(started.errand.sessionId), false);
});

test('finish_work refuses bad arguments and sessions that are not work errands', async () => {
    /* Given */
    const e = errands();
    const started = await e.service.start({worker: 'runner', projectPath: '/repo', title: 'Chore', task: 'Do it'});
    assert.ok(started.ok);

    /* When */
    const replies = [
        e.service.finish(started.errand.sessionId, {outcome: 'maybe', note: 'x'}),
        e.service.finish(started.errand.sessionId, {outcome: 'done', note: 'x', link: 'javascript:alert(1)'}),
        e.service.finish('someone-else', {outcome: 'done', note: 'x'}),
    ];

    /* Then */
    assert.deepEqual(
        replies.map((r) => r.ok),
        [false, false, false],
    );
    assert.equal(e.service.isWork(started.errand.sessionId), true);
});

test('a turn that ends without finish_work stops the errand and puts up a Needs you note with its session', async () => {
    /* Given */
    const e = errands();
    const started = await e.service.start({worker: 'runner', projectPath: '/repo', title: 'Chore', task: 'Do it'});
    assert.ok(started.ok);

    /* When */
    e.service.turnEnded([started.errand.sessionId], false, 'forked-id');

    /* Then */
    const [note] = e.workforce.notes;
    assert.deepEqual(
        [note.kind, note.title, note.sessionId, note.detail],
        ['needs-you', 'Chore: needs you', 'forked-id', 'Paz stopped: its turn ended without finish_work.'],
    );
    assert.equal(e.store.all()[0].currentId, 'forked-id');
    assert.equal(e.service.isWork('forked-id'), false);
});

test('work out of share does not start, and a session that cannot start leaves the errand stopped', async () => {
    /* Given */
    const out = errands({gate: {stop: 'cap', until: null}});
    const broken = errands({started: false});

    /* When */
    const refused = await out.service.start({worker: 'runner', projectPath: '/repo', title: 'C', task: 'T'});
    const failed = await broken.service.start({worker: 'runner', projectPath: '/repo', title: 'C', task: 'T'});

    /* Then */
    assert.deepEqual(refused, {ok: false, reason: 'Out of share this week'});
    assert.equal(out.starts.length, 0);
    assert.deepEqual(failed, {ok: false, reason: 'no PTY'});
    assert.equal(broken.store.all()[0].stoppedWhy, 'no PTY');
});

/** Worker runs over the real headless runs, their processes ended by hand. */
function handRuns() {
    const h = headless();
    const runs = new WorkerRuns({
        headless: h.run,
        budget: fakeBudget(),
        workforce: fakeWorkforce(),
        lookCwd: '/home',
        log: silentLog,
    });
    return {h, runs};
}

test('every Reviewer run loads only the user settings and may write nothing to GitHub; only a deep one gets agents', async () => {
    /* Given */
    const {h, runs} = handRuns();
    const goOn = (sessionId: string) => ({kind: 'continue', sessionId, cwd: '/w'}) as const;

    /* When */
    void runs.look({worker: 'reviewer', prompt: 'Anything?'});
    void runs.draft({worker: 'reviewer', start: goOn('s1'), instruction: 'Go on'});
    void runs.draft({worker: 'reviewer', start: goOn('s2'), instruction: 'In full', deep: true});
    void runs.look({worker: 'secretary', prompt: 'Any meetings?'});
    await flush();

    /* Then */
    const argsOf = (match: string) =>
        h.runner.started.map((s) => s.args).find((args) => args.some((arg) => arg.includes(match)))!;
    const flag = (args: readonly string[], name: string) => args[args.indexOf(name) + 1].split(',');
    const deep = argsOf('In full');
    for (const args of [argsOf('Anything?'), argsOf('Go on'), deep]) {
        assert.deepEqual(flag(args, '--setting-sources'), ['user']);
        for (const tool of ['Bash(gh api:*)', 'Bash(gh pr review:*)', 'Bash(gh pr comment:*)', 'Bash(git push:*)']) {
            assert.ok(flag(args, '--disallowedTools').includes(tool), tool);
        }
        assert.equal(flag(args, '--disallowedTools').includes('Agent'), args !== deep);
        assert.equal(flag(args, '--allowedTools').includes('Agent'), args === deep);
    }
    assert.equal(argsOf('Any meetings?').includes('--setting-sources'), false);
});

test('two turns in one session never overlap: the second waits, also when the first fails; another session does not', async () => {
    /* Given */
    const {h, runs} = handRuns();
    const turn = (sessionId: string, instruction: string) =>
        runs.draft({worker: 'reviewer', start: {kind: 'continue', sessionId, cwd: '/w'}, instruction});
    const instructions = () => h.runner.started.map((s) => s.args[3]);

    /* When */
    const first = turn('s1', 'Read the push');
    const second = turn('s1', 'Explain this');
    void turn('s2', 'Elsewhere');
    await flush();
    const during = instructions();
    h.runner.started[0].end({exitCode: 1, stdout: ''});
    const failed = await first;
    await flush();
    const after = instructions();
    h.runner.started[2].end({stdout: result('Because.')});
    const answered = await second;

    /* Then */
    assert.deepEqual(during, ['Read the push', 'Elsewhere']);
    assert.ok('error' in failed);
    assert.deepEqual(after, ['Read the push', 'Elsewhere', 'Explain this']);
    assert.equal('ok' in answered && answered.text, 'Because.');
});

test('a run past the gate starts out of share and without a budget; a gated one is refused and says so', async () => {
    /* Given */
    const drafts: {maxBudgetUsd?: number | null}[] = [];
    const budget = fakeBudget({stop: 'share', until: null});
    const runs = new WorkerRuns({
        headless: {
            look: async () => doneResult(),
            draft: async (request) => {
                drafts.push(request);
                return doneResult();
            },
        },
        budget,
        workforce: fakeWorkforce(),
        lookCwd: '/home',
        log: silentLog,
    });
    const request = {
        worker: 'reviewer',
        start: {kind: 'new', projectPath: '/repo', task: 'Read it'},
        instruction: 'Go',
    } as const;

    /* When */
    const gated = await runs.draft(request);
    const asked = await runs.draft({...request, ungated: true});

    /* Then */
    assert.equal('refused' in gated && gated.refused, true);
    assert.equal('ok' in asked, true);
    assert.deepEqual(
        drafts.map((d) => d.maxBudgetUsd),
        [null],
    );
    assert.equal(budget.recorded.length, 1);
});
