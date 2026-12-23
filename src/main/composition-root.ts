/**
 * Where the real implementations are chosen.
 *
 * The single place in the app that knows both an interface and the thing behind
 * it. Everything above reads a port; everything below is an adapter; this
 * function is the seam, and swapping SQLite for something else, or node-pty for
 * a fake, is an edit here and nowhere else.
 *
 * Read it top to bottom: primitives, then stores, then the session machinery,
 * then the feature services. The one place the order is not a straight line is
 * the session lifecycle and the SSH supervisor, which need each other — see
 * `attach` below.
 */
import log from 'electron-log';
import {app, safeStorage} from 'electron';
import {randomBytes} from 'node:crypto';
import {createHash} from 'node:crypto';
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {systemClock} from '../application/ports/clock';
import {uuidGenerator} from '../application/ports/ids';
import {AgentAwareTerminals} from '../application/services/agent-client/agent-aware-terminals';
import {AgentClient, agentHostKey} from '../application/services/agent-client/agent-client';
import {isAgentPty} from '../application/services/agent-client/agent-pty';
import {ConfigCopyService, manifestStoreOn} from '../application/services/config-copy-service';
import {SshAgentDialer} from '../infrastructure/agent/ssh-agent-dialer';
import {AgentHostsService} from '../application/services/agent-hosts-service';
import {ProjectHandoffService} from '../application/services/project-handoff-service';
import {SessionHandoffService} from '../application/services/session-handoff-service';
import {SessionBringBackService} from '../application/services/session-bring-back-service';
import {VmTranscripts} from '../application/services/vm-transcripts';
import {VmSchedulesService} from '../application/services/vm-schedules-service';
import {VmRegistryService} from '../application/services/vm-registry-service';
import {openNotes} from '../domain/workforce/view';
import type {VmRegistry} from '../application/services/vm-registry';
import {DroppedFilesService} from '../application/services/dropped-files-service';
import {isVmFolder, splitVmPath, vmHostPath} from '../domain/agent/vm-paths';
import type {VmSchedules} from '../application/services/vm-schedules';
import type {DroppedFiles} from '../application/services/dropped-files';
import {SqliteVmTranscriptStore} from '../infrastructure/sqlite/vm-transcript-store';
import {GitCliHandoff} from '../infrastructure/git/git-cli-handoff';
import {forgetRemoteProject} from './forget-remote-project';
import {AgentUpgrades} from '../application/services/agent-upgrades';
import {AgentInstallerService} from '../application/services/agent-installer-service';
import {setupTerminalCommand} from '../domain/agent/setup-script';
import {AgentBundleBuilder, agentBundleSources, bundledAgentVersion} from '../infrastructure/ssh/agent-bundle';
import {OpenSshProvisioner} from '../infrastructure/ssh/ssh-provisioner';
import {NodeClaudeConfigSource} from '../infrastructure/fs/claude-config-source';
import {QuestionService} from '../application/services/question-service';
import {TouchIdWatch} from '../application/services/touch-id-watch';
import {BashCallLog} from '../application/services/bash-call-log';
import {PsProcessTable} from '../infrastructure/system/ps-process-table';
import {JxaDialogFinder} from '../infrastructure/system/jxa-dialog-finder';
import {ProjectListService} from '../application/services/project-list-service';
import {ProjectFolderService} from '../application/services/project-folder-service';
import {RemoteConnectionSupervisor} from '../application/services/remote-connection-supervisor';
import {ScheduleService} from '../application/services/schedule-service';
import {ScheduleManagerService} from '../application/services/schedule-manager-service';
import {UsageCache} from '../application/services/usage-cache';
import type {ScheduleRunStore} from '../application/ports/schedule-runs';
import {SessionIndex} from '../application/services/session-index';
import {HostSessionPromptService} from '../application/services/host-session-prompt-service';
import {SessionLauncher} from '../application/services/session-launcher';
import {SessionRestoreService} from '../application/services/session-restore-service';
import {defaultSessionOptions, type SessionOptions} from '../domain/launch/session-options';
import {SessionLifecycle} from '../application/services/session-lifecycle';
import {SessionTransitionDetector} from '../application/services/session-transition-detector';
import {SessionStatsService} from '../application/services/session-stats-service';
import {SessionWorkService} from '../application/services/session-work-service';
import {SessionLinksService} from '../application/services/session-links-service';
import {IssueSessionService, type IssueSessionCandidate} from '../application/services/issue-session-service';
import {PlanService} from '../application/services/plan-service';
import {ProjectOverviewService} from '../application/services/project-overview-service';
import {ShipStatusService} from '../application/services/ship-status-service';
import {MergeQueueWatchService} from '../application/services/merge-queue-watch-service';
import {ReviewService} from '../application/services/review-service';
import {PullRequestPageService} from '../application/services/pull-request-page-service';
import {WorkPageRouter} from '../application/services/work-page-router';
import {PrWatchService, type WatchedSession} from '../application/services/pr-watch-service';
import {SettingsService} from '../application/services/settings-service';
import {WorktreeCleanupService} from '../application/services/worktree-cleanup-service';
import {VmWorktreeProjectSweep} from '../application/services/vm-worktree-project-sweep';
import {UpdateService} from '../application/services/update-service';
import {WeatherService} from '../application/services/weather-service';
import {InboxSettingsService} from '../application/services/inbox-settings-service';
import {InboxService} from '../application/services/inbox-service';
import {WorkforceService} from '../application/services/workforce/workforce-service';
import {WorkerJobRegistry} from '../application/services/workforce/worker-job-registry';
import {Huddles} from '../application/services/workforce/huddles';
import {RunnerJob} from '../application/services/workforce/runner-job';
import {BreakService} from '../application/services/workforce/break-service';
import {officeShown} from '../domain/workforce/hire';
import type {JobId} from '../domain/workforce/catalogue';
import {DEFAULT_WORKING_HOURS} from '../domain/workforce/working-hours';
import {WorkerMemory} from '../application/services/workforce/worker-memory';
import {WorkforceBudget} from '../application/services/workforce/workforce-budget';
import {WorkerRuns} from '../application/services/workforce/worker-runs';
import {WorkErrands} from '../application/services/workforce/work-errands';
import {SecretaryJob} from '../application/services/workforce/secretary-job';
import {CalendarWorkingHours} from '../application/services/workforce/calendar-working-hours';
import {WorkerLoop} from '../application/services/workforce/worker-loop';
import {CorrespondentJob} from '../application/services/workforce/correspondent-job';
import {ReviewerJob} from '../application/services/workforce/reviewer-job';
import {REVIEW_WORKTREE_SWEEP_MS, ReviewWorktreeSweep} from '../application/services/workforce/review-worktree-sweep';
import {heldLine} from '../domain/workforce/review-ready';
import type {ReviewerNow} from '../domain/workforce/view';
import {screenshotFolder} from '../domain/workforce/review-actions';
import {createReviewScreens} from './review-screens';
import type {ReviewScreens} from '../application/services/workforce/review-screens';
import {StoryRuns} from '../application/services/workforce/story-runs';
import {PullRequestAsks} from '../application/services/workforce/pull-request-asks';
import {isSamePullRequest} from '../domain/merge-manager/archive-on-merge';
import {landedKey} from '../domain/merge-manager/model';
import {ReviewPageService} from '../application/services/workforce/review-page-service';
import {PullRequestSession} from '../application/services/workforce/pull-request-session';
import {BranchWorktrees} from '../application/services/support/branch-worktrees';
import {FsReviewScreenshots} from '../infrastructure/fs/review-screenshots';
import {SqliteReviewStore} from '../infrastructure/sqlite/review-store';
import {HeadlessRun} from '../application/services/headless-run';
import type {WorkerLook} from '../application/ports/worker-look';
import {jobSpec} from '../domain/workforce/catalogue';
import {askedReply, askedWorker} from '../domain/workforce/desk';
import type {QuickAskReply} from '../domain/ask/quick-ask';
import {IssueManagerService} from '../application/services/issue-manager-service';
import {MergeManagerService} from '../application/services/merge-manager-service';
import {FixErrandService} from '../application/services/fix-errand-service';
import {BugFixService} from '../application/services/bug-fix-service';
import {BugTriageService} from '../application/services/bug-triage-service';
import {ASK_PATCH_CALL, AskRouteService, EMPTY_SCREEN_CALL} from '../application/services/ask-route-service';
import type {AskPatchResult} from '../domain/ask/model';
import {QUICK_ASK_ACCELERATOR, QuickAskHotkey} from '../application/services/quick-ask-hotkey';
import {QuickAskService, quickRouteCall} from '../application/services/quick-ask-service';
import {TaskLinkService} from '../application/services/task-link-service';
import {TaskSessionService} from '../application/services/task-session-service';
import {QueueErrandService} from '../application/services/queue-errand-service';
import {CiJobQueueService} from '../application/services/ci-job-queue-service';
import {TaskWritesService} from '../application/services/task-writes-service';
import {TasksService} from '../application/services/tasks-service';
import {SessionRegistry} from '../application/model/session-registry';

import {ShellClaudeCaller} from '../infrastructure/claude-cli/claude-caller';
import {ClaudeCommandRunner} from '../infrastructure/claude-cli/command-runner';
import {OAuthUsageService} from '../infrastructure/claude-cli/usage-service';
import {
    ElectronAppIconGateway,
    ElectronAppearanceGateway,
    ElectronDialogService,
    ElectronSystemGateway,
} from '../infrastructure/electron/desktop';
import {ElectronRendererGateway} from '../infrastructure/electron/renderer-gateway';
import {MacWorkspaceLauncher} from '../infrastructure/electron/workspace-launcher';
import {WorkspaceActionService} from '../application/services/workspace-action-service';
import {ElectronWindowDrag} from '../infrastructure/electron/window-drag';
import {ElectronDockAttention} from '../infrastructure/electron/dock-attention';
import {ArchiveOnMergeService} from '../application/services/archive-on-merge-service';
import {bouncesDock} from '../domain/merge-manager/transitions';
import {refreshAfterMerge} from '../application/services/merge-refresh';
import {mergePullRequests} from '../domain/session/pull-requests';
import {E2eGlobalHotkey, ElectronGlobalHotkey} from '../infrastructure/electron/global-hotkey';
import {QuickAskWindow} from '../infrastructure/electron/quick-ask-window';
import {HeadsUpWindow} from '../infrastructure/electron/heads-up-window';
import {hiddenForE2e} from '../infrastructure/electron/main-window';
import {FileTranscriptStore} from '../infrastructure/fs/transcript-store';
import {NodeFileSystem} from '../infrastructure/fs/node-file-system';
import {FsWorkerMemoryFiles} from '../infrastructure/fs/worker-memory-files';
import {FileTranscriptTail} from '../infrastructure/fs/transcript-tail-file';
import {GrillService} from '../application/services/grill-service';
import type {HookReceiver} from '../application/ports/question-hook';
import {ClaudeJsonMcpServers} from '../infrastructure/claude-cli/mcp-servers';
import {ClaudeSkillCatalog} from '../infrastructure/claude-cli/skill-catalog';
import {ProjectsWatcher} from '../infrastructure/fs/projects-watcher';
import {NodePtyGateway} from '../infrastructure/pty/node-pty-gateway';
import {PtySessionPrompter} from '../infrastructure/pty/session-prompter';
import {SystemShellProfileProvider} from '../infrastructure/shell/shell-discovery';
import {WorkerProjectScanner} from '../infrastructure/worker/worker-project-scanner';
import {SqliteSearchIndex} from '../infrastructure/sqlite/search-index';
import {SqliteSessionRepository} from '../infrastructure/sqlite/session-repository';
import {SqliteSettingsStore} from '../infrastructure/sqlite/settings-store';
import {SqliteTaskLinkStore} from '../infrastructure/sqlite/task-link-store';
import {SqliteQueueErrandStore} from '../infrastructure/sqlite/queue-errand-store';
import {SqliteInboxStore} from '../infrastructure/sqlite/inbox-store';
import {SqliteWorkforceStore} from '../infrastructure/sqlite/workforce-store';
import {SqliteWorkerLedger} from '../infrastructure/sqlite/worker-ledger';
import {SqliteWorkErrandStore} from '../infrastructure/sqlite/work-errand-store';
import {WORKFORCE_HIRED_KEY, hiredJobs} from '../domain/workforce/hire';
import {SqliteLandedStore} from '../infrastructure/sqlite/landed-store';
import {SqliteLaneSavings} from '../infrastructure/sqlite/lane-savings';
import {MergeManagerPageService} from '../application/services/merge-manager-page-service';
import {NotLandedService} from '../application/services/not-landed-service';
import {GitTestRebase} from '../infrastructure/git/git-test-rebase';
import {LocalGitRunner} from '../infrastructure/git/git-runner';
import {LaneRunner} from '../application/services/lane-runner';
import {SqliteFixErrandStore} from '../infrastructure/sqlite/fix-errand-store';
import {gitHubRepository} from '../domain/project/repo-url';
import {McpBlaakTasks} from '../infrastructure/blaaktasks/mcp-blaak-tasks';
import {openDatabase, resolveDataDir} from '../infrastructure/sqlite/database';
import {SqliteScheduleRunStore} from '../infrastructure/sqlite/schedule-runs';
import {resolveClaudePaths} from '../infrastructure/fs/claude-paths';
import {systemTimers} from '../infrastructure/system/timers';
import {OpenMeteoWeatherSource} from '../infrastructure/weather/open-meteo';
import {PlannerCycleProvider} from '../infrastructure/planner/planner-cycle-provider';
import {PmsetSleepControl} from '../infrastructure/system/pmset-sleep-control';
import {PmsetWakeSchedule} from '../infrastructure/system/pmset-wake-schedule';
import {PmsetBatteryGauge} from '../infrastructure/system/pmset-battery-gauge';
import {BundleInstaller} from '../infrastructure/system/bundle-installer';
import {PendingUpdateFile} from '../infrastructure/system/pending-update-file';
import {GitHubReleaseFeed} from '../infrastructure/github/github-release-feed';
import {GitCliRemotes} from '../infrastructure/git/git-cli-remotes';
import {RoutingGitRemotes, RoutingGitWorkspace} from '../infrastructure/git/routing-git';
import type {VmGitRouting} from '../infrastructure/git/routing-git';
import {agentlessRemoteGuard} from '../domain/project/agentless-remote';
import {RoutingTranscriptStore} from '../infrastructure/agent/routing-transcript-store';
import {locateVmSession} from '../application/services/vm-session-location';
import {SelfArchiveCatchUp} from '../application/services/self-archive-catch-up';
import {GitCliWorkspace} from '../infrastructure/git/git-cli-workspace';
import {GhCli, defaultGhRunner, type GhRunner} from '../infrastructure/github/gh-cli';
import {loginShellEnv} from '../infrastructure/shell/login-shell-env';
import {encodeProjectPath} from '../domain/project/project-path';
import {BackgroundTaskService} from '../application/services/background-task-service';
import {isRemoteProjectPath, parseRemoteProjectPath} from '../domain/project/remote-target';
import {routeCandidates} from '../domain/ask/route';
import {resolveBlaakTasksUrl} from '../domain/settings/settings';
import {blaakTasksEndpoint} from '../domain/tasks/model';
import {QuestionHookServer} from '../infrastructure/http/question-hook-server';
import {ArchiveToolService} from '../application/services/archive-tool-service';
import {LandToolService} from '../application/services/land-tool-service';
import {PageToolService} from '../application/services/page-tool-service';
import {OpensslIdentityStore} from '../infrastructure/phone/identity-store';
import {EncryptedFileSecretStore} from '../infrastructure/fs/encrypted-secret-store';
import {RestBugsnagApi} from '../infrastructure/bugsnag/rest-bugsnag-api';
import {BugsnagConnectionService} from '../application/services/bugsnag-connection-service';
import {DnsSdAdvertiser} from '../infrastructure/phone/dns-sd-advertiser';
import {LanWatcher} from '../infrastructure/phone/lan-watcher';
import {WhisperCliTranscriber} from '../infrastructure/voice/whisper-cli-transcriber';
import {WhisperModelStore} from '../infrastructure/voice/whisper-model-store';
import {SqliteDeviceRegistry} from '../infrastructure/sqlite/device-registry';
import {bonjourHostName, computerName} from '../infrastructure/system/computer-name';
import {PhoneEventTee, buildPhoneAccess} from './phone-access';
import {sessionArchiver, stopSession} from './stop-session';
import {MergingHostService} from '../application/services/merging-host-service';
import {PollPacer} from '../application/services/poll-pacer';
import type {VmChoice} from '../domain/merge-manager/merging-host';
import {parseVmHostKey, vmHostKey, type VmHost} from '../domain/agent/vm-paths';
import {SelfStartedCatchUp} from '../application/services/self-started-catch-up';
import {vmHostLabel} from '../domain/settings/vm-hosts';
import type {PhoneAccessService} from '../application/services/phone-access-service';
import type {PhoneSessionsService} from '../application/services/phone-sessions-service';
import type {DeviceRegistry, ServiceAdvertiser} from '../application/ports/phone-access';
import type {RendererGateway} from '../application/ports/renderer-gateway';
import type {Encryption} from '../infrastructure/phone/identity-store';

import type {BrowserWindow} from 'electron';
import type {GlobalHotkey, QuickAskPanel} from '../application/ports/quick-ask-panel';
import type {McpServers} from '../application/ports/mcp-servers';
import type {MainWindowHost} from '../application/ports/main-window';
import type {SwitchboardDatabase} from '../infrastructure/sqlite/database';
import type {AgentHosts} from '../application/services/agent-hosts';
import type {ProjectHandoff} from '../application/services/project-handoff';
import type {SessionHandoff} from '../application/services/session-handoff';
import type {SessionBringBack} from '../application/services/session-bring-back';
import type {LinkedPr} from '../domain/session/links';

/** Everything the IPC layer and the app lifecycle reach for. */
export interface Container {
    readonly log: typeof log;
    readonly paths: ReturnType<typeof resolveClaudePaths>;

    readonly settings: SettingsService;
    readonly repository: SqliteSessionRepository;
    readonly searchIndex: SqliteSearchIndex;
    readonly transcripts: FileTranscriptStore;
    readonly fs: NodeFileSystem;

    readonly registry: SessionRegistry;
    readonly terminals: AgentAwareTerminals<NodePtyGateway>;
    /** Links to VM agents (#276): one per host, and the stand-ins for their sessions. */
    readonly agents: AgentClient;
    readonly shells: SystemShellProfileProvider;
    readonly lifecycle: SessionLifecycle;
    readonly remote: RemoteConnectionSupervisor;
    readonly launcher: SessionLauncher;
    /** Keeps each connected VM's copy of the session prompt current. */
    readonly hostSessionPrompt: HostSessionPromptService;
    readonly sessionRestore: SessionRestoreService;
    readonly transitions: SessionTransitionDetector;
    readonly questions: QuestionService;
    /** The grilling card's open rounds and drafts; the grill IPC handlers call it. */
    readonly grill: GrillService;
    readonly questionHook: QuestionHookServer;
    /** The 1Password heads-ups waiting on the user. */
    readonly touchIdWatch: TouchIdWatch;
    /** The heads-up pop-up's window, once one exists. */
    headsUpWindow(): HeadsUpWindow | null;

    readonly sessionIndex: SessionIndex;
    readonly projects: ProjectListService;
    /** Checks a folder before it is added as a project (#171). */
    readonly projectFolders: ProjectFolderService;
    readonly usage: UsageCache;
    /** The scheduler, and the Schedule manager's engine. */
    readonly schedules: ScheduleService;
    /** Every schedule run and prompt version. */
    readonly scheduleRuns: ScheduleRunStore;
    /** The Schedule manager's page: facts, details, saving, drafting, the wake. */
    readonly scheduleManager: ScheduleManagerService;
    readonly weather: WeatherService;
    /** The managers' settings (#412): Planner cycles for snoozes, Releases are tagged. */
    readonly inboxSettings: InboxSettingsService;
    readonly updates: UpdateService;
    readonly sessionWork: SessionWorkService;
    /** PRs no session opened: their own work page. */
    readonly pullRequestPages: PullRequestPageService;
    /** The work page IPC and your review go through here: a session's page or a PR's own. */
    readonly workPages: WorkPageRouter;
    /** The session tray's Links group (#340): a session's PRs, issues, artifacts, pages and task. */
    readonly sessionLinks: SessionLinksService;
    /** A session's context used, messages, running time, branch and shell, for the session tray (#341). */
    readonly sessionStats: SessionStatsService;
    /** The session tray's Workspace group (#342): Editor, Finder, Shell here. */
    readonly workspace: WorkspaceActionService;
    readonly review: ReviewService;
    readonly prWatch: PrWatchService;
    readonly issueSessions: IssueSessionService;
    /** The merge queue's buttons (#315): Nudge, Fix in session, Retry, Opt in, and their errands. */
    readonly queueErrands: QueueErrandService;
    /** The CI job queue under the merge queue, and Bump. */
    readonly ciJobQueue: CiJobQueueService;
    /** Removes an archived session's worktrees, when Settings says to. */
    readonly worktreeCleanup: WorktreeCleanupService;
    readonly plans: PlanService;
    readonly projectOverview: ProjectOverviewService;
    /** Ship status: the project page's reads plus merged PRs and deployments, on one ladder. */
    readonly shipStatus: ShipStatusService;
    /** The merge queue outside the project page (#315): the sidebar's pills and the header panel. */
    readonly mergeQueueWatch: MergeQueueWatchService;
    /** The Merge manager (#434): landed PRs, their lanes and stages, Land and Unland, read every minute. */
    readonly mergeManager: MergeManagerService;
    /** The Merge manager's fix errands (#437): started, finished and stopped by themselves; Try again. */
    readonly fixErrands: FixErrandService;
    /** What the Merge manager's page shows besides the lanes (#439). */
    readonly mergeManagerPage: MergeManagerPageService;
    /** The Merge manager's Not landed: your open PRs in the local projects' repositories, always read on this Mac. */
    readonly notLanded: NotLandedService;
    /** Where merging runs, this Mac or a VM (#442): what the renderer's Merge manager calls go through. */
    readonly mergingHost: MergingHostService;
    /**
     * The background polls' pace (battery, attention) and the refreshes
     * attention asks for: every GitHub poll's `setInterval` goes through it.
     */
    readonly pollPacer: PollPacer;
    readonly askRoute: AskRouteService<AskPatchResult>;
    readonly quickAskHotkey: QuickAskHotkey;
    readonly quickAskPanel: QuickAskPanel;
    readonly quickAsk: QuickAskService;
    readonly mcpServers: McpServers;
    /** BlaakTasks (#248): its services exist only while a URL is set in Settings. */
    readonly tasks: TasksService;
    /** The Bug manager's Bugsnag connection (#411): the token in the Keychain, opted-in and linked projects. */
    readonly bugsnag: BugsnagConnectionService;
    /** The managers' inbox (#413): bugs and loose issues, their states, polled every five minutes. */
    readonly inbox: InboxService;
    /** The Issue manager page (#415): threads, polished comments, Start and claim, and where started issues stand. */
    readonly issueManager: IssueManagerService;
    /** The Bug manager page's Fix (#414): its worktree and prompt, the PR it follows, the merge and seen again. */
    readonly bugFix: BugFixService;
    /** The Bug manager page's quick triage (T): a read-only errand session per bug that reports a verdict. */
    readonly bugTriage: BugTriageService;
    /** The workforce (#568): who is hired, the notes on the board, and the workers' sessions. */
    readonly workforce: WorkforceService;
    /** The review page: a story note's diff, what the user raised, and Land, Send and Post. */
    readonly reviewPages: ReviewPageService;
    readonly reviewScreens: ReviewScreens;
    /** Workers' memory files (#571): prompts, learning diffs, hiring answers, tidy-ups. */
    readonly workerMemory: WorkerMemory;
    /** Each job's adapter, once it has one (#575–#578); empty for now. */
    readonly workerJobs: WorkerJobRegistry;
    /** The workforce's breaks (#570): fed power and sleep by main's start; nothing before the office shows. */
    readonly workforceBreaks: BreakService;
    /** A worker's cheap model call (#569): one-off look mode, gated by its share, its cost in the ledger. */
    readonly workerLook: WorkerLook;
    /** Workers' looks and drafts (#569), for the jobs (#575–#578); `workerLook` is this. */
    readonly workerRuns: WorkerRuns;
    /** Shares, the workforce cap and the ledger (#569). */
    readonly workforceBudget: WorkforceBudget;
    /** Workers' work errands, finished with `finish_work` (#569). */
    readonly workErrands: WorkErrands;
    /** The new jobs' looks on their cadence (#575–#578); idle until a job registers its adapter. */
    readonly workerLoop: WorkerLoop;
    /** Patricia: `prepare` for the review page, `held` for the board's "Not ready yet" line. */
    readonly reviewer: ReviewerJob;
    /**
     * VM hosts (#276): status, install, setup checks, host settings and the setup
     * terminal. Optional only until `buildContainer` builds it.
     */
    readonly agentHosts: AgentHosts;
    /**
     * Project hand-off to a VM (#276 stage 2): copies, Bring back and removing a
     * copy. Optional only until `buildContainer` builds it.
     */
    readonly projectHandoff: ProjectHandoff;
    /**
     * Session hand-off to a VM (#276 stage 3): a running session moved to a
     * host, waiting for its turn to end first. Optional only until
     * `buildContainer` builds it.
     */
    readonly sessionHandoff: SessionHandoff;
    /** A VM session brought back to this Mac (#276), the counterpart of its hand-off. */
    readonly sessionBringBack: SessionBringBack;
    /** VM sessions' transcripts, parsed on their VMs (#276 stage 3). */
    readonly vmTranscripts: VmTranscripts;
    /**
     * Where a project's schedules run, on the Mac or in a copy on its VM (#276
     * stage 5). Optional only until `buildContainer` builds it.
     */
    readonly vmSchedules: VmSchedules;
    /**
     * Files dropped on a VM session's terminal, uploaded to its VM (#276 stage
     * 5). Optional only until `buildContainer` builds it.
     */
    readonly droppedFiles: DroppedFiles;
    /**
     * Settings → VMs (#307): the registered VMs, adding, renaming and removing
     * them. Optional only until `buildContainer` builds it.
     */
    readonly vmRegistry: VmRegistry;
    /** The pop-up's window, once one exists. */
    quickAskWindow(): QuickAskWindow | null;
    /** Until when expensive GitHub reads are held back for the GraphQL budget, or null when they are not. */
    githubHeldUntil(): number | null;
    /** Make the pop-up's window now, hidden, so the first press shows it at once (B1). */
    prepareQuickAsk(): void;

    /** The window's gateway with the phones listening in; what every service pushes through. */
    readonly renderer: RendererGateway;
    /** The window's own gateway, for what only it does (Quick Ask's ready handshake). */
    readonly windowRenderer: ElectronRendererGateway;
    readonly dialogs: ElectronDialogService;
    readonly windowDrag: ElectronWindowDrag;
    readonly dockAttention: ElectronDockAttention;
    readonly system: ElectronSystemGateway;
    readonly appearance: ElectronAppearanceGateway;
    readonly appIcon: ElectronAppIconGateway;
    readonly sleep: PmsetSleepControl;
    readonly git: GitCliRemotes;
    readonly projectsWatcher: ProjectsWatcher;

    // ── Phone access (#194) ──
    readonly phoneAccess: PhoneAccessService;
    /** The phones' side of the sessions; the terminal handlers ask it who owns a terminal. */
    readonly phoneSessions: PhoneSessionsService;
    /** Withdrawn by hand at quit, before the async shutdown, so no `dns-sd` outlives the app. */
    readonly phoneAdvertiser: ServiceAdvertiser;
    /** Restarts the listener when the Mac's LAN addresses change. */
    readonly lanWatcher: LanWatcher;

    /** The window, once one exists. Set by the app lifecycle. */
    setWindow(window: BrowserWindow | null): void;
    getWindow(): BrowserWindow | null;
    /** How the app lifecycle opens the window, for Quick Ask to open a closed one (R4). */
    setWindowOpener(open: (options: {inactive: boolean}) => void): void;

    close(): void;
}

/** The directory the built bundles live in — `app/` beside this module. */
function appDir(): string {
    return __dirname;
}

/** How much of a transcript's end is read for the task its BlaakTasks calls name. */
const TASK_SCAN_BYTES = 512 * 1024;

export function buildContainer(): Container {
    // ── Primitives ──
    const paths = resolveClaudePaths();
    const clock = systemClock;
    const timers = systemTimers;
    // The GitHub (and Bugsnag, BlaakTasks) polls' timers: paced by battery and
    // attention. The rest — cron ticks, debounces, reconnects — keep the host's.
    const pollPacer = new PollPacer({timers, clock});
    const ids = uuidGenerator;
    const fs = new NodeFileSystem();

    let window: BrowserWindow | null = null;
    const getWindow = (): BrowserWindow | null => window;
    let openWindow: (options: {inactive: boolean}) => void = () => {};
    const windowRenderer = new ElectronRendererGateway(getWindow);
    // Built last, under Phone access; until then the tee only feeds the window.
    let phoneSessions: PhoneSessionsService | null = null;
    const renderer = new PhoneEventTee(windowRenderer, () => phoneSessions);

    // ── Stores ──
    const database: SwitchboardDatabase = openDatabase();
    const repository = new SqliteSessionRepository(database.db);
    const searchIndex = new SqliteSearchIndex(database.db, database.searchFtsRecreated);
    const settingsStore = new SqliteSettingsStore(database.db);
    const settings = new SettingsService(settingsStore);
    const transcripts = new FileTranscriptStore(fs, paths.projectsDir);

    // ── Session machinery ──
    const registry = new SessionRegistry();
    // Every PTY handle goes through this, so a VM session's stand-in (#276) is
    // signalled and checked over its link, and everything else by node-pty.
    const terminals = new AgentAwareTerminals(new NodePtyGateway());
    const shells = new SystemShellProfileProvider();
    // Types the Session work actions into a session, and hears it go idle from the lifecycle.
    const prompter = new PtySessionPrompter({sessions: registry, timers, log});

    // The lifecycle needs the supervisor to interpret a remote session's exit;
    // the supervisor needs the lifecycle to wire the PTY a reconnect produces.
    // Constructed in that order and closed with `attach`.
    const remote = new RemoteConnectionSupervisor({
        registry,
        terminals,
        renderer,
        timers,
        clock,
        log,
        homeDir: paths.homeDir,
    });
    // What a turn ended with still running in the background, for the sidebar's
    // status tone; told every CLI state change after the Session work queue.
    const backgroundTasks = new BackgroundTaskService({transcripts, renderer, log});
    // Built after the inbox and the merge queue watch, below; told every CLI state change and end.
    let bugFix: BugFixService | null = null;
    // Built beside the Bug manager's Fix, below; told when a session waits on you or ends.
    let bugTriage: BugTriageService | null = null;
    const lifecycle = new SessionLifecycle({
        registry,
        terminals,
        renderer,
        remote,
        timers,
        log,
        // The prompter and the background-task reader hear every busy/idle change; the restore record hears each end.
        cliState: {
            cliStateChanged: (sessionId, session, change) => {
                prompter.cliStateChanged(sessionId, session, change);
                backgroundTasks.cliStateChanged(sessionId, session, change);
                if (change.kind === 'needs-attention') {
                    fixErrands.needsAttention(sessionId);
                    bugTriage?.needsAttention(sessionId);
                    workErrands.needsAttention(sessionId);
                }
                bugFix?.cliStateChanged(sessionId, session, change);
            },
            sessionEnded: (sessionId, session) => {
                bugFix?.sessionEnded(sessionId, session);
                prompter.sessionEnded(sessionId, session);
                backgroundTasks.sessionEnded(sessionId);
                sessionRestore.ended(sessionId, session);
                fixErrands.sessionEnded(sessionId);
                bugTriage?.sessionEnded(sessionId);
                workErrands.sessionEnded(sessionId);
            },
        },
    });
    remote.attach(lifecycle);

    // The server and the service need each other: the service bakes the server's
    // address into each launch, the server hands each request to the service.
    // The server only calls `receive` once a request arrives, long after both exist.
    // Questions, turns, prompts and subagents all go to the grilling service,
    // which hands AskUserQuestion on to the question service.
    const hookReceiver: HookReceiver = {
        receive: (...args) => grill.receive(...args),
        turnEnded: (...args) => grill.turnEnded(...args),
        promptSubmitted: (...args) => grill.promptSubmitted(...args),
        subagentChanged: (...args) => grill.subagentChanged(...args),
    };
    // Each session's running Bash calls, for the Touch ID panel's "why".
    const bashCalls = new BashCallLog({registry, transcripts: new FileTranscriptTail(fs)});
    const questionHook = new QuestionHookServer({
        receiver: hookReceiver,
        transcripts: new FileTranscriptTail(fs),
        archiveTool: {
            request: (...args) => archiveTool.request(...args),
            turnEnded: (...args) => archiveTool.turnEnded(...args),
        },
        // A session showing the user a page (`show_page`), over its terminal.
        pageTool: new PageToolService({registry, renderer, clock, log}),
        // A session landing its pull request (`land`), through the Merging host as Land it does.
        landTool: new LandToolService({
            mergeManager: {
                land: (repository, number, options) =>
                    mergingHost
                        ? mergingHost.land(repository, number, options)
                        : Promise.resolve({ok: false, reason: 'the Merge manager is not running yet'}),
            },
            registry,
            renderer,
            log,
        }),
        // A fix errand finishing itself (`finish_errand`, #437), offered to errands only.
        errandTool: {
            isErrand: (launchId) => fixErrands.isErrand(launchId),
            finish: (launchId, args) => fixErrands.finish(launchId, args),
        },
        // A bug's triage errand finishing itself (`finish_triage`), offered to triages only.
        // A worker's work errand finishing itself (`finish_work`, #569), offered to work errands only.
        workTool: {
            isWork: (launchId) => workErrands.isWork(launchId),
            finish: (launchId, args) => workErrands.finish(launchId, args),
        },
        triageTool: {
            isTriage: (launchId) => bugTriage?.isTriage(launchId) ?? false,
            finish: (launchId, args) =>
                bugTriage
                    ? bugTriage.finish(launchId, args)
                    : {ok: false, message: 'The Bug manager is not running yet, so nothing was recorded.'},
        },
        bashCalls,
        log,
    });
    // The Touch ID panel, beside 1Password's own dialog. A window can only be
    // made once the app is ready, and a request only waits long after, so it
    // is made at the first.
    let headsUpWindow: HeadsUpWindow | null = null;
    const touchIdWatch = new TouchIdWatch({
        processes: new PsProcessTable(),
        dialogs: new JxaDialogFinder(log),
        panel: {
            show: (rows, dialog) => {
                if (rows.length === 0 && !headsUpWindow) return;
                (headsUpWindow ??= new HeadsUpWindow(appDir())).show(rows, dialog);
            },
        },
        clock,
        timers,
        sessions: () =>
            registry.snapshot().map(([key, session]) => {
                const cached = repository.getCachedSession(key);
                return {
                    key,
                    pid: session.pty.pid,
                    projectPath: session.projectPath,
                    name: repository.getMeta(key)?.name || cached?.aiTitle || cached?.summary || null,
                };
            }),
        running: (key, command) => bashCalls.running(key, command),
        log,
    });
    const questions = new QuestionService({
        registry,
        renderer,
        clock,
        log,
        endpoint: questionHook,
    });
    // The grilling card's rounds: what a session's turns
    // posted, the drafts the Mac and the phones edit, and typing them in.
    const grill = new GrillService({registry, renderer, prompter, questions, log});
    // A session archiving itself (`archive_session`), as a phone's archive does.
    // The archiver is built on the first call: the worktree cleanup it ends with
    // is made further down.
    const archiveTool = new ArchiveToolService({
        registry,
        endpoint: questionHook,
        log,
        archiver: {
            archive: (sessionId) =>
                sessionArchiver({
                    registry,
                    remote,
                    lifecycle,
                    terminals,
                    repository,
                    renderer,
                    worktreeCleanup,
                    tasks,
                }).archive(sessionId),
        },
    });

    // VM hosts (#276). The agent's question hook forwards here, so the Mac's own
    // QuestionService and archive tool answer a VM session as they answer a local one.
    // The agent this app ships, and its build stamp (#276): a VM's agent is
    // current when it reports exactly this, not merely the app's version.
    const agentSources = agentBundleSources({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appRoot: app.getAppPath(),
        tmpDir: os.tmpdir(),
    });
    const agentVersion = bundledAgentVersion(agentSources, app.getVersion());
    const agents = new AgentClient({
        dialer: new SshAgentDialer({
            shell: () => shells.resolve(shellProfileId()).path,
            env: terminals.baseEnv,
            cwd: paths.homeDir,
            log,
        }),
        appVersion: agentVersion,
        registry,
        renderer,
        hooks: hookReceiver,
        archiveTool,
        timers,
        clock,
        log,
    });
    // The global config copy (#283), on every (re)connect to a host that wants it.
    const configCopy = new ConfigCopyService({
        source: new NodeClaudeConfigSource(path.join(os.homedir(), '.claude'), os.homedir()),
        manifests: manifestStoreOn(settingsStore),
        logger: log,
    });
    agents.onConnected((connection) => {
        const hostSettings = connection.settings;
        if (!hostSettings) return;
        void configCopy.copyTo(
            connection.host,
            {
                copyConfig: async ({files, removed}) => {
                    const done = await connection.copyConfig(files, removed);
                    return {ok: done.ok, ...(done.error ? {error: done.error} : {})};
                },
            },
            hostSettings,
        );
    });

    // What a VM starts by itself gets the session prompt too, from a copy kept on it.
    const hostSessionPrompt = new HostSessionPromptService({
        agents,
        sessionPrompt: () => settings.sessionPrompt(),
        log,
    });

    // `gh`, and the filters a git checkout runs (`git-lfs`), need the login
    // shell's PATH: launched from the Finder, the app's own has no Homebrew in it.
    const toolEnv = loginShellEnv(() => shells.resolve(shellProfileId()).path, terminals.baseEnv, log);
    // The user's own `gh`, signed in as them: the GitHub views and the update check ask through it.
    const ghRun: GhRunner = async (args) => defaultGhRunner(await toolEnv())(args);
    // The Mac's own git. The pages get `workspace` below, which routes a VM
    // project's paths (#276 stage 4) through its agent; the launcher only ever
    // asks about local folders, so it keeps this one.
    const localWorkspace = new GitCliWorkspace(toolEnv);
    const launcher = new SessionLauncher({
        registry,
        terminals,
        shells,
        transcripts,
        settings,
        lifecycle,
        remote,
        renderer,
        questions,
        archiveTool,
        clock,
        timers,
        log,
        git: localWorkspace,
        fileExists: (target) => fs.exists(target),
        agents,
        liveSessions: {started: (sessionId, projectPath) => sessionRestore.started(sessionId, projectPath)},
        archive: repository,
        sessionPrompt: () => settings.sessionPrompt(),
    });
    // The local sessions a restart or a reboot brings back.
    const sessionRestore = new SessionRestoreService({
        store: settingsStore,
        enabled: () => settings.restoreSessions(),
        optionsFor: (projectPath) => defaultSessionOptions(settings.effective(projectPath)),
        launcher,
        registry,
        transcripts,
        repository,
        renderer,
        fileExists: (target) => fs.exists(target),
        clock,
        log,
    });

    // Installing the agent on a VM (#281) and answering the UI's questions about
    // its hosts (#282), joined in one façade.
    const agentInstaller = new AgentInstallerService({
        provisioner: new OpenSshProvisioner(toolEnv, log),
        settings,
        bundles: new AgentBundleBuilder(agentSources),
        appVersion: agentVersion,
        log,
        clock,
    });
    const agentHosts = new AgentHostsService({
        agents,
        installer: {
            installedVersion: async (projectPath) => (await agentInstaller.status(projectPath)).installed,
            install: (projectPath, onProgress) => agentInstaller.install(projectPath, onProgress),
        },
        launcher,
        setupCommand: setupTerminalCommand(),
        appVersion: agentVersion,
        ids,
        log,
    });
    // When a VM's agent is upgraded on its own: see AgentUpgrades.
    const agentUpgrades = new AgentUpgrades({
        appVersion: agentVersion,
        // The VM's own path: the installer needs no project on the host.
        agentProjectOn: (host) => (settings.findVmHost(host)?.agent ? vmHostPath(host) : null),
        install: (projectPath) => agentInstaller.install(projectPath),
        redial: (host) => agents.connection(host).retryNow(),
        log,
    });
    agents.onNeedsReinstall((host, reason) => void agentUpgrades.protocolMismatch(host, reason));

    agents.onConnected((connection) => void agentUpgrades.connected(connection));

    // Handing projects off to VMs (#276 stage 2). Forgetting a removed copy
    // reaches back into the container, which exists by the time anyone removes one.
    let forgetRemote: (projectPath: string) => void = () => {};
    // Settings → VMs (#307): VMs registered on their own. Removing one forgets
    // its projects as the Projects list's Remove does, which reaches back into
    // the container, so it goes through `forgetRemote` (set once it exists).
    const vmRegistry = new VmRegistryService({
        settings,
        agents,
        forgetRemoteProject: (projectPath) => forgetRemote(projectPath),
        renderer,
        appVersion: agentVersion,
        clock,
        log,
    });
    // The list shows whether each link is up, so it follows them.
    agents.onConnected(() => renderer.vmHostsChanged());
    agents.onDisconnected(() => renderer.vmHostsChanged());
    // Where each project's schedules run (#276 stage 5): on this Mac, or in one
    // copy on its VM, kept in step with the VM's host settings on every connect.
    const vmSchedules = new VmSchedulesService({
        agents,
        settings,
        fs,
        renderer,
        clock,
        timers: pollPacer.timers('vm-schedules'),
        log,
    });
    vmSchedules.start();
    const handoffGit = new GitCliHandoff(toolEnv);
    const projectHandoff = new ProjectHandoffService({
        afterHandoff: (localPath, copyPath, choices) => vmSchedules.afterHandoff(localPath, copyPath, choices),
        agents,
        git: handoffGit,
        settings,
        renderer,
        forgetRemoteProject: (projectPath) => forgetRemote(projectPath),
        timers,
        log,
    });

    const transitions = new SessionTransitionDetector({
        registry,
        transcripts,
        renderer,
        clock,
        log,
        liveSessions: sessionRestore,
    });

    // ── Indexing ──
    const scanner = new WorkerProjectScanner({
        workerPath: path.join(appDir(), 'workers', 'scan-projects.js'),
        projectsDir: paths.projectsDir,
        log,
    });
    const sessionIndex = new SessionIndex({
        repository,
        searchIndex,
        transcripts,
        scanner,
        renderer,
        timers,
        log,
    });

    // VM sessions' titles, PR links and search text, from the transcripts their
    // VMs parse (#276 stage 3). Built before any host connects: it listens for them.
    const vmTranscripts = new VmTranscripts({
        agents,
        remoteProjects: () => settings.remoteProjects(),
        store: new SqliteVmTranscriptStore(database.db),
        searchIndex,
        names: repository,
        renderer,
        log,
    });
    const projects = new ProjectListService({repository, transcripts, settings, registry, vmTranscripts});
    // Moving a running conversation to a VM (#276 stage 3).
    const sessionHandoff = new SessionHandoffService({
        registry,
        sessions: repository,
        transcripts,
        git: handoffGit,
        projects: projectHandoff,
        agents,
        prompter,
        stop: (sessionId) => stopSession({registry, remote, lifecycle, terminals}, sessionId),
        launcher,
        settings,
        renderer,
        sha256: (bytes) => createHash('sha256').update(bytes).digest('hex'),
        clock,
        timers,
        log,
    });
    // The other way: a VM session's work and conversation brought back here (#276).
    const sessionBringBack = new SessionBringBackService({
        registry,
        sessions: repository,
        transcripts,
        handoffGit,
        git: localWorkspace,
        agents,
        prompter,
        stop: (sessionId) => stopSession({registry, remote, lifecycle, terminals}, sessionId),
        launcher,
        settings,
        renderer,
        clock,
        timers,
        log,
    });

    // ── Feature services ──
    // Kept, so the Schedule manager reads the week without spending the endpoint's rate limit.
    const usage = new UsageCache(new OAuthUsageService(log));
    const weather = new WeatherService({
        source: new OpenMeteoWeatherSource(clock, log),
        settings,
        clock,
        log,
    });
    const updates = new UpdateService({
        feed: new GitHubReleaseFeed({owner: 'JBlaak', name: 'switchboard'}, ghRun),
        installer: new BundleInstaller(log),
        pending: new PendingUpdateFile(path.join(app.getPath('userData'), 'pending-update.json')),
        renderer,
        timers,
        log,
        currentVersion: app.getVersion(),
        arch: process.arch,
    });
    const shellProfileId = (): string => settings.shellProfileId(null);

    // Headless `claude` runs (#569): the Schedule manager's runs and the
    // workers' looks and drafts, one runner, so each knows whether it ran
    // alone (what the ledger learns the week's rate from).
    const scheduleRunner = new ClaudeCommandRunner({shells, terminals, log, shellProfileId});
    const headless = new HeadlessRun({
        runner: scheduleRunner,
        timers,
        clock,
        log,
        ids,
        transcripts,
        git: localWorkspace,
        othersBusy: () =>
            registry.snapshot().some(([, live]) => !live.exited && !live.isPlainTerminal && live.cliBusy.busy),
    });
    const scheduleRuns = new SqliteScheduleRunStore(database.db);
    const schedules = new ScheduleService({
        fs,
        transcripts,
        repository,
        ids,
        clock,
        timers,
        log,
        commandsDir: paths.commandsDir,
        sessionPrompt: () => settings.sessionPrompt(),
        runner: scheduleRunner,
        headless,
        // Once the office exists, Pa's share gates its scheduled runs instead of each file's week cap (#569).
        budgetGate: {
            applies: () => workforceBudget.scheduleShareApplies(),
            check: () => workforceBudget.scheduleCheck(),
        },
        onRunEnded: (run) => {
            if (!run.cost) return;
            workforceBudget.record({
                id: run.runId,
                worker: 'schedule',
                step: 'schedule',
                model: run.model,
                costUsd: run.cost.costUsd,
                startedAt: run.startedAt,
                endedAt: run.endedAt,
                sessionId: run.sessionId,
                weekBefore: run.weekBefore,
                weekAfter: run.weekAfter,
                quiet: run.quiet,
            });
        },
        runs: scheduleRuns,
        usage,
        git: localWorkspace,
        archive: (sessionId) => archiveSession(sessionId),
        // A project whose schedules run on a VM is paused here (#276 stage 5).
        runsHere: (projectPath) => vmSchedules.macRunsSchedulesOf(projectPath),
        vmHostOf: (projectPath) => {
            for (const [localPath, choice] of Object.entries(settings.vmSchedules().choices)) {
                const root = localPath.replace(/\/+$/, '');
                if (projectPath === root || projectPath.startsWith(root + '/')) {
                    return parseRemoteProjectPath(choice.copyPath)?.host ?? null;
                }
            }
            return null;
        },
        // A workforce break starts no cron time (#570); its end catches up once.
        onBreak: () => workforceBreaks.breakNow(),
    });
    // Ask Patch (#135): one Haiku call per request typed on the empty screen.
    const claudeCaller = new ShellClaudeCaller({
        shells,
        terminals,
        timers,
        log,
        shellProfileId,
        homeDir: paths.homeDir,
    });
    const askRoute = new AskRouteService({cli: claudeCaller, timers, log, call: EMPTY_SCREEN_CALL});

    // Quick Ask (#142): ⌥Space from anywhere. A window can only be made once the
    // app is ready, so the pop-up's is made by `prepareQuickAsk` at startup, or
    // by the first press when the setting was off then.
    let quickAskWindow: QuickAskWindow | null = null;
    // Listened to before the window is made, which may be at the first press.
    const shownListeners: (() => void)[] = [];
    const prepareQuickAsk = (): QuickAskWindow => {
        if (quickAskWindow) return quickAskWindow;
        quickAskWindow = new QuickAskWindow(appDir());
        quickAskWindow.onShown(() => shownListeners.forEach((listener) => listener()));
        return quickAskWindow;
    };
    const quickAskPanel: QuickAskPanel = {
        show: () => prepareQuickAsk().show(),
        hide: () => quickAskWindow?.hide(),
        toggle: () => prepareQuickAsk().toggle(),
        get visible() {
            return quickAskWindow?.visible ?? false;
        },
        onShown: (listener) => {
            shownListeners.push(listener);
        },
    };
    const quickAskHotkey = new QuickAskHotkey({
        hotkey: process.env.SWITCHBOARD_E2E === '1' ? e2eHotkey(() => quickAskWindow) : new ElectronGlobalHotkey(),
        panel: quickAskPanel,
        settings,
        log,
    });
    // The session starts in the main window, which stays behind the app the user
    // is in; only the New Session picker and a project opened from Quick Ask's
    // search bring it forward.
    const mainWindow: MainWindowHost = {
        ensureOpen: () => {
            if (!window) openWindow({inactive: true});
        },
        bringForward: () => {
            if (!window) openWindow({inactive: false});
            if (!window || window.isDestroyed() || hiddenForE2e()) return;
            if (window.isMinimized()) window.restore();
            window.show();
            app.focus({steal: true});
            window.focus();
        },
    };
    // Captures read the user's MCP servers from `~/.claude.json` (C2).
    const mcpServers = new ClaudeJsonMcpServers({fs, homeDir: paths.homeDir, tempDir: os.tmpdir(), ids, log});
    // The Bug manager's token (#411) is kept with safeStorage (the Keychain), never in settings.
    // The e2e suite keeps it in plain files: a Keychain prompt would hang the run.
    const bugsnag = new BugsnagConnectionService({
        secrets: new EncryptedFileSecretStore(
            path.join(app.getPath('userData'), 'secrets'),
            process.env.SWITCHBOARD_E2E === '1' ? plainEncryption : keychainEncryption,
            log,
        ),
        api: (token) => new RestBugsnagApi({token, log}),
        settings,
        mcpServers,
        localProjects: () =>
            projects
                .list(false)
                .filter((project) => !project.remote)
                .map((project) => ({path: project.projectPath, name: path.basename(project.projectPath)}))
                .sort((a, b) => a.name.localeCompare(b.name)),
        log,
    });
    // Its own routing service (R1): never cancels the empty-screen box's request.
    // "ask <worker> …" (#574), filled in once the workforce exists below.
    let askWorker: ((text: string) => Promise<QuickAskReply | null>) | null = null;
    const quickAsk = new QuickAskService({
        askWorker: (text) => askWorker?.(text) ?? Promise.resolve(null),
        router: new AskRouteService({cli: claudeCaller, timers, log, call: quickRouteCall(settings)}),
        projects,
        settings,
        renderer,
        mainWindow,
        log,
        // So a request that names a skill keeps its name (#142).
        skills: new ClaudeSkillCatalog({fs, claudeDir: paths.claudeDir, log}),
        panel: quickAskPanel,
        popUp: {saving: (target) => quickAskWindow?.saving(target)},
        cli: claudeCaller,
        mcpServers,
        ids,
        timers,
    });

    // ── Host ──
    const dialogs = new ElectronDialogService(getWindow);
    const windowDrag = new ElectronWindowDrag(getWindow);
    const dockAttention = new ElectronDockAttention();
    const system = new ElectronSystemGateway(log);
    const appearance = new ElectronAppearanceGateway();
    // Beside the window icon: build/ is packaged next to app/.
    const appIcon = new ElectronAppIconGateway(path.join(appDir(), '..', 'build', 'dock'), log);
    const sleep = new PmsetSleepControl(log);
    // Git for the pages, routed by path: a VM project's (`ssh://user@host//abs`)
    // goes through its host's agent, everything else to the Mac's own git.
    const vmGit: VmGitRouting = {
        isAgentHost: (host) => !!settings.findVmHost(host)?.agent,
        tools: (host) => agents.connection(host),
    };
    const workspace = new RoutingGitWorkspace(localWorkspace, vmGit);
    const git = new RoutingGitRemotes(new GitCliRemotes(), vmGit);
    const projectFolders = new ProjectFolderService({fs, git: localWorkspace, remotes: new GitCliRemotes()});
    // Only agentless remotes are turned away now; a VM project's pages are served.
    const agentlessRemote = agentlessRemoteGuard(() => settings.vmHosts());
    // Transcripts for the pages: a VM session's folder (`vm:…`) is asked of its
    // VM; it never dials, so an offline VM answers empty.
    const routedTranscripts = new RoutingTranscriptStore({
        local: transcripts,
        link: (host) => {
            const connection = agents.connection({...host});
            return connection.connected ? connection : null;
        },
        log,
    });

    const github = new GhCli({run: ghRun, log, timers});
    // Every GitHub-backed view's freshness line says when its reads are paused.
    github.onBudgetHeld((until) => renderer.githubBudgetHeld(until));
    const vmLocation = {
        live: (id: string) => {
            const session = registry.find(id)?.session;
            return session ? {projectPath: session.projectPath, onAgent: isAgentPty(session.pty)} : null;
        },
        remoteProjects: () => settings.remoteProjects(),
        vmCwd: (id: string) => vmTranscripts.cwd(id),
    };
    const locateSession = (sessionId: string): {folder: string | null; projectPath: string} | null => {
        const cached = repository.getCachedSession(sessionId);
        if (cached) return {folder: cached.folder, projectPath: cached.projectPath};
        const onVm = locateVmSession(vmLocation, sessionId);
        if (onVm) return onVm;
        // Running but not indexed yet: its folder is the one the CLI writes to.
        const live = registry.find(sessionId)?.session;
        if (!live) return null;
        const remote = isRemoteProjectPath(live.projectPath);
        return {folder: remote ? null : encodeProjectPath(live.projectPath), projectPath: live.projectPath};
    };
    const scheduleManager = new ScheduleManagerService({
        engine: schedules,
        runs: scheduleRuns,
        archive: (sessionId) => archiveSession(sessionId),
        fs,
        wake: new PmsetWakeSchedule(log),
        week: () => usage.latestWeek(),
        cli: claudeCaller,
        projects: () => routeCandidates(projects.list(false)),
        locate: locateSession,
        transcripts: routedTranscripts,
        renderer,
        clock,
        timers,
        log,
    });
    const sessionWork = new SessionWorkService({
        locate: locateSession,
        transcripts: routedTranscripts,
        agentlessRemote,
        git: workspace,
        github,
        remotes: git,
        renderer,
        clock,
        timers: pollPacer.timers('session-work'),
        log,
    });
    // A PR no session opened has a page of its own, keyed `pull:owner/repo#N`.
    const pullRequestPages = new PullRequestPageService({
        github,
        renderer,
        clock,
        timers: pollPacer.timers('pull-request-page'),
        log,
    });
    const workPages = new WorkPageRouter(sessionWork, pullRequestPages);
    const sessionStats = new SessionStatsService({
        locate: locateSession,
        transcripts: routedTranscripts,
        cached: (sessionId) => repository.getCachedSession(sessionId),
        openedAt: (sessionId) => registry.find(sessionId)?.session.openedAt ?? null,
        git: workspace,
        // As the header names it: only a profile other than the default.
        shellName: (projectPath) => {
            const id = settings.shellProfileId(projectPath);
            return id === 'auto' ? null : (shells.list().find((profile) => profile.id === id)?.name ?? id);
        },
        agentlessRemote,
        log,
    });
    // Local folders only: a remote session's actions answer "not available".
    const workspaceActions = new WorkspaceActionService({
        locate: locateSession,
        transcripts,
        git: localWorkspace,
        fs,
        launcher: new MacWorkspaceLauncher(log),
        log,
    });
    const review = new ReviewService({github, page: workPages, log});
    // The Plan tab (#121): reads only, each answer kept for 30 s.
    const plans = new PlanService({
        locate: locateSession,
        transcripts: routedTranscripts,
        agentlessRemote,
        git: workspace,
        remotes: git,
        github,
        clock,
    });

    // The running Claude sessions' PRs, as their transcripts linked them: what the
    // CI watch watches, always on, page or no page (W1). Remote sessions are out of scope.
    const runningClaudeSessions = (): WatchedSession[] =>
        registry
            .snapshot()
            // Local sessions, and VM sessions (#276 stage 3), whose PR links come
            // from the transcripts their VMs parse. A session on an agentless
            // remote has no transcript here at all.
            .filter(
                ([, session]) =>
                    !session.exited &&
                    !session.isPlainTerminal &&
                    (!isRemoteProjectPath(session.projectPath) || isAgentPty(session.pty)),
            )
            .map(([sessionId, session]) => {
                if (isAgentPty(session.pty)) {
                    return {
                        sessionId,
                        projectPath: session.projectPath,
                        pullRequests: vmTranscripts.pullRequests(sessionId),
                    };
                }
                const cached = repository.getCachedSession(sessionId);
                return {
                    sessionId,
                    projectPath: session.projectPath,
                    pullRequests: cached?.pullRequests ?? [],
                };
            });
    const prWatch = new PrWatchService({
        sessions: runningClaudeSessions,
        github,
        renderer,
        timers: pollPacer.timers('pr-watch'),
        log,
    });

    // Sessions on a plan's issues (#125): every listed session and every running
    // one may own an issue, and a new one starts in a worktree made here. The
    // archived ones own none, but may be the one an existing branch was worked on in.
    const sessionCandidates = (): IssueSessionCandidate[] => {
        const meta = repository.getAllMeta();
        const candidates = new Map<string, IssueSessionCandidate>();
        for (const cached of repository.getAllCached()) {
            candidates.set(cached.sessionId, {
                sessionId: cached.sessionId,
                projectPath: cached.projectPath,
                folder: cached.folder,
                activeAt: Date.parse(cached.modified) || 0,
                pullRequests: cached.pullRequests ?? [],
                ...(meta.get(cached.sessionId)?.archived ? {archived: true} : {}),
            });
        }
        for (const [sessionId, live] of registry.snapshot()) {
            if (live.exited || live.isPlainTerminal) continue;
            const listed = candidates.get(sessionId);
            if (listed) {
                listed.activeAt = Math.max(listed.activeAt, live.openedAt);
                // Running, it may own an issue though it is archived.
                delete listed.archived;
            } else {
                candidates.set(sessionId, {
                    sessionId,
                    projectPath: live.projectPath,
                    folder: isAgentPty(live.pty)
                        ? (locateVmSession(vmLocation, sessionId)?.folder ?? null)
                        : (live.projectFolder ?? encodeProjectPath(live.projectPath)),
                    activeAt: live.openedAt,
                    pullRequests: [],
                });
            }
        }
        return [...candidates.values()];
    };
    const issueSessions = new IssueSessionService({
        sessions: sessionCandidates,
        projects: () => projects.list(false).map((project) => project.projectPath),
        transcripts: routedTranscripts,
        agentlessRemote,
        git: workspace,
        remotes: git,
        github,
        clock,
        log,
    });

    // The merge queue's buttons (#315). Nudge and Fix in session are errands the
    // renderer starts, kept in the database so they stay errands across a restart.
    const queueErrands = new QueueErrandService({
        sessions: sessionCandidates,
        store: new SqliteQueueErrandStore(database.db),
        github,
        labels: github,
        git: workspace,
        transcripts: routedTranscripts,
        prompter,
        archiveRequested: (sessionId) => archiveTool.hasRequested(sessionId),
        archived: (sessionId) => Boolean(repository.getMeta(sessionId)?.archived),
        ids,
        clock,
        log,
        agentlessRemote,
    });
    archiveTool.onTurnEnded((sessionIds, archiving, currentId) => {
        queueErrands.turnEnded(sessionIds, archiving, currentId);
        // An errand that stopped without archiving needs you, on the phones too.
        phoneSessions?.errandsChanged();
    });

    // The CI job queue under the merge queue: its jobs by runner pool, and Bump.
    const ciJobQueue = new CiJobQueueService({github, clock, timers, log});

    // Archiving removes the session's worktrees, when Settings says to.
    const worktreeCleanup = new WorktreeCleanupService({
        enabled: () => settings.removeWorktreeOnArchive(),
        locate: locateSession,
        transcripts: routedTranscripts,
        agentlessRemote,
        git: workspace,
        otherSessionPaths: (sessionId) => {
            const meta = repository.getAllMeta();
            const paths = repository
                .getAllCached()
                .filter((cached) => cached.sessionId !== sessionId && !meta.get(cached.sessionId)?.archived)
                .map((cached) => cached.projectPath);
            for (const [id, live] of registry.snapshot()) {
                if (id !== sessionId && !live.exited) paths.push(live.projectPath);
            }
            return paths;
        },
        log,
        // A VM worktree's project record goes with it, or it stays listed with no sessions.
        removed: (worktree) => {
            const vm = splitVmPath(worktree);
            if (!vm) return;
            const gone = settings.forgetRemoteProjectsIn(worktree, agents.connection(vm.host).home);
            if (gone.length > 0) renderer.projectsChanged();
        },
    });
    // Worktree projects whose worktree went before the above did, swept on every connect.
    const worktreeProjectSweep = new VmWorktreeProjectSweep({
        settings,
        git: workspace,
        archived: (sessionId) => !!repository.getAllMeta().get(sessionId)?.archived,
        renderer,
        log,
    });
    agents.onConnected(
        (connection) =>
            void worktreeProjectSweep.connected({
                user: connection.host.user,
                host: connection.host.host,
                port: Number(connection.host.port) || 22,
            }),
    );

    const inboxSettings = new InboxSettingsService({
        settings,
        cycles: new PlannerCycleProvider(log),
        github,
        git: workspace,
        remotes: git,
        clock,
        agentlessRemote,
    });

    // The managers' inbox (#413): opted-in Bugsnag projects and watched repositories.
    const inbox = new InboxService({
        store: new SqliteInboxStore(database.db),
        bugsnag,
        github,
        projects: () =>
            projects
                .list(false)
                .filter((project) => !project.remote)
                .map((project) => project.projectPath),
        settings,
        git: workspace,
        remotes: git,
        renderer,
        clock,
        timers: pollPacer.timers('inbox'),
        log,
        agentlessRemote,
        // A stopped triage leaves the Errands shelf once its session is archived.
        sessionGone: (sessionId) => Boolean(repository.getMeta(sessionId)?.archived),
    });

    // The Issue manager page (#415).
    const issueManager = new IssueManagerService({
        inbox,
        github,
        issueSessions,
        cli: claudeCaller,
        timers: pollPacer.timers('issue-manager'),
        log,
    });

    // The Switchboard lane runner (#435): updates, tests and merges each
    // Switchboard lane's head as the user, test-rebasing waiting PRs in bare
    // clones of their own.
    const laneSavings = new SqliteLaneSavings(database.db);
    const laneRunner = new LaneRunner({
        github,
        testRebase: new GitTestRebase({
            git: new LocalGitRunner(toolEnv),
            directory: path.join(app.getPath('userData'), 'lane-clones'),
        }),
        savings: laneSavings,
        clock,
        log,
    });

    // The Merge manager (#434): every landed PR's lane, read every minute.
    // What it pushes goes through the Merging host (#442), which says where merging runs.
    let mergingHost: MergingHostService | null = null;
    const mergeManager = new MergeManagerService({
        store: new SqliteLandedStore(database.db),
        github,
        renderer: {mergeManagerChanged: (state) => mergingHost?.localChanged(state)},
        clock,
        timers: pollPacer.timers('merge-manager'),
        log,
        runner: laneRunner,
    });
    // What the Merge manager tells (#440): the Dock bounces once when a PR goes
    // to Needs you, and a merged PR's session is archived (at the end of its
    // turn when busy, never with uncommitted changes).
    const archiveOnMerge = new ArchiveOnMergeService({
        sessions: sessionCandidates,
        prompter,
        locate: locateSession,
        transcripts: routedTranscripts,
        git: workspace,
        archiver: {
            archive: (sessionId) =>
                sessionArchiver({
                    registry,
                    remote,
                    lifecycle,
                    terminals,
                    repository,
                    renderer,
                    worktreeCleanup,
                    tasks,
                }).archive(sessionId),
        },
        log,
        agentlessRemote,
    });
    archiveTool.onTurnEnded((sessionIds, archiving, currentId) =>
        archiveOnMerge.turnEnded(sessionIds, archiving, currentId),
    );

    /** The local checkout of a GitHub repository (`owner/repo`), by its origin; null when there is none. */
    const checkoutOf = async (wanted: string): Promise<string | null> => {
        for (const project of projects.list(false)) {
            if (project.remote || isRemoteProjectPath(project.projectPath)) continue;
            const root = await workspace.mainCheckout(project.projectPath);
            const origin = root ? await git.originUrl(root) : null;
            if (root && origin && gitHubRepository(origin).toLowerCase() === wanted.toLowerCase()) return root;
        }
        return null;
    };

    /**
     * An errand's session, started by main in its worktree: the project's own
     * launch settings, but in auto mode (from `options`) and in this worktree.
     * Fix errands' and triage errands'.
     */
    const errandSessions = {
        async start({sessionId, worktree, options}: {sessionId: string; worktree: string; options: SessionOptions}) {
            const {
                worktree: _worktree,
                worktreeName: _worktreeName,
                dangerouslySkipPermissions: _skip,
                ...defaults
            } = defaultSessionOptions(settings.effective(worktree));
            const opened = await launcher.open({
                sessionId,
                projectPath: worktree,
                isNew: true,
                options: {...defaults, ...options},
            });
            if (!opened.ok) return {ok: false as const, reason: opened.error ?? 'the session did not start'};
            renderer.sessionStarted(sessionId, worktree);
            return {ok: true as const};
        },
    };

    // Fix errands (#437): sessions the Merge manager starts by itself when a
    // lane's head fails out, in a detached worktree of the local checkout.
    const fixErrands = new FixErrandService({
        store: new SqliteFixErrandStore(database.db),
        manager: mergeManager,
        github,
        checkoutOf,
        git: workspace,
        sessions: errandSessions,
        archive: archiveTool,
        ids,
        clock,
        log,
        runner: laneRunner,
    });
    mergeManager.onLaneRead((lane) => fixErrands.laneRead(lane));
    // The Merge manager's page (#439): CI saved, the errands, each lane's checkout.
    const mergeManagerPage = new MergeManagerPageService({
        manager: mergeManager,
        errands: fixErrands,
        savings: laneSavings,
        checkoutOf,
        ciRunDurations: (repository) => github.ciRunDurations(repository),
        clock,
    });
    // Not landed: your open PRs in the repositories the local projects check
    // out, by origin like `checkoutOf`. Read here even when merging is on a VM.
    const notLanded = new NotLandedService({
        github,
        knownRepositories: async () => {
            const known = new Map<string, string>();
            for (const project of projects.list(false)) {
                if (project.remote || isRemoteProjectPath(project.projectPath)) continue;
                const root = await workspace.mainCheckout(project.projectPath);
                const origin = root ? await git.originUrl(root) : null;
                const repository = origin ? gitHubRepository(origin) : '';
                if (repository) known.set(repository.toLowerCase(), repository);
            }
            return [...known.values()];
        },
        clock,
    });
    archiveTool.onTurnEnded((sessionIds, archiving, currentId) =>
        fixErrands.turnEnded(sessionIds, archiving, currentId),
    );

    // The Merging host (#442): this Mac, or a VM merging was handed off to. The
    // renderer's Merge manager calls go through it, and so do the merges and
    // Needs you it tells (the Dock's one bounce, archive on merge), wherever
    // they happened.
    const vmChoices = (): VmChoice[] =>
        settings.vmHosts().map((vm) => ({
            key: vmHostKey({user: vm.user, host: vm.host, port: Number(vm.port) || 22}),
            name: vmHostLabel(vm),
        }));
    // The errands a VM started by itself become rows here (#438, #442), and the
    // rows of those that archived themselves there are archived (#308), on every
    // connect and every read of a merging VM's lanes. Rows first: an errand that
    // started and finished between two reads needs its row before it is archived.
    const selfStarted = new SelfStartedCatchUp({settings, renderer, appVersion: agentVersion, log});
    // Built further down, once the archiver's task service exists.
    let selfArchiveCatchUp: SelfArchiveCatchUp | null = null;
    const catchUpSelfSessions = async (host: VmHost): Promise<void> => {
        const connection = agents.connection(host);
        if (!connection.connected) return;
        await selfStarted.catchUp({
            host,
            home: connection.home,
            agentVersion: connection.agentVersion,
            listSelfStarted: () => connection.listSelfStarted(),
            forgetSelfStarted: (ids) => connection.forgetSelfStarted(ids),
        });
        if (connection.connected) await selfArchiveCatchUp?.catchUp(connection);
    };
    agents.onConnected(
        (connection) =>
            void catchUpSelfSessions({
                user: connection.host.user,
                host: connection.host.host,
                port: Number(connection.host.port) || 22,
            }),
    );
    mergingHost = new MergingHostService({
        local: mergeManager,
        errands: fixErrands,
        page: mergeManagerPage,
        vms: vmChoices,
        link: (key) => {
            const host = parseVmHostKey(key);
            if (!host || !vmChoices().some((vm) => vm.key === key)) return null;
            const connection = agents.connection(host);
            return {
                get connected() {
                    return connection.connected;
                },
                get home() {
                    return connection.home;
                },
                whenConnected: () => connection.whenConnected(),
                retryNow: () => connection.retryNow(),
                runTool: (tool, cwd, args, options) => connection.runTool(tool, cwd, args, options),
                mergeCall: (method, args, timeoutMs) => connection.mergeCall(method, args, timeoutMs),
            };
        },
        onConnected: (listener) => agents.onConnected((connection) => listener(agentHostKey(connection.host))),
        record: {read: () => settings.mergingHost(), write: (record) => settings.setMergingHost(record)},
        remoteRead: (key) => {
            const host = parseVmHostKey(key);
            if (host) void catchUpSelfSessions(host);
        },
        stopSession: (sessionId) => void stopSession({registry, remote, lifecycle, terminals}, sessionId),
        renderer,
        clock,
        timers: pollPacer.timers('merge-manager'),
        log,
    });
    // Focus and the Merge manager's page refresh wherever merging runs: here, or
    // on the VM it follows, reconnecting a link that dropped.
    pollPacer.refreshWith('merge-manager', () => mergingHost.focused());
    mergingHost.onTransitions((transitions) => {
        if (bouncesDock(transitions)) dockAttention.bounceOnce();
        void archiveOnMerge.merged(transitions.merged);
    });

    // The project page (#172): one answer, plans through PlanService's cache.
    // Whether a repository has a merge queue is its lane kind (#434).
    const projectOverview = new ProjectOverviewService({
        plans,
        owners: issueSessions,
        running: () =>
            registry
                .snapshot()
                .filter(([, session]) => !session.exited && !session.isPlainTerminal)
                .map(([sessionId, session]) => ({sessionId, projectPath: session.projectPath})),
        git: workspace,
        worktreeWrites: workspace,
        remotes: git,
        github,
        laneKind: (repository) => mergeManager.laneKind(repository),
        clock,
        agentlessRemote,
    });

    // Ship status: the project page's reads, shared, plus merged PRs and deployments.
    const shipStatus = new ShipStatusService({
        reads: projectOverview,
        owners: issueSessions,
        github,
        releasesTagged: (projectPath) => inboxSettings.releasesTagged(projectPath),
        clock,
    });

    // The merge queue of every running session's repository (#315), page or no
    // page, on the CI watch's cadence.
    const mergeQueueWatch = new MergeQueueWatchService({
        sessions: runningClaudeSessions,
        overview: projectOverview,
        errands: queueErrands,
        renderer,
        timers: pollPacer.timers('merge-queue'),
        clock,
        log,
    });

    // The Bug manager page's Fix (#414): a worktree session per bug, followed through its PR.
    const bugFixService = new BugFixService({
        sessions: sessionCandidates,
        transcripts: routedTranscripts,
        agentlessRemote,
        git: workspace,
        remotes: git,
        inbox,
        bugsnag,
        github,
        mergeQueue: mergeQueueWatch,
        sessionIn: (worktree) =>
            registry
                .snapshot()
                .some(([, session]) => !session.exited && !session.isPlainTerminal && session.projectPath === worktree),
        releasesTagged: (projectPath) => inboxSettings.releasesTagged(projectPath),
        clock,
        timers: pollPacer.timers('bug-fix'),
        log,
    });
    bugFix = bugFixService;

    // The Bug manager page's quick triage (T): a read-only errand session per
    // bug in a detached worktree of its linked project, finishing with `finish_triage`.
    const bugTriageService = new BugTriageService({
        inbox,
        bugsnag,
        git: workspace,
        remotes: git,
        detail: (key) => bugFixService.detail(key),
        sessions: errandSessions,
        archive: archiveTool,
        ids,
        clock,
        log,
    });
    bugTriage = bugTriageService;
    archiveTool.onTurnEnded((sessionIds, archiving, currentId) =>
        bugTriageService.turnEnded(sessionIds, archiving, currentId),
    );
    archiveTool.onTurnEnded((sessionIds, archiving, currentId) =>
        workErrands.turnEnded(sessionIds, archiving, currentId),
    );

    // The workforce (#568). Managers are hired by their own switches, read as
    // they stand: the inbox's set-up managers and any schedule turned on (kept
    // from the scheduler's last change, since reading it scans the files). The
    // new jobs by the `workforce.hired` setting, which nothing writes yet.
    let scheduleOn: boolean | null = null;
    const anyScheduleOn = (): boolean =>
        (scheduleOn ??= schedules.all().some((entry) => entry.settings.enabled && !entry.isNew));
    const workerJobs = new WorkerJobRegistry();
    // Breaks (#570): only once the office shows. Every poll but the Merge
    // manager's stops, no cron time starts, and the view says so; when a break
    // ends the polls and a missed schedule catch up once.
    const workforceBreaks = new BreakService({
        officeShown: () => officeShown(workforce.hired()),
        settings,
        clock,
        timers,
        log,
    });
    const managerSwitches = () => ({...inbox.summary().configured, schedule: anyScheduleOn()});
    // Shares, the workforce cap and the ledger (#569). Read from the hire state
    // directly, as the workforce service is built after it.
    const workforceBudget = new WorkforceBudget({
        ledger: new SqliteWorkerLedger(database.db),
        settings,
        usage,
        clock,
        ids,
        log,
        hired: () => hiredJobs(managerSwitches(), settings.get(WORKFORCE_HIRED_KEY)),
        scheduleWeekCaps: () =>
            schedules
                .all()
                .filter((entry) => entry.settings.enabled && !entry.isNew)
                .map((entry) => entry.settings.weekCap),
        changed: () => workforce.weeksChanged(),
    });
    let reviewerNow: ReviewerNow | null = null;
    // The hires' huddles: a hire asks the ones hired beside it what its work depends on.
    const huddles = new Huddles({
        jobs: workerJobs,
        isHired: (job) => workforce.isHired(job),
        breakNow: () => workforceBreaks.breakNow(),
        changed: () => workforce.huddlesChanged(),
        ids,
        log,
    });
    const workErrandStore = new SqliteWorkErrandStore(database.db);
    const workforce = new WorkforceService({
        store: new SqliteWorkforceStore(database.db),
        settings,
        switches: managerSwitches,
        jobs: workerJobs,
        weekOf: (job) => workforceBudget.week(job),
        archive: (sessionId) => archiveSession(sessionId),
        renderer,
        clock,
        timers,
        ids,
        log,
        breaks: () => workforceBreaks.state(),
        reviewer: () => reviewerNow,
        huddles: () => huddles.recent(),
        work: () => workErrandStore.all(),
    });
    schedules.onChanged(() => {
        scheduleOn = null;
        workforce.managersChanged();
    });
    workforceBreaks.onChanged((state) => {
        pollPacer.breakChanged(state.on, state.reason === 'vacation');
        workforce.breakChanged();
    });
    workforceBreaks.onBreakEnded(() => schedules.catchUp('break'));
    workforce.onChanged(() => workforceBreaks.officeChanged());
    // Workers' looks and drafts (#569): gated, costed, their connectors watched.
    let memoryPrompt: ((worker: JobId) => string) | null = null;
    const workerRuns = new WorkerRuns({
        headless,
        systemPrompt: (worker) => memoryPrompt?.(worker) ?? null,
        budget: workforceBudget,
        workforce,
        lookCwd: paths.homeDir,
        log,
        // Paz's desk looks tasks up in BlaakTasks: the server with the URL in Settings.
        taskList: () => {
            const url = resolveBlaakTasksUrl(settings.global() as Record<string, unknown>);
            const server = url ? mcpServers.nameFor(blaakTasksEndpoint(url)) : null;
            const config = server ? mcpServers.write(server) : null;
            return server && config ? {server, config} : null;
        },
    });
    // Workers' memory (#571), in `workers/` in the data dir. It learns through
    // the workers' look (#569), and every worker run gets its general memory;
    // a job that knows its repository adds that repository's file itself.
    const workerMemory = new WorkerMemory({
        files: new FsWorkerMemoryFiles(fs, fs.join(resolveDataDir(), 'workers')),
        workforce,
        look: workerRuns,
        log,
    });
    workerMemory.start();
    memoryPrompt = (worker) => workerMemory.promptBlock(worker, null);
    // Quick Ask's "ask Patricia …" talks to a hired worker as its desk does, once the office shows.
    askWorker = async (text) => {
        const view = workforce.view();
        if (!view.officeShown) return null;
        const asked = askedWorker(text, view.workers);
        if (!asked) return null;
        const result = await workerMemory.talk(asked.worker, asked.message);
        return {kind: 'answered', text: askedReply(jobSpec(asked.worker).name, result)};
    };
    // Workers' work errands (#569): errand sessions finished with finish_work.
    const workErrands = new WorkErrands({
        store: workErrandStore,
        sessions: errandSessions,
        archive: archiveTool,
        worktrees: headless,
        budget: workforceBudget,
        workforce,
        transcripts,
        ids,
        clock,
        log,
    });

    workErrands.onFinished(() => workforce.workChanged());

    // The new jobs (#575–#578), each only working once hired (#579).
    // Patsy, the Secretary (#577): her calendar looks, drafts and responses go
    // through her runs; she works only once hired, as the loop walks the hired.
    const secretaryJob = new SecretaryJob({
        runs: workerRuns,
        hours: new CalendarWorkingHours({look: workerRuns, worker: 'secretary', clock, log}),
        workforce,
        huddles,
        clock,
        log,
    });
    workerJobs.register(secretaryJob);
    // Pattie · Correspondent (#576): working hours are the default weekdays
    // 09:00–17:00 until the Secretary's calendar read (#577) can give the
    // calendar's own.
    workerJobs.register(
        new CorrespondentJob({
            runs: workerRuns,
            workforce,
            openNotes: () => openNotes(workforce.view()).filter((note) => note.worker === 'correspondent'),
            workingHours: () => DEFAULT_WORKING_HOURS,
            huddles,
            clock,
            log,
        }),
    );

    // The new jobs' looks (#575–#578): one paced timer, nothing on a break.
    const workerLoop = new WorkerLoop({
        workforce,
        jobs: workerJobs,
        breakNow: () => workforceBreaks.breakNow(),
        canLook: async (worker) => 'ok' in (await workforceBudget.canStart(worker, 'look')),
        timers: pollPacer.timers('workers'),
        clock,
        log,
    });
    workforceBreaks.onVacationEnded(() => void workerLoop.startAgain());
    // A vacation from before the restart goes on, before anything looks.
    workforceBreaks.officeChanged();
    workerLoop.start();
    // Patricia · Reviewer (#575): your open PRs and the ones waiting on your
    // review, each read in a scratch worktree of its local checkout.
    const sessionsOn = (repository: string, number: number): IssueSessionCandidate[] =>
        sessionCandidates().filter(
            (session) =>
                workforce.workerOf(session.sessionId) === null &&
                session.pullRequests.some((pr) =>
                    isSamePullRequest(pr, {
                        repository,
                        number,
                        url: `https://github.com/${repository}/pull/${number}`,
                    }),
                ),
        );
    const pullRequestAsks = new PullRequestAsks({
        sessionsOf: (repository, number) =>
            sessionsOn(repository, number)
                .sort((a, b) => a.activeAt - b.activeAt)
                .flatMap(({sessionId, folder}) => (folder && !isVmFolder(folder) ? [{sessionId, folder}] : [])),
        transcripts,
    });
    const reviewScreens = createReviewScreens({
        settingsFile: fs.join(resolveDataDir(), 'review-screens.json'),
        picturesDir: fs.join(resolveDataDir(), 'review-screenshots'),
        compareWorker: path.join(appDir(), 'workers', 'compare-pictures.js'),
        loginEnv: toolEnv,
        log,
    });
    const reviewer = new ReviewerJob({
        github,
        runs: workerRuns,
        ownPullRequests: async () => {
            const read = await notLanded.read();
            return read.failed ? null : read.pullRequests;
        },
        stories: new StoryRuns({
            runs: workerRuns,
            memory: workerMemory,
            huddles,
            git: localWorkspace,
            asks: (repository, number) => pullRequestAsks.of(repository, number),
            screenshots: async (note) => {
                const repoPath = await checkoutOf(note.repository);
                if (!repoPath || !note.baseSha) return [];
                const taken = await reviewScreens.take({
                    repository: note.repository,
                    repoPath,
                    baseSha: note.baseSha,
                    headSha: note.headSha,
                    folder: screenshotFolder(note),
                    // Only a trusted author's PR gets a story, and only a story gets pictures.
                    authorTrusted: true,
                });
                if ('none' in taken) {
                    log.info(`[workforce] no screenshots of ${note.repository}#${note.number}: ${taken.none}`);
                    return [];
                }
                return taken.screenshots;
            },
            log,
        }),
        workforce: {
            isHired: (job) => workforce.isHired(job),
            openNotes: () => openNotes(workforce.view()).filter((note) => note.worker === 'reviewer'),
            latestAbout: (worker, sourceKey) => workforce.latestAbout(worker, sourceKey),
            note: (id) => workforce.note(id),
            putUp: (input) => workforce.putUp(input),
            redrafted: (id, draft, detail) => workforce.redrafted(id, draft, detail),
        },
        projectFor: checkoutOf,
        landed: (repository, number) => {
            const key = landedKey(repository, number);
            const {lanes} = mergingHost?.state() ?? mergeManager.state();
            return lanes.some((lane) => lane.pullRequests.some((pr) => pr.key === key));
        },
        sessionWorking: (repository, number) => {
            const working = new Set(
                registry
                    .snapshot()
                    .filter(([, live]) => !live.exited && !live.isPlainTerminal && live.cliBusy.busy)
                    .map(([sessionId]) => sessionId),
            );
            return sessionsOn(repository, number).some((session) => working.has(session.sessionId));
        },
        canDraft: async () => 'ok' in (await workforceBudget.canStart('reviewer', 'draft')),
        clock,
        log,
    });
    workerJobs.register(reviewer);
    reviewer.onChanged(() => {
        reviewerNow = {
            held: heldLine(reviewer.held()),
            isPreparing: (repository, number) => reviewer.isPreparing(repository, number),
        };
        workforce.reviewerChanged();
    });
    const reviewWorktrees = new ReviewWorktreeSweep({
        workforce,
        checkoutOf,
        git: localWorkspace,
        sessionPaths: () => [
            ...sessionCandidates()
                .filter((session) => workforce.workerOf(session.sessionId) === null)
                .map((session) => session.projectPath),
            ...registry.snapshot().flatMap(([, live]) => (live.exited ? [] : [live.projectPath])),
        ],
        clock,
        log,
    });
    void reviewWorktrees.sweep();
    pollPacer.timers('workers').setInterval(() => void reviewWorktrees.sweep(), REVIEW_WORKTREE_SWEEP_MS);
    // The review page: what the user does with a story she prepared. Only this
    // is handed the review that may approve (`submitUserReview`).
    const reviewPages = new ReviewPageService({
        store: new SqliteReviewStore(database.db),
        github,
        workforce,
        session: new PullRequestSession({
            sessions: sessionCandidates,
            notTheirs: (sessionId) => workforce.workerOf(sessionId) !== null || fixErrands.isErrand(sessionId),
            prompter,
            launcher,
            optionsFor: (projectPath) => defaultSessionOptions(settings.effective(projectPath)),
            worktrees: new BranchWorktrees({
                sessions: sessionCandidates,
                transcripts: routedTranscripts,
                git: workspace,
                agentlessRemote,
            }),
            checkoutOf,
            git: workspace,
            github,
            exists: (target) => fs.exists(target),
            agentlessRemote,
            renderer,
            ids,
            timers,
            log,
        }),
        merging: mergingHost,
        runs: workerRuns,
        memory: workerMemory,
        checkoutOf,
        git: workspace,
        exists: (target) => fs.exists(target),
        screenshots: new FsReviewScreenshots(fs.join(resolveDataDir(), 'review-screenshots')),
        prepare: (noteId, options) => reviewer.prepare(noteId, options),
        prepareEnded: (repository, number) => reviewer.finished(repository, number),
        clock,
        log,
    });
    mergingHost.onTransitions((transitions) => reviewPages.closed(transitions.merged));
    void reviewPages.sweepClosed();

    // BlaakTasks (#248): built only while a URL is set, and again when it changes.
    // Starting from a task routes with its own Ask Patch, never cancelling the
    // empty screen's request; the writes read a PR's state as the CI watch heard it.
    const taskLinkStore = new SqliteTaskLinkStore(database.db);
    const tasks = new TasksService({
        url: () => resolveBlaakTasksUrl(settings.global() as Record<string, unknown>),
        build: (url) => {
            const blaakTasks = new McpBlaakTasks({url: () => url, mcpServers, log});
            const links = new TaskLinkService({store: taskLinkStore, sessions: sessionCandidates, clock});
            const starts = new TaskSessionService({
                sessions: sessionCandidates,
                transcripts: routedTranscripts,
                agentlessRemote,
                git: workspace,
                repoOf: (taskId) => links.repoOf(taskId),
                candidates: () => routeCandidates(projects.list(false)),
                router: new AskRouteService({cli: claudeCaller, timers, log, call: ASK_PATCH_CALL}),
            });
            const writes = new TaskWritesService({
                tasks: blaakTasks,
                links,
                pullRequests: (sessionId) => repository.getCachedSession(sessionId)?.pullRequests ?? [],
                pullRequestState: (url) => prWatch.stateOf(url) ?? null,
                log,
            });
            return {tasks: blaakTasks, links, starts, writes};
        },
        renderer,
        sessionsIn: (folder) =>
            registry
                .snapshot()
                // Local sessions, and VM sessions by their VM transcript folder (#276 stage 5).
                .filter(
                    ([, session]) =>
                        !session.exited &&
                        !session.isPlainTerminal &&
                        (!isRemoteProjectPath(session.projectPath) || isAgentPty(session.pty)),
                )
                .filter(
                    ([sessionId, session]) =>
                        (isAgentPty(session.pty)
                            ? locateVmSession(vmLocation, sessionId)?.folder
                            : (session.projectFolder ?? encodeProjectPath(session.projectPath))) === folder,
                )
                .map(([sessionId, session]) => ({sessionId, projectPath: session.projectPath})),
        transcript: (folder, sessionId) =>
            isVmFolder(folder)
                ? vmTranscripts.tail(sessionId, TASK_SCAN_BYTES)
                : transcripts.readTail(folder, sessionId, TASK_SCAN_BYTES).split('\n'),
        modifiedAt: (folder, sessionId) => {
            if (!isVmFolder(folder)) return transcripts.sessionMtimeMs(folder, sessionId);
            const at = Date.parse(vmTranscripts.get(sessionId)?.modified ?? '');
            return Number.isNaN(at) ? null : at;
        },
        pullRequests: (sessionId) => repository.getCachedSession(sessionId)?.pullRequests ?? [],
        archived: (sessionId) => Boolean(repository.getAllMeta().get(sessionId)?.archived),
        sessionProject: (sessionId) => locateSession(sessionId)?.projectPath ?? null,
        repoRoot: async (projectPath) => (await workspace.mainCheckout(projectPath)) ?? projectPath,
        clock,
        timers: pollPacer.timers('tasks'),
        log,
    });

    // Paz, the Task runner (#578): proposes chores from the task list in known
    // local projects; Yes starts his work errand. Only looks once hired.
    workerJobs.register(
        new RunnerJob({
            tasks: {
                list: (query) => tasks.list(query),
                get: (taskId) => tasks.get(taskId),
                started: (taskId) => tasks.taskSessions(taskId).sessions.length > 0,
                repoOf: (taskId) => tasks.services()?.links.repoOf(taskId) ?? null,
                sessionStarted: (taskId, sessionId, projectPath) =>
                    tasks.sessionStarted(taskId, sessionId, projectPath),
            },
            projects: () => routeCandidates(projects.list(false)),
            runs: workerRuns,
            errands: workErrands,
            workforce,
            huddles,
            clock,
            log,
        }),
    );

    // Scheduled runs archive themselves once read (the Schedule manager): the
    // same archive as the sidebar's. Hoisted, since the scheduler is built
    // before the worktree cleanup and the tasks it ends with.
    function archiveSession(sessionId: string): void {
        sessionArchiver({registry, remote, lifecycle, terminals, repository, renderer, worktreeCleanup, tasks}).archive(
            sessionId,
        );
    }

    // The session tray's links (#340): kept here, asked again behind each answer.
    const sessionLinks = new SessionLinksService({
        locate: locateSession,
        // Both copies: a session handed off to a VM keeps its Mac transcript, PRs
        // opened before the move, and any opened since are only in the VM's.
        pullRequests: (sessionId) =>
            mergePullRequests(
                repository.getCachedSession(sessionId)?.pullRequests ?? [],
                vmTranscripts.pullRequests(sessionId),
            ),
        transcripts: routedTranscripts,
        remotes: git,
        github,
        watchedStatus: (url) => prWatch.statusOf(url),
        tasks,
        bug: (projectPath) => bugFixService.fixLink(projectPath),
        agentlessRemote,
        clock,
        log,
    });

    // A merge drops what main keeps of the repository's PRs, issues and plans,
    // and every view showing them asks again now, not on its next poll.
    mergingHost.onTransitions(
        refreshAfterMerge({
            overview: projectOverview,
            plans,
            links: sessionLinks,
            pollNow: [() => prWatch.poll(), () => issueManager.follow(), () => bugFixService.follow()],
            renderer,
        }),
    );

    // Every write the CLI makes to a transcript arrives here: re-index the folder,
    // check whether a session forked, and refresh the sidebar once per burst.
    const projectsWatcher = new ProjectsWatcher({
        fs,
        timers,
        log,
        projectsDir: paths.projectsDir,
        onFoldersChanged: (folders) => {
            for (const folder of folders) {
                if (transcripts.folderExists(folder)) {
                    transitions.detect(folder);
                    sessionIndex.refreshFolder(folder);
                    sessionWork.transcriptsChanged(folder);
                    // After the index, so the PRs it just read go on the session's task.
                    void tasks.transcriptsChanged(folder);
                } else {
                    sessionIndex.forgetFolder(folder);
                }
            }
            renderer.projectsChanged();
        },
    });

    // ── Phone access (#194) ──
    // The e2e suite listens on loopback, keeps its key out of the Keychain and
    // never advertises: a run must not put a service on the developer's Wi-Fi.
    const e2e = process.env.SWITCHBOARD_E2E === '1';
    const phoneAdvertiser: ServiceAdvertiser = e2e
        ? loopbackAdvertiser()
        : new DnsSdAdvertiser({log, localName: bonjourHostName});
    const phone = buildPhoneAccess({
        identity: new OpensslIdentityStore({
            directory: path.join(app.getPath('userData'), 'phone-access'),
            encryption: e2e ? plainEncryption : keychainEncryption,
        }),
        devices: whileOpen(new SqliteDeviceRegistry(database.db), () => database.db.open),
        advertiser: phoneAdvertiser,
        ...(e2e ? {addresses: () => ['127.0.0.1']} : {}),
        registry,
        running: lifecycle,
        projects,
        questions,
        grill,
        // Its own instance per phone (#194): a phone's request never cancels the Mac's.
        router: () => new AskRouteService({cli: claudeCaller, timers, log, call: ASK_PATCH_CALL}),
        launcher,
        archiver: sessionArchiver({
            registry,
            remote,
            lifecycle,
            terminals,
            repository,
            renderer,
            worktreeCleanup,
            tasks,
        }),
        // Snooze from a phone writes the row as the sidebar's moon does.
        snoozer: {snooze: (sessionId, until) => repository.setSnoozedUntil(sessionId, until)},
        settings,
        // Which sessions are errands, so the phones keep them apart (#432).
        errands: {mergeManager: () => mergeManager.state(), queue: () => queueErrands.errands()},
        // Land it from a phone (#436): the session's PRs as the tray reads them, through the Merging host.
        landing: {
            pullRequests: async (sessionId) =>
                (await sessionLinks.links(sessionId)).filter((link): link is LinkedPr => link.kind === 'pr'),
            state: () => mergingHost?.state() ?? mergeManager.state(),
            land: (repository, number) =>
                mergingHost
                    ? mergingHost.land(repository, number)
                    : Promise.resolve({ok: false, reason: 'the Merge manager is not running yet'}),
            unland: (repository, number) =>
                mergingHost
                    ? mergingHost.unland(repository, number)
                    : Promise.resolve({ok: false, reason: 'the Merge manager is not running yet'}),
        },
        renderer,
        // Hold-to-talk: Whisper's model is fetched into user data on first use.
        voice: {
            transcriber: new WhisperCliTranscriber({log}),
            model: new WhisperModelStore({directory: path.join(app.getPath('userData'), 'voice'), log}),
            cli: claudeCaller,
        },
        battery: e2e ? {read: async () => null} : new PmsetBatteryGauge(),
        transcripts,
        // The Plans tab: plans through the Plan tab's cache, worktrees as its Start session makes them.
        plans,
        issueSessions,
        pinnedPlans: repository,
        ids,
        clock,
        timers,
        log,
        randomBytes: (length) => randomBytes(length),
        macName: computerName(),
        appVersion: app.getVersion(),
    });
    phoneSessions = phone.sessions;
    // Loopback never changes, so the e2e suite has nothing to watch.
    const lanWatcher = new LanWatcher({
        timers,
        ...(e2e ? {addresses: () => ['127.0.0.1']} : {}),
        onChange: () => {
            log.info('[phone] the LAN addresses changed; updating the listener');
            phone.access.restart().catch((err: Error) => log.error('[phone] restart failed:', err.message));
        },
    });

    // A VM session's transcript changed: its task detection runs, as a local one's
    // does on the projects watcher (#276 stage 5).
    agents.onConnected((connection) =>
        connection.onMessage((message) => {
            if (message.type !== 'transcripts-changed') return;
            for (const sessionId of message.sessionIds) {
                const folder = locateVmSession(vmLocation, sessionId)?.folder;
                if (folder) void tasks.transcriptsChanged(folder);
            }
        }),
    );
    // VM sessions that archived themselves on the VM (#308, #442): their rows are
    // archived as the archive tool would have, minus the stop (see catchUpSelfSessions).
    selfArchiveCatchUp = new SelfArchiveCatchUp({
        appVersion: agentVersion,
        remoteProjects: () => settings.remoteProjects(),
        archiver: sessionArchiver({
            registry,
            remote,
            lifecycle,
            terminals,
            repository,
            renderer,
            worktreeCleanup,
            tasks,
        }),
        log,
    });
    // Files dropped on a VM session's terminal go up to its VM (#276 stage 5).
    const droppedFiles = new DroppedFilesService({
        registry,
        agents,
        files: {
            stat: (file) => {
                const stat = nodeFs.statSync(file, {throwIfNoEntry: false});
                return stat ? {isFile: stat.isFile(), size: stat.size} : null;
            },
            read: (file) => nodeFs.readFileSync(file),
            basename: (file) => path.basename(file),
        },
        sha256: (bytes) => createHash('sha256').update(bytes).digest('hex'),
        log,
    });

    const container: Container = {
        log,
        githubHeldUntil: () => github.budgetHeldUntil(),
        paths,
        settings,
        repository,
        searchIndex,
        transcripts,
        fs,
        registry,
        terminals,
        agents,
        agentHosts,
        projectHandoff,
        sessionHandoff,
        sessionBringBack,
        vmTranscripts,
        vmSchedules,
        droppedFiles,
        vmRegistry,
        shells,
        lifecycle,
        remote,
        launcher,
        hostSessionPrompt,
        sessionRestore,
        transitions,
        questions,
        grill,
        questionHook,
        touchIdWatch,
        headsUpWindow: () => headsUpWindow,
        sessionIndex,
        projects,
        projectFolders,
        usage,
        schedules,
        scheduleRuns,
        scheduleManager,
        weather,
        inboxSettings,
        updates,
        sessionWork,
        pullRequestPages,
        workPages,
        sessionLinks,
        sessionStats,
        workspace: workspaceActions,
        prWatch,
        review,
        issueSessions,
        queueErrands,
        ciJobQueue,
        worktreeCleanup,
        plans,
        projectOverview,
        shipStatus,
        mergeQueueWatch,
        mergeManager,
        fixErrands,
        mergeManagerPage,
        notLanded,
        mergingHost,
        pollPacer,
        askRoute,
        quickAskHotkey,
        quickAskPanel,
        quickAsk,
        mcpServers,
        tasks,
        bugsnag,
        inbox,
        issueManager,
        bugFix: bugFixService,
        bugTriage: bugTriageService,
        workforce,
        reviewPages,
        reviewScreens,
        workerMemory,
        workerJobs,
        workforceBreaks,
        workerLook: workerRuns,
        workerRuns,
        workforceBudget,
        workErrands,
        workerLoop,
        reviewer,
        quickAskWindow: () => quickAskWindow,
        prepareQuickAsk: () => {
            prepareQuickAsk();
        },
        phoneAccess: phone.access,
        phoneSessions: phone.sessions,
        phoneAdvertiser,
        lanWatcher,
        renderer,
        windowRenderer,
        dialogs,
        windowDrag,
        dockAttention,
        system,
        appearance,
        appIcon,
        sleep,
        git,
        projectsWatcher,
        setWindow: (next) => {
            // A closed window's task surfaces watch nothing any more.
            if (next !== window) tasks.unwatchAll();
            window = next;
        },
        getWindow,
        setWindowOpener: (open) => {
            openWindow = open;
        },
        close: () => {
            projectsWatcher.stop();
            prWatch.stop();
            mergeQueueWatch.stop();
            mergeManager.stop();
            mergingHost?.stop();
            inbox.stop();
            issueManager.stop();
            bugFixService.stop();
            sessionWork.closeAll();
            pullRequestPages.closeAll();
            claudeCaller.close();
            // A capture cut short by quitting never reaches its `finally`.
            mcpServers.removeAll();
            database.close();
        },
    };
    forgetRemote = (projectPath) => forgetRemoteProject(container, projectPath);
    return container;
}

/**
 * The e2e suite's stand-in for ⌥Space, reachable from a test as
 * `globalThis.__switchboardTestHooks.quickAsk`: the real `globalShortcut` would
 * take the key from the developer's own Mac, and Playwright cannot press it.
 * It also tells whether the pop-up is showing, and whether it lets a click
 * through to the window underneath, which a hidden window cannot show.
 */
function e2eHotkey(window: () => QuickAskWindow | null): GlobalHotkey {
    const hotkey = new E2eGlobalHotkey();
    (globalThis as typeof globalThis & {__switchboardTestHooks?: unknown}).__switchboardTestHooks = {
        quickAsk: {
            press: () => hotkey.press(QUICK_ASK_ACCELERATOR),
            refuse: (refusing: boolean) => {
                hotkey.refusing = refusing;
            },
            visible: () => window()?.visible ?? false,
            passingThrough: () => window()?.passingThrough ?? true,
        },
    };
    return hotkey;
}

/**
 * The Mac's Phone access key at rest: Electron safeStorage, which on macOS is
 * a key in the login Keychain. Checked per call, since it is only usable once
 * the app is ready and the identity is first read well after that.
 */
const keychainEncryption: Encryption = {
    encrypt: (text) => {
        requireSafeStorage();
        return safeStorage.encryptString(text);
    },
    decrypt: (data) => {
        requireSafeStorage();
        return safeStorage.decryptString(data);
    },
};

function requireSafeStorage(): void {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('the Keychain cannot encrypt it on this Mac');
}

/** The e2e suite's stand-in: its keys are throwaways in a fixture directory, and a Keychain prompt would hang the run. */
const plainEncryption: Encryption = {
    encrypt: (text) => Buffer.from(text, 'utf8'),
    decrypt: (data) => data.toString('utf8'),
};

/**
 * The device table, read as empty once quitting has closed the database: a
 * phone's connection that only finishes closing after that must not throw.
 */
function whileOpen(devices: DeviceRegistry, open: () => boolean): DeviceRegistry {
    return {
        list: () => (open() ? devices.list() : []),
        findByFingerprint: (fingerprint) => (open() ? devices.findByFingerprint(fingerprint) : null),
        add: (device) => devices.add(device),
        remove: (id) => devices.remove(id),
        touch: (id, at) => {
            if (open()) devices.touch(id, at);
        },
        clear: () => devices.clear(),
    };
}

/** The e2e suite's advertiser: says where it would advertise, and doesn't. */
function loopbackAdvertiser(): ServiceAdvertiser {
    return {
        advertise: (name, port) => log.info(`[phone] (e2e) not advertising "${name}" on port ${port}`),
        withdraw: () => {},
        hostName: () => '127.0.0.1',
    };
}

/** Where the packaged app keeps its data, isolated per instance when asked. */
export function isolateUserDataIfRequested(): void {
    // SWITCHBOARD_DATA_DIR isolates a dev/test instance from the installed app:
    // the database goes under it, and pointing userData there gives the instance
    // its own single-instance lock, so both can run side by side.
    if (!process.env.SWITCHBOARD_DATA_DIR) return;
    app.setPath('userData', path.resolve(process.env.SWITCHBOARD_DATA_DIR, 'electron'));
}
