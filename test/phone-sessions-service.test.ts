import {test} from 'node:test';
import assert from 'node:assert/strict';

import {ActiveSession} from '../src/application/model/active-session';
import {SessionRegistry} from '../src/application/model/session-registry';
import {ASK_PATCH_CALL, AskRouteService} from '../src/application/services/ask-route-service';
import {PhoneSessionsService} from '../src/application/services/phone-sessions-service';
import type {PlanRequestContext} from '../src/application/services/phone-plans-service';
import {QuestionService} from '../src/application/services/question-service';
import {ENTER_ALT_SCREEN, HIDE_CURSOR} from '../src/domain/terminal/ansi';
import {fakeDeviceConnection, fakeRenderer, fakeTimers, resizingPty, silentLog} from './support/fakes';
import type {FakeDeviceConnection, FakePty} from './support/fakes';
import type {ClaudeCaller} from '../src/application/ports/claude-cli';
import type {OpenSessionRequest} from '../src/application/services/session-launcher';
import type {ClaudeRun} from '../src/domain/ask/route';
import type {ClientMessage} from '../src/domain/phone/protocol';
import type {Project} from '../src/domain/project/project';
import type {AskedQuestions} from '../src/domain/questions/question';
import type {GrillResult, GrillView} from '../src/domain/grill/model';
import type {SessionRow} from '../src/domain/session/session';
import {EMPTY_MERGE_MANAGER_STATE} from '../src/domain/merge-manager/model';
import type {LaneStage, MergeManagerState} from '../src/domain/merge-manager/model';
import type {QueueErrandView} from '../src/domain/project/queue-errands';
import {landedPr, REPO} from './support/merge-manager-fixtures';
import {errand} from './support/merge-queue-fixtures';
import type {LinkedPr} from '../src/domain/session/links';
import type {GitHubWrite} from '../src/application/ports/github-cli';
import type {LandResult} from '../src/application/services/merge-manager-service';

/**
 * What a phone sees and does once it is in: the running list, a terminal's
 * replay and stream, input and resizes going through ownership, answering
 * questions, and starting a session through Ask Patch. Driven with decoded
 * protocol messages through fake connections, and checked on what the phones
 * were sent and what reached the PTYs.
 */

const APP = '/code/app';
const SITE = '/code/site';
const PHONE = {id: 'phone-1', name: 'Pixel 9'};
const OTHER_PHONE = {id: 'phone-2', name: 'Pixel 7'};

type Pty = FakePty & {readonly resizes: [number, number][]};

function row(sessionId: string, fields: Partial<SessionRow> = {}): SessionRow {
    return {
        sessionId,
        summary: `First prompt of ${sessionId}`,
        firstPrompt: '',
        projectPath: APP,
        created: '2026-10-01T10:00:00.000Z',
        modified: '2026-10-01T10:00:00.000Z',
        messageCount: 3,
        name: null,
        starred: 0,
        archived: 0,
        ...fields,
    };
}

/** A `claude` for the routing call that answers when the test says so. */
function fakeCaller() {
    const calls: {signal: AbortSignal; finish(run: ClaudeRun): void}[] = [];
    const cli: ClaudeCaller = {
        call(_args, signal) {
            return new Promise((resolve) => {
                calls.push({signal, finish: resolve});
            });
        },
        warm() {
            throw new Error('not warmed in these tests');
        },
    };
    return {cli, calls};
}

/** The CLI's JSON envelope around Haiku's answer. */
function answered(answer: Record<string, unknown>): ClaudeRun {
    return {exitCode: 0, stdout: JSON.stringify({type: 'result', result: JSON.stringify(answer)}), stderr: ''};
}

function harness() {
    const registry = new SessionRegistry();
    const renderer = fakeRenderer();
    const timers = fakeTimers();
    const routeTimers = fakeTimers();
    const caller = fakeCaller();
    const ptys = new Map<string, Pty>();
    const launches: OpenSessionRequest[] = [];
    const archived: string[] = [];
    let archiveResult: {ok: boolean; error?: string} = {ok: true};
    /** What the snoozer wrote, as [session id, ISO time or null]. */
    const snoozed: [string, string | null][] = [];
    let projects: Project[] = [
        {projectPath: APP, folder: '-code-app', sessions: []},
        {projectPath: SITE, folder: '-code-site', sessions: []},
        {projectPath: 'ssh://me@host/srv', folder: 'srv', sessions: [], remote: true},
    ];
    let ids = 0;
    /** What the voice service was handed, as [call, connection id, message type]. */
    const voiceCalls: [string, string, string?][] = [];
    /** What the chat service was handed, as [call, ...what it was told]. */
    const chatCalls: string[][] = [];
    /** What the plans service was handed: the request, and what it may answer and start with. */
    const planCalls: {context: PlanRequestContext; message: ClientMessage}[] = [];
    /** What main holds of the errands: the Merge manager's state and the queue's errands. */
    let mergeManager: MergeManagerState = EMPTY_MERGE_MANAGER_STATE;
    let queueErrands: QueueErrandView[] = [];
    /** Land it: the PRs `gh` reads per session, the lanes, and what landing answers. */
    let lanes: MergeManagerState = EMPTY_MERGE_MANAGER_STATE;
    const ghPullRequests = new Map<string, LinkedPr[]>();
    const landCalls: string[] = [];
    let landResult: LandResult = {ok: false, reason: 'not set'};
    let unlandResult: GitHubWrite = {ok: true};

    const addSession = (id: string, fields: {projectPath?: string; openedAt?: number; plain?: boolean} = {}): Pty => {
        const pty = resizingPty();
        registry.add(
            id,
            new ActiveSession({
                pty,
                projectPath: fields.projectPath ?? APP,
                projectFolder: '-code-app',
                knownTranscriptIds: new Set(),
                sessionSlug: null,
                isPlainTerminal: fields.plain ?? false,
                remote: null,
                openedAt: fields.openedAt ?? 0,
            }),
        );
        ptys.set(id, pty);
        return pty;
    };

    // The wiring tees the gateway into the phone service; the questions do it here.
    const questionRenderer = {
        ...renderer,
        questionsAsked: (pending: Parameters<typeof renderer.questionsAsked>[0]) => {
            renderer.questionsAsked(pending);
            service.questionsAsked(pending);
        },
        questionsSettled: (settled: Parameters<typeof renderer.questionsSettled>[0]) => {
            renderer.questionsSettled(settled);
            service.questionsSettled(settled);
        },
    };
    const questions = new QuestionService({
        registry,
        renderer: questionRenderer,
        endpoint: {url: 'http://127.0.0.1:4000', token: 't'},
        clock: {now: () => 5_000},
        log: silentLog,
    });

    // The grilling card's service, as calls recorded and a result the test sets.
    const grillCalls: unknown[][] = [];
    let grillResult: GrillResult = {ok: true};
    let grillViews: GrillView[] = [];
    const grill = {
        views: () => grillViews,
        answer: (...args: unknown[]) => (grillCalls.push(['answer', ...args]), grillResult),
        ask: (...args: unknown[]) => (grillCalls.push(['ask', ...args]), grillResult),
        send: (...args: unknown[]) => (grillCalls.push(['send', ...args]), grillResult),
        queue: (...args: unknown[]) => (grillCalls.push(['queue', ...args]), grillResult),
        cancelQueue: (...args: unknown[]) => (grillCalls.push(['cancelQueue', ...args]), grillResult),
    };

    const service = new PhoneSessionsService({
        registry,
        running: {
            runningSessionIds: () =>
                registry
                    .snapshot()
                    .filter(([, s]) => !s.exited)
                    .map(([id]) => id),
        },
        projects: {
            list: (showArchived: boolean) =>
                showArchived
                    ? projects
                    : projects.map((p) => ({...p, sessions: p.sessions.filter((s) => !s.archived)})),
        },
        questions,
        grill,
        router: () => new AskRouteService({cli: caller.cli, timers: routeTimers, log: silentLog, call: ASK_PATCH_CALL}),
        launcher: {
            async open(request) {
                launches.push(request);
                addSession(request.sessionId, {projectPath: request.projectPath});
                return {ok: true, reattached: false};
            },
        },
        archiver: {
            archive(sessionId) {
                archived.push(sessionId);
                return archiveResult;
            },
        },
        snoozer: {
            snooze(sessionId, until) {
                snoozed.push([sessionId, until]);
            },
        },
        settings: {effective: () => ({permissionMode: 'auto', worktree: true})},
        errands: {mergeManager: () => mergeManager, queue: () => queueErrands},
        landing: {
            pullRequests: async (sessionId) => ghPullRequests.get(sessionId) ?? [],
            state: () => lanes,
            land: async (repository, number) => (landCalls.push(`land ${repository}#${number}`), landResult),
            unland: async (repository, number) => (landCalls.push(`unland ${repository}#${number}`), unlandResult),
        },
        renderer,
        voice: {
            connected(connection) {
                voiceCalls.push(['connected', connection.id]);
            },
            message(connection, message) {
                voiceCalls.push(['message', connection.id, message.type]);
            },
            disconnected(connection) {
                voiceCalls.push(['disconnected', connection.id]);
            },
        },
        battery: {connected() {}, disconnected() {}},
        chat: {
            message(connection, message) {
                chatCalls.push(['message', connection.id, message.type, message.sessionId]);
            },
            disconnected(connection) {
                chatCalls.push(['disconnected', connection.id]);
            },
            sessionForked(oldId, newId) {
                chatCalls.push(['sessionForked', oldId, newId]);
            },
        },
        plans: {
            async message(context, message) {
                planCalls.push({context, message});
            },
        },
        ids: {newId: () => `new-${++ids}`},
        clock: {now: () => 9_000},
        timers,
        log: silentLog,
    });

    const connect = (device = PHONE, connectionId = `conn-${device.id}`): FakeDeviceConnection => {
        const connection = fakeDeviceConnection(connectionId, device.id);
        service.connected(connection, device);
        return connection;
    };
    const send = (connection: FakeDeviceConnection, message: ClientMessage) => service.message(connection, message);
    const ask = (hookToolUseId = 'tu-1'): AskedQuestions => ({
        toolUseId: hookToolUseId,
        questions: [
            {
                question: 'Which store?',
                header: 'Store',
                multiSelect: false,
                options: [
                    {label: 'A', description: ''},
                    {label: 'B', description: ''},
                ],
            },
        ],
        toolInput: {},
    });

    return {
        service,
        registry,
        renderer,
        timers,
        caller,
        ptys,
        launches,
        archived,
        snoozed,
        questions,
        addSession,
        connect,
        send,
        ask,
        voiceCalls,
        grillCalls,
        setGrillResult: (result: GrillResult) => {
            grillResult = result;
        },
        setGrillViews: (views: GrillView[]) => {
            grillViews = views;
        },
        chatCalls,
        planCalls,
        setProjects: (next: Project[]) => {
            projects = next;
        },
        failArchive: (error: string) => {
            archiveResult = {ok: false, error};
        },
        setMergeManager: (next: MergeManagerState) => {
            mergeManager = next;
        },
        setQueueErrands: (next: QueueErrandView[]) => {
            queueErrands = next;
        },
        landCalls,
        setLanes: (next: MergeManagerState) => {
            lanes = next;
        },
        setGhPullRequests: (sessionId: string, prs: LinkedPr[]) => {
            ghPullRequests.set(sessionId, prs);
        },
        setLandResult: (next: LandResult) => {
            landResult = next;
        },
        setUnlandResult: (next: GitHubWrite) => {
            unlandResult = next;
        },
    };
}

/** The Merge manager with one landed PR, #431, whose fix errand is `errandSession`. */
function managerWith(stage: LaneStage, errandSession: string): MergeManagerState {
    const pr = {...landedPr(431, 5, 'switchboard', stage, {errand: errandSession}), place: null};
    return {
        lanes: [{repository: REPO, kind: 'switchboard', approvalLostOnPush: false, pullRequests: [pr]}],
        needsYou: 0,
    } as MergeManagerState;
}

/** Let the awaited routing call and launch run on. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

// ── The list ──

test('a phone that connects is sent the running sessions, the questions and the grilling rounds', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    h.setProjects([{projectPath: APP, folder: '-code-app', sessions: [row('s1', {aiTitle: 'Fix login'}), row('old')]}]);

    /* When */
    const phone = h.connect();

    /* Then */
    assert.deepEqual(phone.sent, [
        {
            type: 'sessions',
            sessions: [
                {
                    id: 's1',
                    name: 'Fix login',
                    project: 'app',
                    projectPath: APP,
                    remote: null,
                    state: 'idle',
                    waiting: null,
                    owner: {kind: 'mac'},
                    changedAt: 0,
                },
            ],
        },
        {type: 'questions', pending: []},
        {type: 'grill', views: []},
    ]);
});

test('the list is in the sidebar order: needing you, then idle by recency, then working by start', () => {
    /* Given */
    const h = harness();
    for (const id of ['busy-old', 'busy-new', 'idle-old', 'idle-new', 'asking']) h.addSession(id);
    h.setProjects([
        {
            projectPath: APP,
            folder: '-code-app',
            sessions: [
                row('busy-old', {created: '2026-10-01T08:00:00.000Z', modified: '2026-10-01T12:00:00.000Z'}),
                row('busy-new', {created: '2026-10-01T09:00:00.000Z', modified: '2026-10-01T09:30:00.000Z'}),
                row('idle-old', {modified: '2026-10-01T10:00:00.000Z'}),
                row('idle-new', {modified: '2026-10-01T11:00:00.000Z'}),
                row('asking', {modified: '2026-09-01T10:00:00.000Z'}),
            ],
        },
    ]);
    const phone = h.connect();
    phone.clear();

    /* When */
    h.service.cliBusyState('busy-old', true);
    h.service.cliBusyState('busy-new', true);
    h.service.sessionNeedsAttention('asking');
    h.timers.tick();

    /* Then */
    const [list] = phone.of('sessions');
    assert.deepEqual(
        list.sessions.map((s) => [s.id, s.state]),
        [
            ['asking', 'needs-you'],
            ['idle-new', 'idle'],
            ['idle-old', 'idle'],
            ['busy-new', 'busy'],
            ['busy-old', 'busy'],
        ],
    );
    assert.equal(list.sessions[0].waiting, 'terminal');
    assert.equal(list.sessions[0].changedAt, 9_000);
});

test('a turn that ended with background work shows as busy, one with only watches as idle', () => {
    /* Given */
    const h = harness();
    h.addSession('building');
    h.addSession('watching');
    const phone = h.connect();
    phone.clear();

    /* When */
    h.service.sessionBackgroundTasks('building', [{id: 'b1', description: 'npm test', watch: false}]);
    h.service.sessionBackgroundTasks('watching', [{id: 'b2', description: 'Watch CI', watch: true}]);
    h.timers.tick();

    /* Then */
    const [list] = phone.of('sessions');
    assert.deepEqual(Object.fromEntries(list.sessions.map((s) => [s.id, s.state])), {
        building: 'busy',
        watching: 'idle',
    });
});

test('changes close together go out as one list', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();
    phone.clear();

    /* When */
    h.service.cliBusyState('s1', true);
    h.service.cliBusyState('s1', false);
    h.service.sessionsChanged();
    h.timers.tick();

    /* Then */
    assert.equal(phone.of('sessions').length, 1);
});

test('a session waiting on questions needs you, and the phones get the questions', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();
    phone.clear();

    /* When */
    h.questions.receive('s1', h.ask(), () => {});
    h.timers.tick();

    /* Then */
    assert.equal(phone.of('questions')[0].pending[0].toolUseId, 'tu-1');
    const [list] = phone.of('sessions');
    assert.deepEqual([list.sessions[0].state, list.sessions[0].waiting], ['needs-you', 'questions']);
});

test('a session with no row yet, and a turn starting, clear what it showed', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();
    h.service.sessionNeedsAttention('s1');
    phone.clear();

    /* When */
    h.service.cliBusyState('s1', true);
    h.timers.tick();

    /* Then */
    const [list] = phone.of('sessions');
    assert.deepEqual(
        [list.sessions[0].name, list.sessions[0].state, list.sessions[0].waiting],
        ['New session', 'busy', null],
    );
});

test('a re-key moves the row and the stream, and an exit is told once under the new id', () => {
    /* Given */
    const h = harness();
    h.addSession('old');
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 'old', cols: 40, rows: 20});
    phone.clear();

    /* When */
    h.registry.rekey('old', 'new');
    h.service.sessionForked('old', 'new');
    h.service.terminalData('new', 'after');
    h.service.processExited('new', 0);
    h.service.processExited('old', 0);

    /* Then */
    assert.deepEqual(phone.of('session-rekeyed'), [{type: 'session-rekeyed', from: 'old', to: 'new'}]);
    assert.deepEqual(phone.frames, [['new', 'after']]);
    assert.deepEqual(phone.of('exited'), [{type: 'exited', sessionId: 'new', exitCode: 0}]);
});

// ── Errands ──

test("a Merge manager fix errand's session carries what it is doing for which PR", () => {
    /* Given */
    const h = harness();
    h.addSession('fixer');
    h.addSession('mine');
    h.setMergeManager(managerWith({kind: 'fixing', cause: 'checks'}, 'fixer'));

    /* When */
    const phone = h.connect();

    /* Then */
    const [list] = phone.of('sessions');
    const byId = Object.fromEntries(list.sessions.map((s) => [s.id, s.errand]));
    assert.deepEqual(byId.fixer, {
        kind: 'fix',
        number: 431,
        repository: REPO,
        doing: 'fixing checks',
        needsYou: false,
    });
    assert.equal('errand' in list.sessions.find((s) => s.id === 'mine')!, false);
});

test('a stuck queue nudge is an errand that needs you', () => {
    /* Given */
    const h = harness();
    h.addSession('nudger');
    h.setQueueErrands([errand('nudger', {kind: 'nudge', repository: REPO, number: 398, state: 'needs-you'})]);

    /* When */
    const phone = h.connect();

    /* Then */
    const [list] = phone.of('sessions');
    assert.deepEqual(list.sessions[0].errand, {
        kind: 'nudge',
        number: 398,
        repository: REPO,
        doing: 'stopped',
        needsYou: true,
    });
});

test('a finished queue errand is no longer marked', () => {
    /* Given */
    const h = harness();
    h.addSession('done');
    h.setQueueErrands([errand('done', {state: 'done'})]);

    /* When */
    const phone = h.connect();

    /* Then */
    const [list] = phone.of('sessions');
    assert.equal(list.sessions[0].errand, undefined);
});

test('an errand stored under an id its session has since left is marked under the new id', () => {
    /* Given */
    const h = harness();
    h.addSession('old');
    h.registry.rekey('old', 'new');
    h.setQueueErrands([errand('old', {kind: 'fix'})]);

    /* When */
    const phone = h.connect();

    /* Then */
    const [list] = phone.of('sessions');
    assert.deepEqual(
        list.sessions.map((s) => [s.id, s.errand?.kind]),
        [['new', 'fix']],
    );
});

test('the errands changing sends the list again', () => {
    /* Given */
    const h = harness();
    h.addSession('fixer');
    const phone = h.connect();
    phone.clear();
    h.setMergeManager(
        managerWith({kind: 'needsYou', reason: {kind: 'errand-stopped', question: 'Which side?'}}, 'fixer'),
    );

    /* When */
    h.service.errandsChanged();
    h.timers.tick();

    /* Then */
    const [list] = phone.of('sessions');
    assert.deepEqual([list.sessions[0].errand?.doing, list.sessions[0].errand?.needsYou], ['stopped: asks', true]);
});

// ── Archiving ──

test('archive archives the session under its current id and answers the phone under the id it sent', () => {
    /* Given */
    const h = harness();
    h.addSession('old');
    const phone = h.connect();
    h.registry.rekey('old', 'new');
    h.service.sessionForked('old', 'new');
    phone.clear();

    /* When */
    h.send(phone, {type: 'archive', sessionId: 'old'});

    /* Then */
    assert.deepEqual(h.archived, ['new']);
    assert.deepEqual(phone.of('archive-result'), [{type: 'archive-result', sessionId: 'old', ok: true}]);
});

test('a session that has already exited can still be archived', () => {
    /* Given */
    const h = harness();
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'archive', sessionId: 'gone'});

    /* Then */
    assert.deepEqual(h.archived, ['gone']);
    assert.deepEqual(phone.of('archive-result'), [{type: 'archive-result', sessionId: 'gone', ok: true}]);
});

test('an archive that fails tells the phone why', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    h.failArchive('Could not stop it');
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'archive', sessionId: 's1'});

    /* Then */
    assert.deepEqual(phone.of('archive-result'), [
        {type: 'archive-result', sessionId: 's1', ok: false, error: 'Could not stop it'},
    ]);
});

test('a session archived elsewhere is pushed to every phone, under the id it is running under now', () => {
    /* Given */
    const h = harness();
    h.addSession('old');
    const phone = h.connect();
    const other = h.connect(OTHER_PHONE);
    h.registry.rekey('old', 'new');
    h.service.sessionForked('old', 'new');
    phone.clear();
    other.clear();

    /* When */
    h.service.sessionArchived('old');

    /* Then */
    assert.deepEqual(phone.of('archived'), [{type: 'archived', sessionId: 'new'}]);
    assert.deepEqual(other.of('archived'), [{type: 'archived', sessionId: 'new'}]);
});

test('a session that has already exited is pushed as archived under the id it had', () => {
    /* Given */
    const h = harness();
    const phone = h.connect();
    phone.clear();

    /* When */
    h.service.sessionArchived('gone');

    /* Then */
    assert.deepEqual(phone.of('archived'), [{type: 'archived', sessionId: 'gone'}]);
});

// ── Snoozing ──

test('snooze writes the time under the session’s current id, reloads the sidebar and sends the list', () => {
    /* Given */
    const h = harness();
    h.addSession('old');
    const phone = h.connect();
    h.registry.rekey('old', 'new');
    h.service.sessionForked('old', 'new');
    h.timers.tick();
    phone.clear();
    const until = Date.parse('2026-11-30T08:00:00.000Z');

    /* When */
    h.send(phone, {type: 'snooze', sessionId: 'old', until});
    h.timers.tick();

    /* Then */
    assert.deepEqual(h.snoozed, [['new', '2026-11-30T08:00:00.000Z']]);
    assert.equal(h.renderer.only('projectsChanged').length, 1);
    assert.equal(phone.of('sessions').length, 1);
});

test('snooze with no time wakes the session', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'snooze', sessionId: 's1', until: null});

    /* Then */
    assert.deepEqual(h.snoozed, [['s1', null]]);
});

test('a snoozed session is still listed, with the time it wakes in epoch ms', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    h.setProjects([
        {projectPath: APP, folder: '-code-app', sessions: [row('s1', {snoozedUntil: '2026-11-30T08:00:00.000Z'})]},
    ]);

    /* When */
    const phone = h.connect();

    /* Then */
    assert.equal(lastList(phone)[0]!.snoozedUntil, Date.parse('2026-11-30T08:00:00.000Z'));
});

test('a snooze whose time has passed is left out of the session', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    // The harness clock stands at 9,000 ms; this snooze ended at 1,000.
    h.setProjects([
        {projectPath: APP, folder: '-code-app', sessions: [row('s1', {snoozedUntil: '1970-01-01T00:00:01.000Z'})]},
    ]);

    /* When */
    const phone = h.connect();

    /* Then */
    assert.equal('snoozedUntil' in lastList(phone)[0]!, false);
});

// ── The terminal ──

test('attach sends attached, replays the buffer, then streams; a second phone gets its own replay', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const session = h.registry.get('s1')!;
    session.output.append('hello ');
    session.altScreen = true;
    const phone = h.connect();
    const other = h.connect(OTHER_PHONE);

    /* When */
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.service.terminalData('s1', 'live');
    h.send(other, {type: 'attach', sessionId: 's1', cols: 50, rows: 25});
    h.service.terminalData('s1', 'more');

    /* Then */
    assert.deepEqual(phone.of('attached'), [{type: 'attached', sessionId: 's1', owner: {kind: 'mac'}}]);
    assert.deepEqual(phone.frames, [
        ['s1', ENTER_ALT_SCREEN],
        ['s1', 'hello '],
        ['s1', HIDE_CURSOR],
        ['s1', 'live'],
        ['s1', 'more'],
    ]);
    assert.deepEqual(other.frames, [
        ['s1', ENTER_ALT_SCREEN],
        ['s1', 'hello '],
        ['s1', HIDE_CURSOR],
        ['s1', 'more'],
    ]);
});

test('detach stops the stream', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    phone.clear();

    /* When */
    h.send(phone, {type: 'detach', sessionId: 's1'});
    h.service.terminalData('s1', 'unseen');

    /* Then */
    assert.deepEqual(phone.frames, []);
});

test('input and sizes from a phone that is not active never reach the PTY', () => {
    /* Given */
    const h = harness();
    const pty = h.addSession('s1');
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});

    /* When */
    h.send(phone, {type: 'input', sessionId: 's1', data: 'ls\r'});
    h.send(phone, {type: 'size', sessionId: 's1', cols: 42, rows: 22});

    /* Then */
    assert.deepEqual(pty.writes, []);
    assert.deepEqual(pty.resizes, []);
    assert.equal(h.service.macInputAllowed('s1'), true);
});

test('use here makes the phone active: the PTY takes its last size, nudged, and everyone is told', () => {
    /* Given */
    const h = harness();
    const pty = h.addSession('s1');
    const phone = h.connect();
    const other = h.connect(OTHER_PHONE);
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.send(phone, {type: 'size', sessionId: 's1', cols: 42, rows: 22});

    /* When */
    h.send(phone, {type: 'use-here', sessionId: 's1'});
    h.timers.tick();
    h.timers.tick();

    /* Then */
    assert.deepEqual(pty.resizes, [
        [42, 22],
        [43, 22],
        [42, 22],
    ]);
    const owner = {kind: 'device', deviceId: 'phone-1', name: 'Pixel 9'};
    assert.deepEqual(other.of('owner'), [{type: 'owner', sessionId: 's1', owner}]);
    assert.deepEqual(phone.of('owner'), [{type: 'owner', sessionId: 's1', owner}]);
    assert.deepEqual(h.renderer.only('terminalOwnerChanged'), [['terminalOwnerChanged', 's1', owner]]);
    assert.deepEqual(h.service.owners(), {s1: owner});
});

test('the active phone types and resizes; the Mac does neither', () => {
    /* Given */
    const h = harness();
    const pty = h.addSession('s1');
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.send(phone, {type: 'use-here', sessionId: 's1'});
    h.timers.tick();
    h.timers.tick();
    pty.resizes.length = 0;

    /* When */
    h.send(phone, {type: 'input', sessionId: 's1', data: 'yes\r'});
    h.send(phone, {type: 'size', sessionId: 's1', cols: 41, rows: 20});
    const macTakes = h.service.macResized('s1', 120, 40);

    /* Then */
    assert.deepEqual(pty.writes, ['yes\r']);
    assert.deepEqual(pty.resizes, [[41, 20]]);
    assert.equal(macTakes, false);
    assert.equal(h.service.macInputAllowed('s1'), false);
});

test('the active phone attaching again at its size nudges the PTY, so the TUI repaints over the replay', () => {
    /* Given */
    const h = harness();
    const pty = h.addSession('s1');
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.send(phone, {type: 'use-here', sessionId: 's1'});
    h.timers.tick();
    h.timers.tick();
    h.send(phone, {type: 'detach', sessionId: 's1'});
    pty.resizes.length = 0;

    /* When */
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.timers.tick();
    h.timers.tick();

    /* Then */
    assert.deepEqual(pty.resizes, [
        [41, 20],
        [40, 20],
    ]);
});

test('the active phone attaching at a new size takes it, nudged', () => {
    /* Given */
    const h = harness();
    const pty = h.addSession('s1');
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.send(phone, {type: 'use-here', sessionId: 's1'});
    h.timers.tick();
    h.timers.tick();
    pty.resizes.length = 0;

    /* When */
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 90, rows: 30});
    h.timers.tick();
    h.timers.tick();

    /* Then */
    assert.deepEqual(pty.resizes, [
        [90, 30],
        [91, 30],
        [90, 30],
    ]);
});

test('a phone attaching to a session the Mac owns leaves the PTY alone', () => {
    /* Given */
    const h = harness();
    const pty = h.addSession('s1');
    h.service.macResized('s1', 120, 40);
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.timers.tick();
    h.timers.tick();

    /* Then */
    assert.deepEqual(pty.resizes, []);
});

test('a phone that disconnects keeps the session until use here on the Mac, which takes the Mac’s size', () => {
    /* Given */
    const h = harness();
    const pty = h.addSession('s1');
    h.service.macResized('s1', 120, 40);
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.send(phone, {type: 'use-here', sessionId: 's1'});
    h.timers.tick();
    h.timers.tick();
    pty.resizes.length = 0;

    /* When */
    h.service.disconnected(phone);
    const ownerAfterDrop = h.service.owners().s1;
    const result = h.service.useHereOnMac('s1');
    h.timers.tick();
    h.timers.tick();

    /* Then */
    assert.deepEqual(ownerAfterDrop, {kind: 'device', deviceId: 'phone-1', name: 'Pixel 9'});
    assert.deepEqual(result, {ok: true});
    assert.deepEqual(h.service.owners().s1, {kind: 'mac'});
    assert.deepEqual(pty.resizes, [
        [120, 40],
        [121, 40],
        [120, 40],
    ]);
    assert.equal(h.service.macResized('s1', 100, 30), true);
});

test('use here on the Mac with its size resizes at once', () => {
    /* Given */
    const h = harness();
    const pty = h.addSession('s1');
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.send(phone, {type: 'use-here', sessionId: 's1'});
    pty.resizes.length = 0;

    /* When */
    h.service.useHereOnMac('s1', 110, 35);

    /* Then */
    assert.deepEqual(pty.resizes, [[110, 35]]);
});

test('use here on the Mac for a session that is not running says so', () => {
    /* Given */
    const h = harness();

    /* When */
    const result = h.service.useHereOnMac('gone');

    /* Then */
    assert.equal(result.ok, false);
});

test('a removed device gives its sessions back to the Mac', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    h.service.macResized('s1', 120, 40);
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.send(phone, {type: 'use-here', sessionId: 's1'});
    h.service.disconnected(phone);
    const other = h.connect(OTHER_PHONE);

    /* When */
    h.service.deviceRemoved('phone-1');

    /* Then */
    assert.deepEqual(other.of('owner'), [{type: 'owner', sessionId: 's1', owner: {kind: 'mac'}}]);
    assert.equal(h.service.macInputAllowed('s1'), true);
});

test('a plain terminal resized from the phone keeps the redraw out of its buffer and gets no nudge', () => {
    /* Given */
    const h = harness();
    const pty = h.addSession('t1', {plain: true});
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 't1', cols: 40, rows: 20});

    /* When */
    h.send(phone, {type: 'use-here', sessionId: 't1'});
    const suppressed = h.registry.get('t1')!.output.suppressed;
    h.timers.tick();

    /* Then */
    assert.equal(suppressed, true);
    assert.equal(h.registry.get('t1')!.output.suppressed, false);
    assert.deepEqual(pty.resizes, [[40, 20]]);
});

// ── Questions ──

test('answering on the phone answers, settles as the phone’s, and makes the phone active', () => {
    /* Given */
    const h = harness();
    const pty = h.addSession('s1');
    let replied = 0;
    h.questions.receive('s1', h.ask(), () => {
        replied++;
    });
    const phone = h.connect();
    const other = h.connect(OTHER_PHONE);
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});

    /* When */
    h.send(phone, {type: 'answer', sessionId: 's1', toolUseId: 'tu-1', answers: {'Which store?': 'A'}});

    /* Then */
    assert.equal(replied, 1);
    assert.deepEqual(phone.of('answer-result'), [
        {type: 'answer-result', sessionId: 's1', toolUseId: 'tu-1', ok: true},
    ]);
    assert.deepEqual(other.of('questions-settled'), [
        {type: 'questions-settled', sessionId: 's1', toolUseId: 'tu-1', outcome: 'answered', answeredOn: 'phone'},
    ]);
    assert.deepEqual(h.renderer.only('questionsSettled')[0][1], {
        sessionId: 's1',
        toolUseId: 'tu-1',
        outcome: 'answered',
        answeredOn: 'phone',
    });
    assert.deepEqual(h.service.owners().s1, {kind: 'device', deviceId: 'phone-1', name: 'Pixel 9'});
    assert.deepEqual(pty.resizes[0], [40, 20]);
});

test('the first answer wins: a second from another phone is told the questions are gone', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    h.questions.receive('s1', h.ask(), () => {});
    const phone = h.connect();
    const other = h.connect(OTHER_PHONE);
    h.send(phone, {type: 'answer', sessionId: 's1', toolUseId: 'tu-1', answers: {'Which store?': 'A'}});

    /* When */
    h.send(other, {type: 'answer', sessionId: 's1', toolUseId: 'tu-1', answers: {'Which store?': 'B'}});

    /* Then */
    const [result] = other.of('answer-result');
    assert.equal(result.ok, false);
    assert.deepEqual(h.service.owners().s1, {kind: 'device', deviceId: 'phone-1', name: 'Pixel 9'});
});

test('answering on the Mac makes the Mac active again', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();
    h.send(phone, {type: 'attach', sessionId: 's1', cols: 40, rows: 20});
    h.send(phone, {type: 'use-here', sessionId: 's1'});
    h.questions.receive('s1', h.ask(), () => {});
    phone.clear();

    /* When */
    h.questions.answer('s1', 'tu-1', {'Which store?': 'A'});

    /* Then */
    assert.deepEqual(phone.of('questions-settled')[0].answeredOn, 'mac');
    assert.deepEqual(phone.of('owner'), [{type: 'owner', sessionId: 's1', owner: {kind: 'mac'}}]);
});

test('a withdrawn set settles on the phones with nowhere it was answered, and moves nothing', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const handle = h.questions.receive('s1', h.ask(), () => {});
    const phone = h.connect();

    /* When */
    handle.withdraw();

    /* Then */
    assert.deepEqual(phone.of('questions-settled'), [
        {type: 'questions-settled', sessionId: 's1', toolUseId: 'tu-1', outcome: 'withdrawn', answeredOn: null},
    ]);
    assert.deepEqual(phone.of('questions').at(-1), {type: 'questions', pending: []});
    assert.deepEqual(h.service.owners(), {});
});

// ── Ask Patch ──

// ── The grilling card ──

test('grilling calls from a phone go to the grilling service as the phone’s', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'grill-answer', sessionId: 's1', roundId: 'b1', revision: 1, place: 2, answer: null});
    h.send(phone, {type: 'grill-ask', sessionId: 's1', roundId: 'b1', revision: 1, place: 0, text: null});
    h.send(phone, {type: 'grill-queue', sessionId: 's1', roundId: 'b1'});
    h.send(phone, {type: 'grill-cancel-queue', sessionId: 's1', roundId: 'b1'});

    /* Then */
    assert.deepEqual(h.grillCalls, [
        ['answer', 's1', 'b1', 1, 2, null, 'phone'],
        ['ask', 's1', 'b1', 1, 0, null],
        ['queue', 's1', 'b1'],
        ['cancelQueue', 's1', 'b1'],
    ]);
    assert.deepEqual(phone.of('grill-error'), []);
});

test('a grilling call that fails is told to the phone that made it', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();
    const other = h.connect(OTHER_PHONE);
    h.setGrillResult({ok: false, error: 'Claude is busy; send once it stops'});

    /* When */
    h.send(phone, {type: 'grill-send', sessionId: 's1', roundId: 'b1'});

    /* Then */
    assert.deepEqual(phone.of('grill-error'), [
        {type: 'grill-error', sessionId: 's1', roundId: 'b1', error: 'Claude is busy; send once it stops'},
    ]);
    assert.deepEqual(other.of('grill-error'), []);
    assert.equal(h.service.owners().s1, undefined, 'nothing moved');
});

test('sending a round from a phone makes the phone active', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'grill-send', sessionId: 's1', roundId: 'b1'});

    /* Then */
    assert.deepEqual(h.grillCalls, [['send', 's1', 'b1', 'phone']]);
    assert.deepEqual(h.service.owners().s1, {kind: 'device', deviceId: 'phone-1', name: 'Pixel 9'});
});

test('every grilling change sends every phone all open rounds', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();
    const view: GrillView = {
        sessionId: 's1',
        roundId: 'b1',
        revision: 0,
        preamble: '',
        questions: [],
        dropped: 0,
        agentsRunning: 0,
        send: 'idle',
        asking: null,
    };
    h.setGrillViews([view]);

    /* When */
    h.service.grillChanged({sessionId: 's1', view});

    /* Then */
    assert.deepEqual(phone.of('grill').at(-1), {type: 'grill', views: [view]});
});

test('a confident answer starts the session with the default options, owned by the phone at its size', async () => {
    /* Given */
    const h = harness();
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'ask', requestId: 'r1', text: 'fix the app', cols: 40, rows: 20});
    h.caller.calls[0].finish(answered({projectPath: APP, confident: true, candidates: [APP], prompt: 'Fix the app.'}));
    await settle();

    /* Then */
    assert.deepEqual(h.launches, [
        {
            sessionId: 'new-1',
            projectPath: APP,
            isNew: true,
            options: {permissionMode: 'auto', worktree: true, initialPrompt: 'Fix the app.'},
        },
    ]);
    assert.deepEqual(phone.of('ask-result'), [
        {type: 'ask-result', requestId: 'r1', result: {kind: 'confident', sessionId: 'new-1', project: 'app'}},
    ]);
    const owner = {kind: 'device', deviceId: 'phone-1', name: 'Pixel 9'};
    assert.deepEqual(h.renderer.only('terminalOwnerChanged'), [['terminalOwnerChanged', 'new-1', owner]]);
    assert.deepEqual(h.ptys.get('new-1')!.resizes[0], [40, 20]);
    assert.equal(h.service.macInputAllowed('new-1'), false);
});

test('an unsure answer offers the candidates with their latest session title, and the prompt', async () => {
    /* Given */
    const h = harness();
    h.setProjects([
        {
            projectPath: APP,
            folder: '-code-app',
            sessions: [
                row('a1', {aiTitle: 'Login bug', modified: '2026-10-02T00:00:00.000Z'}),
                row('a0', {aiTitle: 'Older'}),
            ],
        },
        {projectPath: SITE, folder: '-code-site', sessions: []},
    ]);
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'ask', requestId: 'r1', text: 'fix it'});
    h.caller.calls[0].finish(
        answered({projectPath: null, confident: false, candidates: [APP, SITE], prompt: 'Fix it.'}),
    );
    await settle();

    /* Then */
    assert.deepEqual(phone.of('ask-result'), [
        {
            type: 'ask-result',
            requestId: 'r1',
            result: {
                kind: 'unsure',
                prompt: 'Fix it.',
                candidates: [
                    {path: APP, folder: 'app', recentTitle: 'Login bug'},
                    {path: SITE, folder: 'site', recentTitle: null},
                ],
            },
        },
    ]);
    assert.deepEqual(h.launches, []);
});

test('no match and a failed call answer with Patch’s line', async () => {
    /* Given */
    const h = harness();
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'ask', requestId: 'r1', text: 'something'});
    h.caller.calls[0].finish(answered({projectPath: null, confident: false, candidates: [], prompt: ''}));
    await settle();
    h.send(phone, {type: 'ask', requestId: 'r2', text: 'again'});
    h.caller.calls[1].finish({exitCode: 1, stdout: '', stderr: 'boom'});
    await settle();

    /* Then */
    const [noMatch, failed] = phone.of('ask-result').map((message) => message.result.kind);
    assert.deepEqual([noMatch, failed], ['noMatch', 'failed']);
});

test('ask-cancel kills the call and answers cancelled', async () => {
    /* Given */
    const h = harness();
    const phone = h.connect();
    h.send(phone, {type: 'ask', requestId: 'r1', text: 'fix the app'});

    /* When */
    h.send(phone, {type: 'ask-cancel', requestId: 'r1'});
    await settle();

    /* Then */
    assert.equal(h.caller.calls[0].signal.aborted, true);
    assert.deepEqual(phone.of('ask-result'), [{type: 'ask-result', requestId: 'r1', result: {kind: 'cancelled'}}]);
});

test('a phone disconnecting kills its call, and nothing starts', async () => {
    /* Given */
    const h = harness();
    const phone = h.connect();
    h.send(phone, {type: 'ask', requestId: 'r1', text: 'fix the app'});

    /* When */
    h.service.disconnected(phone);
    h.caller.calls[0].finish(answered({projectPath: APP, confident: true, candidates: [APP], prompt: 'Fix.'}));
    await settle();

    /* Then */
    assert.equal(h.caller.calls[0].signal.aborted, true);
    assert.deepEqual(h.launches, []);
    assert.deepEqual(phone.of('ask-result'), []);
});

test('two phones asking at once never cancel each other', async () => {
    /* Given */
    const h = harness();
    const phone = h.connect();
    const other = h.connect(OTHER_PHONE);

    /* When */
    h.send(phone, {type: 'ask', requestId: 'r1', text: 'one'});
    h.send(other, {type: 'ask', requestId: 'r2', text: 'two'});

    /* Then */
    assert.deepEqual(
        h.caller.calls.map((call) => call.signal.aborted),
        [false, false],
    );
});

test('ask-start starts in the picked project with the prompt, owned by the phone', async () => {
    /* Given */
    const h = harness();
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'ask-start', requestId: 'r1', projectPath: SITE, prompt: 'Tidy the CSS', cols: 40, rows: 20});
    await settle();

    /* Then */
    assert.deepEqual(
        h.launches.map((l) => [l.projectPath, l.options?.initialPrompt]),
        [[SITE, 'Tidy the CSS']],
    );
    assert.deepEqual(phone.of('ask-started'), [{type: 'ask-started', requestId: 'r1', sessionId: 'new-1'}]);
    assert.equal(h.service.owners()['new-1'].kind, 'device');
});

test('ask-start refuses a project Ask Patch would not offer', async () => {
    /* Given */
    const h = harness();
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'ask-start', requestId: 'r1', projectPath: 'ssh://me@host/srv', prompt: 'hi'});
    await settle();

    /* Then */
    assert.equal(phone.of('ask-error').length, 1);
    assert.deepEqual(h.launches, []);
});

test('list-projects answers the local projects with how many sessions run in each', () => {
    /* Given */
    const h = harness();
    h.addSession('s1', {projectPath: APP});
    h.addSession('s2', {projectPath: APP});
    h.setProjects([
        {projectPath: APP, folder: '-code-app', sessions: []},
        {projectPath: `${APP}/.claude/worktrees/feature`, folder: 'wt', sessions: []},
        {projectPath: 'ssh://me@host/srv', folder: 'srv', sessions: [], remote: true},
    ]);
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'list-projects'});

    /* Then */
    assert.deepEqual(phone.of('projects'), [{type: 'projects', projects: [{path: APP, folder: 'app', running: 2}]}]);
});

test('list-projects answers the project with the most recent session first, archived sessions included', () => {
    /* Given */
    const h = harness();
    h.setProjects([
        {projectPath: APP, folder: '-code-app', sessions: [row('a1', {modified: '2026-10-02T10:00:00.000Z'})]},
        {
            projectPath: SITE,
            folder: '-code-site',
            sessions: [row('s1', {projectPath: SITE, modified: '2026-10-03T10:00:00.000Z', archived: 1})],
        },
    ]);
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'list-projects'});

    /* Then */
    const [answer] = phone.of('projects');
    assert.deepEqual(
        answer?.projects.map((p) => p.path),
        [SITE, APP],
    );
});

test('nothing is pushed while no phone is connected', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');

    /* When */
    h.service.cliBusyState('s1', true);

    /* Then */
    assert.equal(h.timers.pending, 0);
});

// ── Voice ──

test('a phone is handed to the voice service on welcome, with its voice messages, and when it goes', () => {
    /* Given */
    const h = harness();
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'voice-start', voiceId: 'v1', sessionId: 's1'});
    h.send(phone, {type: 'voice-chunk', voiceId: 'v1', seq: 0, audio: 'AAAA'});
    h.send(phone, {type: 'voice-end', voiceId: 'v1'});
    h.send(phone, {type: 'voice-cancel', voiceId: 'v1'});
    h.service.disconnected(phone);

    /* Then */
    assert.deepEqual(h.voiceCalls, [
        ['connected', phone.id],
        ['message', phone.id, 'voice-start'],
        ['message', phone.id, 'voice-chunk'],
        ['message', phone.id, 'voice-end'],
        ['message', phone.id, 'voice-cancel'],
        ['disconnected', phone.id],
    ]);
});

// ── Chat ──

test('chat subscriptions go to the chat service, which hears of re-keys and of the phone going', () => {
    /* Given */
    const h = harness();
    h.addSession('old');
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'chat-subscribe', sessionId: 'old'});
    h.service.sessionForked('old', 'new');
    h.send(phone, {type: 'chat-unsubscribe', sessionId: 'new'});
    h.service.disconnected(phone);

    /* Then */
    assert.deepEqual(h.chatCalls, [
        ['message', phone.id, 'chat-subscribe', 'old'],
        ['sessionForked', 'old', 'new'],
        ['message', phone.id, 'chat-unsubscribe', 'new'],
        ['disconnected', phone.id],
    ]);
});

// ── Plans ──

test('a plan start goes to the plans service, whose launch starts a session the phone owns at its size', async () => {
    /* Given */
    const h = harness();
    const phone = h.connect();
    h.send(phone, {
        type: 'plan-start',
        requestId: 'r1',
        projectPath: APP,
        plan: {repository: 'me/app', number: 7},
        start: {kind: 'level'},
        cols: 40,
        rows: 20,
    });
    const {context} = h.planCalls[0]!;

    /* When */
    const started = await context.launch('/code/app/.claude/worktrees/12-fix', {initialPrompt: 'Work on #12'});

    /* Then */
    assert.deepEqual(started, {sessionId: 'new-1'});
    assert.deepEqual(
        h.launches.map((l) => [l.projectPath, l.options?.initialPrompt]),
        [['/code/app/.claude/worktrees/12-fix', 'Work on #12']],
    );
    assert.equal(h.service.owners()['new-1'].kind, 'device');
    assert.deepEqual(h.ptys.get('new-1')!.resizes.at(-1), [40, 20]);
});

test('a plans answer reaches the phone that asked, and not once it has gone', () => {
    /* Given */
    const h = harness();
    const phone = h.connect();
    h.send(phone, {type: 'plans-list'});
    const {context} = h.planCalls[0]!;

    /* When */
    context.send({type: 'plans', sections: []});
    h.service.disconnected(phone);
    context.send({type: 'plans', sections: []});

    /* Then */
    assert.equal(phone.of('plans').length, 1);
});

// ── Land it ──

const PR_URL = `https://github.com/${REPO}/pull/431`;

/** A session whose transcript opened #431 in REPO. */
function withPullRequest(h: ReturnType<typeof harness>, id = 's1'): void {
    h.addSession(id);
    h.setProjects([
        {
            projectPath: APP,
            folder: '-code-app',
            sessions: [row(id, {pullRequests: [{number: 431, url: PR_URL, repository: REPO}]})],
        },
    ]);
}

/** #431 as `gh` read it. */
function linkedPr(state: 'open' | 'draft', mine = true): LinkedPr {
    return {
        kind: 'pr',
        key: `pr:${PR_URL}`,
        title: 'PR 431',
        url: PR_URL,
        repository: REPO,
        number: 431,
        status: {state, checks: 'passing', dot: 'green', mine} as LinkedPr['status'],
    };
}

/** The Merge manager with #431 landed, 2nd in its lane. */
function landedLanes(): MergeManagerState {
    const pr = {...landedPr(431, 5, 'switchboard'), place: 2};
    return {
        lanes: [{repository: REPO, kind: 'switchboard', approvalLostOnPush: false, pullRequests: [pr]}],
        needsYou: 0,
    } as MergeManagerState;
}

function lastList(phone: FakeDeviceConnection) {
    const lists = phone.of('sessions');
    return lists[lists.length - 1]!.sessions;
}

test('a session with a pull request in its transcript is listed with Land it for it', () => {
    /* Given */
    const h = harness();
    withPullRequest(h);

    /* When */
    const phone = h.connect();

    /* Then */
    assert.deepEqual(lastList(phone)[0]!.land, {repository: REPO, number: 431, offer: 'land', label: 'Land it'});
});

test('a session without a pull request is listed without land', () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    h.setProjects([{projectPath: APP, folder: '-code-app', sessions: [row('s1')]}]);

    /* When */
    const phone = h.connect();

    /* Then */
    assert.equal('land' in lastList(phone)[0]!, false);
});

test('a land check that finds a draft lists Land it disabled with the reason', async () => {
    /* Given */
    const h = harness();
    withPullRequest(h);
    h.setGhPullRequests('s1', [linkedPr('draft')]);
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'land-check', sessionId: 's1'});
    await settle();
    h.timers.tick();

    /* Then */
    assert.deepEqual(lastList(phone)[0]!.land, {
        repository: REPO,
        number: 431,
        offer: 'draft',
        label: 'Mark it ready for review first',
        dot: 'green',
    });
});

test('a land check gives Land it the pull request’s status dot, as the sidebar’s chip', async () => {
    /* Given */
    const h = harness();
    withPullRequest(h);
    h.setGhPullRequests('s1', [{...linkedPr('open'), status: {...linkedPr('open').status!, dot: 'amber'}}]);
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'land-check', sessionId: 's1'});
    await settle();
    h.timers.tick();

    /* Then */
    assert.equal(lastList(phone)[0]!.land?.dot, 'amber');
});

test('a pull request that has not been checked has no status dot', () => {
    /* Given */
    const h = harness();
    withPullRequest(h);

    /* When */
    const phone = h.connect();

    /* Then */
    assert.equal('dot' in lastList(phone)[0]!.land!, false);
});

test('a merged pull request’s dot is merged', () => {
    /* Given */
    const h = harness();
    withPullRequest(h);
    const pr = {...landedPr(431, 5, 'switchboard', {kind: 'merged', at: 0}), place: null};
    h.setLanes({
        lanes: [{repository: REPO, kind: 'switchboard', approvalLostOnPush: false, pullRequests: [pr]}],
        needsYou: 0,
    } as MergeManagerState);

    /* When */
    const phone = h.connect();

    /* Then */
    assert.equal(lastList(phone)[0]!.land?.dot, 'merged');
});

test('a land check that finds a teammate’s pull request still lists Land it, for main to judge', async () => {
    /* Given */
    const h = harness();
    withPullRequest(h);
    h.setGhPullRequests('s1', [linkedPr('open', false)]);
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'land-check', sessionId: 's1'});
    await settle();
    h.timers.tick();

    /* Then */
    assert.equal(lastList(phone)[0]!.land?.offer, 'land');
});

test('a landed pull request is listed with its stage', () => {
    /* Given */
    const h = harness();
    withPullRequest(h);
    h.setLanes(landedLanes());

    /* When */
    const phone = h.connect();

    /* Then */
    assert.deepEqual(lastList(phone)[0]!.land, {
        repository: REPO,
        number: 431,
        offer: 'landed',
        label: 'Landed · 2nd in connect',
    });
});

test('land hands the session’s pull request to the Merge manager and answers with the Mac’s toast', async () => {
    /* Given */
    const h = harness();
    withPullRequest(h);
    h.setLandResult({ok: true, landed: {...landedPr(431, 0, 'switchboard'), place: 2}} as LandResult);
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'land', sessionId: 's1'});
    await settle();

    /* Then */
    assert.deepEqual(h.landCalls, [`land ${REPO}#431`]);
    assert.deepEqual(phone.of('land-result'), [
        {type: 'land-result', sessionId: 's1', action: 'land', ok: true, text: "Landed #431 · 2nd in connect's lane"},
    ]);
});

test('a land the Merge manager refuses tells the phone why', async () => {
    /* Given */
    const h = harness();
    withPullRequest(h);
    h.setLandResult({ok: false, reason: 'it is closed'});
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'land', sessionId: 's1'});
    await settle();

    /* Then */
    assert.deepEqual(phone.of('land-result'), [
        {type: 'land-result', sessionId: 's1', action: 'land', ok: false, error: 'Could not land #431: it is closed'},
    ]);
});

test('land on a draft is refused without asking the Merge manager', async () => {
    /* Given */
    const h = harness();
    withPullRequest(h);
    h.setGhPullRequests('s1', [linkedPr('draft')]);
    const phone = h.connect();
    h.send(phone, {type: 'land-check', sessionId: 's1'});
    await settle();

    /* When */
    h.send(phone, {type: 'land', sessionId: 's1'});
    await settle();

    /* Then */
    assert.deepEqual(h.landCalls, []);
    assert.equal(phone.of('land-result')[0]!.error, 'Could not land #431: Mark it ready for review first');
});

test('land on a session without a pull request says so', async () => {
    /* Given */
    const h = harness();
    h.addSession('s1');
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'land', sessionId: 's1'});
    await settle();

    /* Then */
    assert.deepEqual(h.landCalls, []);
    assert.equal(phone.of('land-result')[0]!.error, 'Could not land: this session has no pull request');
});

test('unland takes a landed pull request back out of its lane, with no toast', async () => {
    /* Given */
    const h = harness();
    withPullRequest(h);
    h.setLanes(landedLanes());
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'unland', sessionId: 's1'});
    await settle();

    /* Then */
    assert.deepEqual(h.landCalls, [`unland ${REPO}#431`]);
    assert.deepEqual(phone.of('land-result'), [{type: 'land-result', sessionId: 's1', action: 'unland', ok: true}]);
});

test('unland on a pull request that is not landed is refused', async () => {
    /* Given */
    const h = harness();
    withPullRequest(h);
    const phone = h.connect();

    /* When */
    h.send(phone, {type: 'unland', sessionId: 's1'});
    await settle();

    /* Then */
    assert.deepEqual(h.landCalls, []);
    assert.equal(phone.of('land-result')[0]!.error, 'Could not unland #431: it is not landed');
});
