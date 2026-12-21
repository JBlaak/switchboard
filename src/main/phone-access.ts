/**
 * Phone access (#194), put together: the listener, the access service that
 * owns it, the sessions service the enrolled phones talk to, and the voice,
 * chat and plans services it hands their hold-to-talk, chat view and Plans
 * tab to.
 *
 * Kept apart from `composition-root.ts` and free of Electron so the whole of
 * it can be driven in node against a real listener (test/phone-access-wiring
 * .test.ts); the composition root hands in the Electron-backed identity, the
 * SQLite registry and `dns-sd`.
 *
 * The phones hear what the renderer hears. `PhoneEventTee` sits in front of
 * the renderer gateway, so every service that already tells the renderer
 * about output, exits, re-keys, busy, attention, questions, grilling rounds and a changed
 * project list tells the phones too, without knowing they exist.
 */
import {encodeTerminalFrame, parseClientMessage} from '../domain/phone/codec';
import {PhoneAccessService} from '../application/services/phone-access-service';
import {PhoneSessionsService} from '../application/services/phone-sessions-service';
import {BatteryService} from '../application/services/battery-service';
import {PhoneChatService} from '../application/services/phone-chat-service';
import {PhonePlansService, type PhonePlansServiceDeps} from '../application/services/phone-plans-service';
import {VoiceService} from '../application/services/voice-service';
import {TlsDeviceLink} from '../infrastructure/phone/tls-device-link';
import type {PhoneAccessState, TerminalOwner} from '../domain/phone/state';
import type {PendingQuestions, QuestionsSettled} from '../domain/questions/question';
import type {GrillChanged} from '../domain/grill/model';
import type {RemoteStatusPayload} from '../domain/remote/remote-status';
import type {SessionWorkSnapshot} from '../domain/session-work/model';
import type {PullRequestStatusChange} from '../domain/session-work/status';
import type {MergeQueueChange} from '../domain/project/queue-elsewhere';
import type {WorkingAgent} from '../domain/terminal/program-status-children';
import type {BackgroundTask} from '../domain/session/background-tasks';
import type {UpdateNotice} from '../domain/update/release';
import type {InstallProgress} from '../domain/update/progress';
import type {TasksUpdate} from '../domain/tasks/surface';
import type {InboxSummary} from '../domain/inbox/model';
import type {MergeManagerState} from '../domain/merge-manager/model';
import type {ScheduleManagerFacts} from '../domain/schedule/manager';
import type {WorkforceView} from '../domain/workforce/view';
import type {ShownPage} from '../domain/session/page-tool';
import type {BatteryGauge} from '../application/ports/battery';
import type {Clock, Timers} from '../application/ports/clock';
import type {ClaudeCaller} from '../application/ports/claude-cli';
import type {IdGenerator} from '../application/ports/ids';
import type {Logger} from '../application/ports/logger';
import type {DeviceRegistry, ServerIdentityStore, ServiceAdvertiser} from '../application/ports/phone-access';
import type {RendererGateway} from '../application/ports/renderer-gateway';
import type {SettingsStore} from '../application/ports/settings-store';
import type {TranscriptStore} from '../application/ports/transcript-store';
import type {Transcriber, VoiceModelStore} from '../application/ports/voice';
import type {PhoneSessionsServiceDeps} from '../application/services/phone-sessions-service';

/** What the sessions service is told of, from where the renderer is. */
export type PhoneSessionEvents = Pick<
    PhoneSessionsService,
    | 'terminalData'
    | 'processExited'
    | 'sessionForked'
    | 'cliBusyState'
    | 'sessionNeedsAttention'
    | 'sessionBackgroundTasks'
    | 'questionsAsked'
    | 'questionsSettled'
    | 'grillChanged'
    | 'sessionsChanged'
    | 'sessionArchived'
    | 'errandsChanged'
>;

/**
 * The renderer gateway, with the phones listening in: every push goes to the
 * window as before, and the ones the phones care about to the sessions
 * service as well. `phones` is read per call, because the sessions service is
 * built after the services that push through this.
 */
export class PhoneEventTee implements RendererGateway {
    constructor(
        private readonly inner: RendererGateway,
        private readonly phones: () => PhoneSessionEvents | null,
    ) {}

    public get attached(): boolean {
        return this.inner.attached;
    }

    public terminalData(sessionId: string, data: string): void {
        this.inner.terminalData(sessionId, data);
        this.phones()?.terminalData(sessionId, data);
    }

    public processExited(sessionId: string, exitCode: number): void {
        this.inner.processExited(sessionId, exitCode);
        this.phones()?.processExited(sessionId, exitCode);
    }

    public sessionForked(oldId: string, newId: string): void {
        this.inner.sessionForked(oldId, newId);
        this.phones()?.sessionForked(oldId, newId);
    }

    public cliBusyState(sessionId: string, busy: boolean): void {
        this.inner.cliBusyState(sessionId, busy);
        this.phones()?.cliBusyState(sessionId, busy);
    }

    public terminalNotification(sessionId: string, message: string): void {
        this.inner.terminalNotification(sessionId, message);
    }

    public sessionNeedsAttention(sessionId: string): void {
        this.inner.sessionNeedsAttention(sessionId);
        this.phones()?.sessionNeedsAttention(sessionId);
    }

    public sessionAgents(sessionId: string, agents: WorkingAgent[]): void {
        this.inner.sessionAgents(sessionId, agents);
    }

    public sessionBackgroundTasks(sessionId: string, tasks: BackgroundTask[]): void {
        this.inner.sessionBackgroundTasks(sessionId, tasks);
        this.phones()?.sessionBackgroundTasks(sessionId, tasks);
    }

    public remoteStatus(sessionId: string, status: RemoteStatusPayload): void {
        this.inner.remoteStatus(sessionId, status);
    }

    public questionsAsked(pending: PendingQuestions): void {
        this.inner.questionsAsked(pending);
        this.phones()?.questionsAsked(pending);
    }

    public questionsSettled(settled: QuestionsSettled): void {
        this.inner.questionsSettled(settled);
        this.phones()?.questionsSettled(settled);
    }

    public grillChanged(changed: GrillChanged): void {
        this.inner.grillChanged(changed);
        this.phones()?.grillChanged(changed);
    }

    /** The window only: a phone has no room for a page. */
    public pageShown(page: ShownPage): void {
        this.inner.pageShown(page);
    }

    /** A session started, ended, was renamed or got its title: the phones' list follows. */
    public projectsChanged(): void {
        this.inner.projectsChanged();
        this.phones()?.sessionsChanged();
    }

    public statusUpdate(text: string, type: string): void {
        this.inner.statusUpdate(text, type);
    }

    public fullscreenChanged(isFullscreen: boolean): void {
        this.inner.fullscreenChanged(isFullscreen);
    }

    public updateAvailable(update: UpdateNotice): void {
        this.inner.updateAvailable(update);
    }

    public updateProgress(progress: InstallProgress): void {
        this.inner.updateProgress(progress);
    }

    public sessionWorkSnapshot(snapshot: SessionWorkSnapshot): void {
        this.inner.sessionWorkSnapshot(snapshot);
    }

    public prStatusChanged(change: PullRequestStatusChange): void {
        this.inner.prStatusChanged(change);
    }

    public mergeQueueChanged(change: MergeQueueChange): void {
        this.inner.mergeQueueChanged(change);
    }

    public launchRequested(projectPath: string, initialPrompt: string): void {
        this.inner.launchRequested(projectPath, initialPrompt);
    }

    public pickerRequested(initialPrompt: string, reason?: string): void {
        this.inner.pickerRequested(initialPrompt, reason);
    }

    /** The phones have no Settings → VMs; only the window hears it. */
    public vmHostsChanged(): void {
        this.inner.vmHostsChanged();
    }

    public phoneAccessChanged(state: PhoneAccessState): void {
        this.inner.phoneAccessChanged(state);
    }

    public terminalOwnerChanged(sessionId: string, owner: TerminalOwner): void {
        this.inner.terminalOwnerChanged(sessionId, owner);
    }

    public sessionStarted(sessionId: string, projectPath: string): void {
        this.inner.sessionStarted(sessionId, projectPath);
        this.phones()?.sessionsChanged();
    }

    public sessionArchived(sessionId: string): void {
        this.inner.sessionArchived(sessionId);
        this.phones()?.sessionArchived(sessionId);
    }

    /** The window only: the rocket takes off from the Mac's sidebar row. */
    public sessionLanded(sessionId: string): void {
        this.inner.sessionLanded(sessionId);
    }

    // Tasks are not on the phones (#244): the window's alone.
    public tasksChanged(update: TasksUpdate): void {
        this.inner.tasksChanged(update);
    }

    public sessionTaskChanged(sessionId: string, taskId: string | null): void {
        this.inner.sessionTaskChanged(sessionId, taskId);
    }

    // The managers' inbox is the Mac's alone for now (#409).
    public inboxChanged(summary: InboxSummary): void {
        this.inner.inboxChanged(summary);
    }

    // The Merge manager page is the Mac's alone (#432); the phones only mark its errands.
    public mergeManagerChanged(state: MergeManagerState): void {
        this.inner.mergeManagerChanged(state);
        this.phones()?.errandsChanged();
    }

    // The Schedule manager is the Mac's alone.
    public pullRequestsMerged(repositories: readonly string[]): void {
        this.inner.pullRequestsMerged(repositories);
    }

    public scheduleManagerChanged(facts: ScheduleManagerFacts): void {
        this.inner.scheduleManagerChanged(facts);
    }

    // The office is the Mac's alone (#567); the phone's board comes later.
    public workforceChanged(view: WorkforceView): void {
        this.inner.workforceChanged(view);
    }

    // The freshness lines are the Mac's alone.
    public githubBudgetHeld(until: number | null): void {
        this.inner.githubBudgetHeld(until);
    }
}

export interface PhoneAccessDeps extends Omit<
    PhoneSessionsServiceDeps,
    'settings' | 'renderer' | 'voice' | 'battery' | 'chat' | 'plans'
> {
    identity: ServerIdentityStore;
    devices: DeviceRegistry;
    advertiser: ServiceAdvertiser;
    /** Where the listener binds; the Mac's LAN addresses unless given (loopback for e2e and tests). */
    addresses?: () => string[];
    /** The setting that keeps Phone access on, and each project's new-session defaults. */
    settings: Pick<SettingsStore, 'get' | 'set'> & PhoneSessionsServiceDeps['settings'];
    /** The tee in front of the window's gateway. */
    renderer: RendererGateway;
    /** Hold-to-talk: Whisper, its model, and `claude` for the cleanup. */
    voice: {transcriber: Transcriber; model: VoiceModelStore; cli: ClaudeCaller};
    /** The Mac's battery level, shown on the phone. */
    battery: BatteryGauge;
    /** The Mac's own transcripts, which the chat view reads. */
    transcripts: Pick<TranscriptStore, 'readFrom'>;
    /** The Plans tab: GitHub plans through the Mac's cache, the issue worktrees, and the plans pinned on the Mac. */
    plans: PhonePlansServiceDeps['plans'];
    issueSessions: PhonePlansServiceDeps['issueSessions'];
    pinnedPlans: PhonePlansServiceDeps['pinnedPlans'];
    ids: IdGenerator;
    clock: Clock;
    timers: Timers;
    log: Logger;
    randomBytes(length: number): Uint8Array;
    macName: string;
    appVersion: string;
}

export interface PhoneAccess {
    access: PhoneAccessService;
    sessions: PhoneSessionsService;
    link: TlsDeviceLink;
}

export function buildPhoneAccess(deps: PhoneAccessDeps): PhoneAccess {
    const {renderer, launcher, log} = deps;
    const link = new TlsDeviceLink({
        parse: parseClientMessage,
        encodeTerminalFrame,
        log,
        ...(deps.addresses ? {addresses: deps.addresses} : {}),
    });
    const voice = new VoiceService({
        ...deps.voice,
        registry: deps.registry,
        projects: deps.projects,
        timers: deps.timers,
        log,
    });
    const battery = new BatteryService({gauge: deps.battery, timers: deps.timers});
    const chat = new PhoneChatService({
        registry: deps.registry,
        transcripts: deps.transcripts,
        timers: deps.timers,
        log,
    });
    const plans = new PhonePlansService({
        plans: deps.plans,
        issueSessions: deps.issueSessions,
        pinnedPlans: deps.pinnedPlans,
        projects: deps.projects,
        registry: deps.registry,
        running: deps.running,
        settings: deps.settings,
        log,
    });
    const sessions = new PhoneSessionsService({
        ...deps,
        renderer,
        voice,
        battery,
        chat,
        plans,
        // A session a phone starts gets its row on the Mac at once (#194 story
        // 69), not only once its transcript has been written and indexed.
        launcher: {
            async open(request) {
                const opened = await launcher.open(request);
                if (opened.ok && !opened.reattached) renderer.sessionStarted(request.sessionId, request.projectPath);
                return opened;
            },
        },
    });
    const access = new PhoneAccessService({...deps, link, sessions, renderer});
    return {access, sessions, link};
}
