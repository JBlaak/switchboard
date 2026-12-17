/**
 * Opening a session.
 *
 * One entry point, five outcomes: reattach to a session already running, open
 * one on a VM host's agent, dial a legacy remote host (ssh+tmux), start a plain
 * shell, or start a Claude session. They share the shell resolution and the
 * bookkeeping that makes fork detection possible, and differ in what they
 * actually spawn — which is why they are branches of one method rather than
 * five use cases with three-quarters of their bodies in common.
 */
import {buildClaudeCommand, PLAIN_TERMINAL_CLAUDE_SHIM} from '../../domain/launch/claude-command';
import {claudeSessionEnv, plainTerminalEnv} from '../../domain/launch/terminal-env';
import {shellArgs} from '../../domain/shell/quoting';
import {
    isRemoteProjectPath,
    normalizeRemoteDir,
    parseRemoteProjectPath,
    remoteTargetLabel,
} from '../../domain/project/remote-target';
import {encodeProjectPath} from '../../domain/project/project-path';
import {ActiveSession} from '../model/active-session';
import type {RemoteConnectionState} from '../model/active-session';
import type {RemoteConfig} from '../../domain/project/remote-target';
import {withSessionPrompt} from '../../domain/launch/session-options';
import type {SessionOptions} from '../../domain/launch/session-options';
import type {ShellProfile} from '../../domain/shell/shell-profile';
import type {SessionRegistry} from '../model/session-registry';
import type {Clock, Timers} from '../ports/clock';
import type {GitWorkspace} from '../ports/git-workspace';
import type {Logger} from '../ports/logger';
import type {PtyHandle, TerminalGateway} from '../ports/terminal-gateway';
import type {ShellProfileProvider} from '../ports/shell-profiles';
import type {TranscriptStore} from '../ports/transcript-store';
import type {RendererGateway} from '../ports/renderer-gateway';
import type {SessionRepository} from '../ports/session-repository';
import type {RemoteConnectionSupervisor} from './remote-connection-supervisor';
import type {SessionLifecycle} from './session-lifecycle';
import type {QuestionService} from './question-service';
import type {ArchiveToolService} from './archive-tool-service';
import type {SettingsService} from './settings-service';
import type {AgentClient} from './agent-client/agent-client';
import {isAgentPty} from './agent-client/agent-pty';

/** The spawn geometry before the renderer reports its real terminal size. */
const SPAWN_COLS = 120;
const SPAWN_ROWS = 30;

/**
 * How long to wait before writing the `claude` shim into a plain terminal.
 *
 * zsh ignores ENV/BASH_ENV, so the function has to be typed into the shell
 * once it is accepting input.
 */
const SHIM_WRITE_DELAY_MS = 300;

export interface OpenSessionRequest {
    sessionId: string;
    projectPath: string;
    isNew: boolean;
    options?: SessionOptions;
}

export interface OpenSessionResult {
    ok: boolean;
    error?: string;
    reattached?: boolean;
}

export interface SessionLauncherDeps {
    registry: SessionRegistry;
    terminals: TerminalGateway;
    shells: ShellProfileProvider;
    transcripts: TranscriptStore;
    settings: SettingsService;
    lifecycle: SessionLifecycle;
    remote: RemoteConnectionSupervisor;
    renderer: RendererGateway;
    /** Supplies each Claude session's question hook, when the hook server is up. */
    questions: Pick<QuestionService, 'settingsFor'>;
    /** Supplies each Claude session's archive tool, when the hook server is up. */
    archiveTool?: Pick<ArchiveToolService, 'launchFor'>;
    /** Tells whether a project is in a git repository, which `--worktree` needs. */
    git: Pick<GitWorkspace, 'worktreeRoot'>;
    clock: Clock;
    timers: Timers;
    log: Logger;
    fileExists(path: string): boolean;
    /**
     * The Mac's client for VM hosts (#276). A remote whose setting has `agent`
     * opens its sessions there; without this, or without `agent`, a remote is
     * the legacy ssh+tmux kind.
     */
    agents?: LauncherAgents;
    /** Keeps the record of live local Claude sessions that a restart brings back. */
    liveSessions?: {started(sessionId: string, projectPath: string): void};
    /** Where a session's archive flag is kept: an archived session that opens comes out of the archive. */
    archive?: Pick<SessionRepository, 'getMeta' | 'setArchived'>;
    /** The user's session prompt (Settings → Sessions), appended to every Claude session's system prompt; '' for none. */
    sessionPrompt?: () => string;
}

/**
 * What the launcher asks of the agent client: start and show a session, and,
 * optionally, a host's link for its VM home (stage 5), which places a new VM
 * worktree under a `~` project.
 */
export type LauncherAgents = Pick<AgentClient, 'startSession' | 'sessionShown'> & {
    connection?(host: RemoteConfig): {readonly home: string | null};
};

export class SessionLauncher {
    constructor(private readonly deps: SessionLauncherDeps) {}

    public async open(request: OpenSessionRequest): Promise<OpenSessionResult> {
        const existing = this.deps.registry.get(request.sessionId);
        const result = existing ? this.reattach(request.sessionId, existing) : await this.spawn(request);
        if (result.ok) this.unarchive(request.sessionId);
        return result;
    }

    /**
     * An archived session that is opened again leaves the archive.
     *
     * Every way in comes through `open` — a row, search, the tray, Resume with
     * config, a phone, a restart's restore, a VM hand-off or bring-back — so
     * this is the one place it is done. The window and the phones refetch their
     * lists, which is what moves the row out of the archive there too.
     */
    private unarchive(sessionId: string): void {
        const {archive, renderer} = this.deps;
        if (!archive?.getMeta(sessionId)?.archived) return;
        archive.setArchived(sessionId, false);
        this.deps.log.info(`[launch] ${sessionId} opened from the archive; unarchived`);
        renderer.projectsChanged();
    }

    /**
     * Hand a running session back to a renderer that wants it on screen.
     *
     * Everything the renderer lost — the alternate screen, the scrollback, where
     * a remote connection stands — is replayed rather than re-derived.
     */
    private reattach(sessionId: string, session: ActiveSession): OpenSessionResult {
        session.rendererAttached = true;
        session.firstResize = !session.isPlainTerminal;

        // A remote session waiting out its reconnect backoff is still "here": its
        // buffer replays like any other reattach. Clicking it is an explicit ask
        // for the connection back, so it skips the rest of the wait — done after
        // the replay so the new status line lands on top of the old screen.
        const redial = session.wantsRedial;
        if (session.remote && !redial) this.deps.remote.resendStatus(sessionId, session);

        this.deps.lifecycle.replayTo(sessionId, session);

        if (redial) this.deps.remote.redialNow(sessionId);
        // A VM session's card follows its host's link, which the agent client keeps.
        if (isAgentPty(session.pty)) this.deps.agents?.sessionShown(sessionId, session.pty);

        return {ok: true, reattached: true};
    }

    private async spawn(request: OpenSessionRequest): Promise<OpenSessionResult> {
        const {projectPath, sessionId, isNew} = request;
        // Every Claude launch, local or on a VM, carries the session prompt; a
        // plain terminal or a remote shell runs no `claude` to give it to.
        const runsClaude = request.options?.type !== 'terminal' && request.options?.remoteKind !== 'shell';
        const options = runsClaude
            ? withSessionPrompt(request.options, this.deps.sessionPrompt?.() ?? '')
            : request.options;
        const {registry, lifecycle, remote, log} = this.deps;

        const isRemote = isRemoteProjectPath(projectPath);
        if (!isRemote && !this.deps.fileExists(projectPath)) {
            return {ok: false, error: `project directory no longer exists: ${projectPath}`};
        }
        if (isRemote && this.deps.agents && this.agentProject(projectPath, this.deps.agents)) {
            return this.spawnOnAgent({...request, options}, this.deps.agents);
        }

        const isPlainTerminal = !isRemote && options?.type === 'terminal';
        const shell = this.resolveShell(projectPath);
        log.info(`[shell] profile=${shell.id} shell=${shell.path}`);

        const bookkeeping =
            !isPlainTerminal && !isRemote
                ? this.snapshotTranscripts(projectPath, sessionId, isNew)
                : {projectFolder: null, knownTranscriptIds: null, sessionSlug: null};

        let pty: PtyHandle;
        let remoteState: RemoteConnectionState | null = null;

        try {
            if (isRemote) {
                const started = this.startRemote(sessionId, projectPath, shell, options);
                if ('error' in started) return {ok: false, error: started.error};
                remoteState = started.state;
                pty = started.pty;
            } else if (isPlainTerminal) {
                pty = this.startPlainTerminal(projectPath, shell);
            } else {
                const started = await this.startClaude(sessionId, projectPath, isNew, shell, options);
                if ('error' in started) return {ok: false, error: started.error};
                pty = started.pty;
            }
        } catch (err) {
            return {ok: false, error: `Error spawning PTY: ${(err as Error).message}`};
        }

        const session = new ActiveSession({
            pty,
            projectPath,
            projectFolder: bookkeeping.projectFolder,
            knownTranscriptIds: bookkeeping.knownTranscriptIds,
            sessionSlug: bookkeeping.sessionSlug,
            isPlainTerminal,
            remote: remoteState,
            openedAt: this.deps.clock.now(),
        });

        registry.add(sessionId, session);
        lifecycle.wire(sessionId, session);
        if (!isRemote && !isPlainTerminal) this.deps.liveSessions?.started(sessionId, projectPath);

        // Tell the renderer a connection is in flight. Until ssh prints something
        // there is nothing on screen at all, and a slow or unreachable host is
        // otherwise indistinguishable from the app doing nothing.
        if (remoteState) {
            remote.sendStatus(sessionId, {phase: 'connecting', target: remoteState.target});
        }

        return {ok: true, reattached: false};
    }

    /**
     * Open a session on a VM host's agent (#276).
     *
     * The agent spawns it and builds its command; here it becomes an ordinary
     * ActiveSession whose PTY is the agent client's stand-in, wired through the
     * lifecycle like any other, so status, notifications, questions and the
     * phone work unchanged. It is not `remote` in the tmux sense: the link and
     * its reconnects are the host's, kept by the agent client.
     *
     * The session is registered before the agent answers, so its card can show
     * the host's link coming up; a refusal takes it out again quietly and is
     * reported as the result. Transcript bookkeeping is skipped until the agent
     * serves transcripts (stage 3), and the remote session record is kept so
     * the row persists as a legacy remote's does.
     */
    private async spawnOnAgent(request: OpenSessionRequest, agents: LauncherAgents): Promise<OpenSessionResult> {
        const {projectPath, sessionId, isNew, options} = request;
        const {settings, renderer, registry, lifecycle, clock} = this.deps;

        const config = parseRemoteProjectPath(projectPath);
        if (!config) return {ok: false, error: `invalid remote project: ${projectPath}`};

        const kind = options?.remoteKind === 'shell' ? 'shell' : 'claude';
        const record = settings.touchRemoteSession(projectPath, sessionId, kind, new Date(clock.now()).toISOString());
        if (!record) return {ok: false, error: `remote project no longer exists: ${projectPath}`};
        renderer.projectsChanged();

        const {pty, opened} = agents.startSession({
            sessionId,
            host: config,
            kind,
            dir: normalizeRemoteDir(config.dir) ?? '',
            isNew,
            options,
            ...(typeof options?.agentCommand === 'string' ? {command: options.agentCommand} : {}),
            cols: SPAWN_COLS,
            rows: SPAWN_ROWS,
        });

        const session = new ActiveSession({
            pty,
            projectPath,
            projectFolder: null,
            knownTranscriptIds: null,
            sessionSlug: null,
            isPlainTerminal: false,
            remote: null,
            openedAt: clock.now(),
        });
        registry.add(sessionId, session);
        lifecycle.wire(sessionId, session);
        agents.sessionShown(sessionId, pty);

        const result = await opened;
        if (!result.ok) {
            if (registry.get(sessionId) === session) registry.delete(sessionId);
            return {ok: false, error: result.error};
        }
        return {ok: true, reattached: false};
    }

    /**
     * Whether `projectPath` opens on its host's agent (#276).
     *
     * A VM project the user added or a hand-off made has a record with
     * `agent`. Since stage 5 so does any other folder on a host with an agent:
     * an issue or task session starts in a worktree made on the VM, a folder
     * no record names, and `ensureRemoteProject` records it (as a copy of
     * whatever its parent project is a copy of) before the launch. A folder
     * on an agentless host gets no record, and goes the legacy way as before.
     *
     * The VM's home, while its link is up, lets a worktree's absolute path be
     * matched to a parent project stored as `~/…`.
     */
    private agentProject(projectPath: string, agents: LauncherAgents): boolean {
        const config = parseRemoteProjectPath(projectPath);
        const home = config && agents.connection ? agents.connection(config).home : null;
        return !!this.deps.settings.ensureRemoteProject(projectPath, home)?.agent;
    }

    /** Which shell to launch in. */
    private resolveShell(projectPath: string): ShellProfile {
        const {shells, settings} = this.deps;
        return shells.resolve(settings.shellProfileId(projectPath));
    }

    /**
     * Note which transcripts existed before the spawn, and this session's slug.
     *
     * Both are what makes a later fork or plan-accept recognisable: a transcript
     * appearing that was not in the snapshot is the signal, and the slug is what
     * ties a plan handover to the session it came from.
     */
    private snapshotTranscripts(
        projectPath: string,
        sessionId: string,
        isNew: boolean,
    ): {
        projectFolder: string;
        knownTranscriptIds: Set<string>;
        sessionSlug: string | null;
    } {
        const {transcripts} = this.deps;
        // The folder name is derived, not created: a project with no history yet
        // has no directory, and Claude CLI is the one that makes it.
        const projectFolder = encodeProjectPath(projectPath);
        return {
            projectFolder,
            knownTranscriptIds: new Set(transcripts.listSessionIds(projectFolder)),
            sessionSlug: isNew ? null : transcripts.readSlug(projectFolder, sessionId),
        };
    }

    /**
     * Connect to a remote project.
     *
     * The "session" is a tmux session on the remote host and the PTY runs ssh
     * attached to it. No local transcripts, no shell profile — and
     * no auto-connect: this only runs when the user clicks, because auth may need
     * interaction (host key prompts, 1Password approval, passwords) that renders
     * in the terminal.
     */
    private startRemote(
        sessionId: string,
        projectPath: string,
        shell: ShellProfile,
        options?: SessionOptions,
    ): {state: RemoteConnectionState; pty: PtyHandle} | {error: string} {
        const {settings, renderer, remote, clock} = this.deps;

        const config = parseRemoteProjectPath(projectPath);
        if (!config) return {error: `invalid remote project: ${projectPath}`};

        const kind = options?.remoteKind === 'shell' ? 'shell' : 'claude';
        const record = settings.touchRemoteSession(projectPath, sessionId, kind, new Date(clock.now()).toISOString());
        if (!record) return {error: `remote project no longer exists: ${projectPath}`};
        renderer.projectsChanged();

        // Everything a reconnect needs, so re-dialling never has to go back to
        // settings or re-resolve the shell profile.
        const state: RemoteConnectionState = {
            remote: config,
            kind: record.kind,
            shell: shell.path,
            appendSystemPrompt: options?.appendSystemPrompt,
            target: remoteTargetLabel(config),
            attempt: 0,
            timer: null,
            sawData: false,
            tail: '',
            userDisconnected: false,
            fatal: false,
            everConnected: false,
            spawnedAt: clock.now(),
        };

        return {state, pty: remote.spawn(sessionId, state)};
    }

    /** Start an interactive login shell, with no `claude` in it. */
    private startPlainTerminal(projectPath: string, shell: ShellProfile): PtyHandle {
        const {terminals, timers} = this.deps;
        const pty = terminals.spawn({
            file: shell.path,
            args: shellArgs(shell.path),
            cwd: projectPath,
            cols: SPAWN_COLS,
            rows: SPAWN_ROWS,
            env: plainTerminalEnv(terminals.baseEnv),
        });

        // zsh reads neither ENV nor BASH_ENV, so the shim is typed in once the
        // shell is up. Guarded because a shell that died on startup is not worth
        // writing to.
        timers.setTimeout(() => {
            if (pty.disposed) return;
            try {
                pty.write(PLAIN_TERMINAL_CLAUDE_SHIM + ' clear\n');
            } catch {
                // The shell exited between the check and the write.
            }
        }, SHIM_WRITE_DELAY_MS);

        return pty;
    }

    /** Start a Claude session. */
    private async startClaude(
        sessionId: string,
        projectPath: string,
        isNew: boolean,
        shell: ShellProfile,
        options?: SessionOptions,
    ): Promise<{pty: PtyHandle} | {error: string}> {
        const {terminals, git, log} = this.deps;

        // `--worktree` fails outright outside a git repository, so a folder with
        // none (a quick session's scratch folder, say) starts without it rather
        // than not at all.
        if (isNew && options?.worktree && !(await git.worktreeRoot(projectPath))) {
            log.info(`[launch] ${projectPath} is not a git repository; starting without --worktree`);
            const {worktree: _worktree, worktreeName: _worktreeName, ...rest} = options;
            options = rest;
        }

        let command: string;
        try {
            // The question hook is posted to under the id the session is registered
            // with now; the service finds it by that id even after a re-key.
            command = buildClaudeCommand({
                target: {sessionId, isNew},
                options,
                settings: this.deps.questions.settingsFor(sessionId) ?? undefined,
                tools: this.deps.archiveTool?.launchFor(sessionId) ?? undefined,
            });
        } catch (err) {
            return {error: (err as Error).message};
        }

        const pty = terminals.spawn({
            file: shell.path,
            args: shellArgs(shell.path, command),
            cwd: projectPath,
            cols: SPAWN_COLS,
            rows: SPAWN_ROWS,
            env: claudeSessionEnv(terminals.baseEnv),
        });

        return {pty};
    }
}
