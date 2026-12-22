/**
 * What Quick Ask (#142) does with the text from the pop-up, in main (R1).
 *
 * Main routes it, with an `AskRouteService` of its own making the quick
 * routing call, so the pop-up and the empty-screen box never cancel each
 * other's requests. The answer goes through `quickAskOutcome` (R2), and what
 * that says is done here: a session is handed to the main window's renderer
 * to start (R3), the choices go back to the pop-up, or the main window comes
 * forward with the New Session picker. The pop-up is only told what to show.
 *
 * Starting a session never brings the main window forward: the user stays in
 * the app they were in. A closed main window is opened without focus (R4).
 *
 * A task or a save is written here too, with no session (C2): one `claude -p`
 * call allowed only that server's `capture` tool, from a config file that
 * exists for that call alone. The pop-up is told it is saving as soon as the
 * route says capture, and the ids are kept ten minutes for ⌘Z (C4). A failed
 * capture keeps its `captureId`, and sending the same text again retries it
 * without routing it again, so James never stores it twice (C5).
 *
 * Capturing a task is offered only while a BlaakTasks URL is set (#252): with
 * it empty, the routing call doesn't know the "task" kind, and a task capture
 * that comes back anyway takes the no-match path. With it set, the capture
 * goes to the `~/.claude.json` server with that URL, whatever its name.
 *
 * A simple question Patch can answer itself comes back as its answer, shown in
 * the pop-up, and starts nothing.
 *
 * ⌘Enter skips the routing call: a quick session starts on the text as typed.
 *
 * Before any of that, the pop-up searches the local projects it is given
 * here, most recently worked in first, and Enter on one opens a new session
 * there with no prompt. Unlike a routed start, that brings the main window
 * forward: the user picked a project to work in, not a task to hand over.
 *
 * The capture call is cold. Warming it would mean warming both servers'
 * processes each time the pop-up shows, before the route says which one, and
 * keeping a config with the token on disk while they wait; captures are the
 * rare send, so the ~1.5 s that would save isn't worth it.
 */
import {routeCandidates, folderName, NO_MATCH_LINE} from '../../domain/ask/route';
import {
    CAPTURE_SERVERS,
    captureArgs,
    captureTargets,
    noAnswerLine,
    readCaptureRun,
    readUndoRun,
    undoArgs,
} from '../../domain/ask/capture';
import {NO_QUICK_FOLDER_LINE, quickAskOutcome} from '../../domain/ask/quick-ask';
import {quickRouteArgs, quickRouteBootArgs, quickRoutePrompt, readQuickRouteRun} from '../../domain/ask/quick-route';
import type {QuickAskOutcome, QuickAskReply} from '../../domain/ask/quick-ask';
import {byRecency, sessionRecency} from '../../domain/project/project-recency';
import type {ProjectHit} from '../../domain/ask/project-search';
import type {CaptureReceipt} from '../../domain/ask/capture';
import type {CaptureTarget, QuickRouteResult, RouteRequest} from '../../domain/ask/model';
import type {ClaudeRun} from '../../domain/ask/route';
import type {Project} from '../../domain/project/project';
import {resolveBlaakTasksUrl} from '../../domain/settings/settings';
import {blaakTasksEndpoint} from '../../domain/tasks/model';
import type {GlobalSettings} from '../../domain/settings/settings';
import type {ClaudeCaller} from '../ports/claude-cli';
import type {TimerHandle, Timers} from '../ports/clock';
import type {IdGenerator} from '../ports/ids';
import type {Logger} from '../ports/logger';
import type {McpServers} from '../ports/mcp-servers';
import type {SkillCatalog} from '../ports/skill-catalog';
import type {MainWindowHost} from '../ports/main-window';
import type {QuickAskPanel} from '../ports/quick-ask-panel';
import type {RendererGateway} from '../ports/renderer-gateway';
import type {RouteCall} from './ask-route-service';

/**
 * Quick Ask's routing call: Ask Patch's, also asking whether it is a capture
 * (C1), into the targets `settings` offers now (#252).
 */
export function quickRouteCall(settings: {global(): GlobalSettings}): RouteCall<QuickRouteResult> {
    const targets = () => offeredTargets(settings.global());
    return {
        bootArgs: () => quickRouteBootArgs(targets()),
        prompt: quickRoutePrompt,
        args: (request) => quickRouteArgs(request, targets()),
        read: (run, request) => readQuickRouteRun(run, request, targets()),
    };
}

/** The capture targets Quick Ask offers: tasks only while a BlaakTasks URL is set. */
export function offeredTargets(global: GlobalSettings): CaptureTarget[] {
    return captureTargets(resolveBlaakTasksUrl(global) !== '');
}

/**
 * The `~/.claude.json` server a capture into `target` goes to, or null when
 * it isn't set up (C6): `james` for James, and for BlaakTasks the server with
 * the URL in Settings, whatever it is called (#252).
 */
export function captureServer(
    target: CaptureTarget,
    global: GlobalSettings,
    mcpServers: Pick<McpServers, 'has' | 'nameFor'>,
): string | null {
    if (target === 'tasks') {
        const url = resolveBlaakTasksUrl(global);
        return url ? mcpServers.nameFor(blaakTasksEndpoint(url)) : null;
    }
    return mcpServers.has(CAPTURE_SERVERS[target]) ? CAPTURE_SERVERS[target] : null;
}

/** How long a capture or an undo may take before it counts as failed. */
export const CAPTURE_TIMEOUT_MS = 30_000;

/** How long a capture's ids are kept for ⌘Z. */
export const UNDO_KEPT_MS = 10 * 60_000;

/** The part of `AskRouteService` this uses: its own instance, on `quickRouteCall`. */
export interface QuickRouter {
    route(request: RouteRequest): Promise<QuickRouteResult>;
    cancel(): void;
    warm(): void;
}

export interface QuickAskServiceDeps {
    router: QuickRouter;
    projects: {list(showArchived: boolean): Project[]};
    /** The skills a request may name, so the route keeps their names. */
    skills: SkillCatalog;
    settings: {global(): GlobalSettings};
    renderer: Pick<RendererGateway, 'launchRequested' | 'pickerRequested'>;
    mainWindow: MainWindowHost;
    panel: Pick<QuickAskPanel, 'onShown'>;
    /** The pop-up, told as a capture starts so it can say where it goes. */
    popUp: {saving(target: CaptureTarget): void};
    cli: Pick<ClaudeCaller, 'call'>;
    mcpServers: McpServers;
    ids: IdGenerator;
    timers: Timers;
    log: Logger;
    /**
     * "ask <worker> …" (#574): the worker's answer when the text names a hired
     * worker, or null to route it as before. Absent, nothing is asked.
     */
    askWorker?: (text: string) => Promise<QuickAskReply | null>;
}

/** A capture that failed, kept for the retry (C5). */
interface FailedCapture {
    /** What was typed, so the same send again is the retry. */
    typed: string;
    target: CaptureTarget;
    text: string;
    captureId: string;
}

export class QuickAskService {
    /** The rewritten prompt of the last unsure answer, for a choice from the list or Tab. */
    private choosing: {prompt: string; candidates: string[]} | null = null;
    private failed: FailedCapture | null = null;
    /** The last capture's ids and the server that stored them, for ⌘Z, until they expire. */
    private kept: {receipt: CaptureReceipt; server: string; timer: TimerHandle} | null = null;

    constructor(private readonly deps: QuickAskServiceDeps) {
        // A process booted while the user types, so Enter waits on the model only (S2).
        deps.panel.onShown(() => deps.router.warm());
    }

    /** Route what was typed and act on the answer. */
    public async route(text: string): Promise<QuickAskReply> {
        const {router, projects, log} = this.deps;
        this.choosing = null;
        const failed = this.failed;
        if (failed?.typed === text) return this.capture(failed.target, failed.text, text, failed.captureId);
        this.failed = null;
        if (this.deps.askWorker) {
            const asked = await this.deps.askWorker(text);
            if (asked) return asked;
        }
        const candidates = routeCandidates(projects.list(false));
        const skills = this.deps.skills.list(candidates.map((candidate) => candidate.projectPath));
        const result = await router.route({text, candidates, skills});
        log.info(`[quick-ask] routed: ${result.kind}`);
        return this.follow(quickAskOutcome(result, text, this.quickFolder()), text);
    }

    /**
     * ⌘Enter: a quick session on the text as typed. No routing call, so there
     * is nothing to wait on; without a Quick Session Folder there is nowhere to
     * start it, and the text goes to the picker instead.
     */
    public quick(text: string): QuickAskReply {
        this.choosing = null;
        this.failed = null;
        const folder = this.quickFolder();
        if (folder) return this.launch(folder, text);
        this.handOff(text, NO_QUICK_FOLDER_LINE);
        return {kind: 'handedOff'};
    }

    /** The local projects the pop-up searches, most recently worked in first; no remotes, no worktrees. */
    public searchable(): ProjectHit[] {
        const all = this.deps.projects.list(true);
        return routeCandidates(all)
            .map(({projectPath}) => ({projectPath, folder: folderName(projectPath)}))
            .sort(byRecency(sessionRecency(all), (hit) => hit.projectPath));
    }

    /** Enter on a project the search found: a new session there, with the main window brought forward. */
    public open(projectPath: string): QuickAskReply {
        if (!this.searchable().some((hit) => hit.projectPath === projectPath)) return {kind: 'unlocked'};
        this.choosing = null;
        this.failed = null;
        this.deps.mainWindow.bringForward();
        this.deps.renderer.launchRequested(projectPath, '');
        return {kind: 'started', folder: folderName(projectPath)};
    }

    /** A choice from the list, started on the rewritten prompt. */
    public start(projectPath: string): QuickAskReply {
        const choosing = this.choosing;
        if (!choosing || !choosing.candidates.includes(projectPath)) return {kind: 'unlocked'};
        this.choosing = null;
        return this.launch(projectPath, choosing.prompt);
    }

    /** Tab from the list: the New Session picker in the main window, with the rewritten prompt. */
    public openPicker(): void {
        const choosing = this.choosing;
        if (!choosing) return;
        this.choosing = null;
        this.handOff(choosing.prompt);
    }

    /** ⌘Z after a capture: take back what it stored, while its ids are kept. */
    public async undo(): Promise<{ok: boolean}> {
        const kept = this.kept;
        if (!kept) return {ok: false};
        this.forget();
        const {target, ids} = kept.receipt;
        const {server} = kept;
        const run = await this.oneToolCall(server, (path) => undoArgs(target, ids, path, server));
        const ok = run !== null && readUndoRun(run);
        if (ok) this.deps.log.info(`[quick-ask] undid a capture in ${server}`);
        // The ids, so whatever is left can be found and removed by hand.
        else this.deps.log.warn(`[quick-ask] could not undo a capture in ${server}: ${ids.join(', ')}`);
        return {ok};
    }

    /** Esc while waiting: the request in flight answers `cancelled`. */
    public cancel(): void {
        this.deps.router.cancel();
    }

    private follow(outcome: QuickAskOutcome, text: string): QuickAskReply | Promise<QuickAskReply> {
        switch (outcome.kind) {
            case 'start':
                return this.launch(outcome.projectPath, outcome.prompt);
            case 'choose':
                this.choosing = {prompt: outcome.prompt, candidates: outcome.candidates};
                return {
                    kind: 'choose',
                    candidates: outcome.candidates.map((projectPath) => ({
                        projectPath,
                        folder: folderName(projectPath),
                    })),
                };
            case 'picker':
                this.handOff(outcome.prompt, outcome.reason);
                return {kind: 'handedOff'};
            case 'capture':
                return this.capture(outcome.target, outcome.text, text, this.deps.ids.newId());
            case 'answer':
                return {kind: 'answered', text: outcome.text};
            case 'unlock':
                return {kind: 'unlocked'};
        }
    }

    /**
     * Write a task or a save. A target that isn't offered (#252), or whose
     * server isn't set up in Claude Code (C6), takes the no-match path, with the
     * text as typed.
     */
    private async capture(
        target: CaptureTarget,
        text: string,
        typed: string,
        captureId: string,
    ): Promise<QuickAskReply> {
        const {mcpServers, popUp, settings, log} = this.deps;
        this.failed = null;
        if (!offeredTargets(settings.global()).includes(target)) {
            log.info('[quick-ask] that capture is off; no match instead');
            return this.follow(
                quickAskOutcome({kind: 'noMatch', reason: NO_MATCH_LINE}, typed, this.quickFolder()),
                typed,
            );
        }
        const server = captureServer(target, settings.global(), mcpServers);
        if (!server) {
            log.info(`[quick-ask] ${CAPTURE_SERVERS[target]} isn't set up; no match instead`);
            return this.follow(
                quickAskOutcome({kind: 'noMatch', reason: NO_MATCH_LINE}, typed, this.quickFolder()),
                typed,
            );
        }
        popUp.saving(target);
        const run = await this.oneToolCall(server, (path) => captureArgs(target, text, captureId, path, server));
        const read = run ? readCaptureRun(run, target) : {kind: 'failed' as const, reason: noAnswerLine(target)};
        if ('kind' in read) {
            log.warn(`[quick-ask] capture into ${server} failed`);
            this.failed = {typed, target, text, captureId};
            return {kind: 'captureFailed', reason: read.reason};
        }
        log.info(`[quick-ask] captured into ${server}: ${read.ids.join(', ')}`);
        this.keep(read, server);
        return {kind: 'saved', target, summary: read.summary};
    }

    /**
     * One call allowed a single tool of `server`, from a config written
     * for it and removed however the call ends. Null when it couldn't run: the
     * server went missing, the config couldn't be written, `claude` couldn't
     * start, or it took too long and was killed.
     */
    private async oneToolCall(server: string, args: (mcpConfigPath: string) => string[]): Promise<ClaudeRun | null> {
        const {mcpServers, cli, timers, log} = this.deps;
        const controller = new AbortController();
        const timer = timers.setTimeout(() => {
            log.warn('[quick-ask] capture call timed out');
            controller.abort();
        }, CAPTURE_TIMEOUT_MS);
        let config: ReturnType<McpServers['write']> = null;
        try {
            config = mcpServers.write(server);
            if (!config) return null;
            const run = await cli.call(args(config.path), controller.signal);
            return controller.signal.aborted ? null : run;
        } catch (err) {
            log.error('[quick-ask] could not run the capture call:', (err as Error).message);
            return null;
        } finally {
            timers.clearTimeout(timer);
            config?.remove();
        }
    }

    /** Hold the ids for ⌘Z, for ten minutes; a newer capture replaces them. */
    private keep(receipt: CaptureReceipt, server: string): void {
        this.forget();
        const timer = this.deps.timers.setTimeout(() => {
            this.kept = null;
        }, UNDO_KEPT_MS);
        this.kept = {receipt, server, timer};
    }

    private forget(): void {
        if (this.kept) this.deps.timers.clearTimeout(this.kept.timer);
        this.kept = null;
    }

    /** The session starts in the main window, which stays where it is. */
    private launch(projectPath: string, prompt: string): QuickAskReply {
        this.deps.mainWindow.ensureOpen();
        this.deps.renderer.launchRequested(projectPath, prompt);
        return {kind: 'started', folder: folderName(projectPath)};
    }

    private handOff(prompt: string, reason?: string): void {
        this.deps.mainWindow.bringForward();
        this.deps.renderer.pickerRequested(prompt, reason);
    }

    /** The Quick Session Folder, or '' when none is set. */
    private quickFolder(): string {
        const folder = this.deps.settings.global().quickSessionPath;
        return typeof folder === 'string' ? folder.trim() : '';
    }
}
