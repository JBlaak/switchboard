/**
 * The renderer's whole state, and the one reducer over it.
 *
 * Each slice owns its own rules; this only hands every event to each of them
 * and keeps the old state object when none of them changed, so an event that
 * concerns nobody notifies nobody.
 *
 * The one exception is a re-key, which every slice keyed by session id has to
 * follow at once (see `rekeyState`).
 */
import {agentHostReducer, initialAgentHostState} from './agent-host-slice';
import {initialVmsState, vmsReducer} from './vms-slice';
import {handoffReducer, initialHandoffState} from './handoff-slice';
import {initialSessionHandoffState, rekeySessionHandoff, sessionHandoffReducer} from './session-handoff-slice';
import {initialSessionBringBackState, rekeySessionBringBack, sessionBringBackReducer} from './session-bring-back-slice';
import type {SessionBringBackState} from './session-bring-back-slice';
import {activityReducer, initialActivityState, rekeyActivity} from './activity-slice';
import {archiveUndoReducer, initialArchiveUndoState, rekeyArchiveUndo} from './archive-undo-slice';
import {dropUploadReducer, initialDropUploadState} from './drop-upload-slice';
import {initialPagesState, pagesReducer, rekeyPages} from './pages-slice';
import {initialMergeQueueState, mergeQueueReducer, rekeyMergeQueue} from './merge-queue-slice';
import {inboxReducer, initialInboxState} from './inbox-slice';
import {initialIssueManagerState, issueManagerReducer} from './issue-manager-slice';
import {initialMergeManagerState, mergeManagerReducer, rekeyMergeManager} from './merge-manager-slice';
import {initialScheduleManagerState, scheduleManagerReducer} from './schedule-manager-slice';
import {initialWorkforceState, rekeyWorkforce, workforceReducer} from './workforce-slice';
import type {WorkforceState} from './workforce-slice';
import {initialReviewState, reviewReducer} from './review-slice';
import type {ReviewSliceState} from './review-slice';
import type {ScheduleManagerSliceState} from './schedule-manager-slice';
import {initialScheduleCreateState, scheduleCreateReducer} from './schedule-create-slice';
import type {ScheduleCreateState} from './schedule-create-slice';
import {bugPageReducer, initialBugPageState} from './bug-page-slice';
import {githubReducer, initialGithubState} from './github-slice';
import {initialSessionTrayState, rekeySessionTray, sessionTrayReducer} from './session-tray-slice';
import {askReducer, initialAskState} from './ask-slice';
import {answersReducer, followPending, initialAnswersState} from './answers-slice';
import {grillReducer, initialGrillState, rekeyGrill} from './grill-slice';
import {ciStatusReducer, initialCiStatusState, rekeyCiStatus} from './ci-status-slice';
import {dialogReducer, initialDialogState} from './dialog-slice';
import {initialKeysState, keysReducer, rekeyKeys} from './keys-slice';
import {initialQuestionsState, questionsReducer, rekeyQuestions} from './questions-slice';
import {initialRemoteState, rekeyRemote, remoteReducer} from './remote-slice';
import {initialSessionListState, sessionListReducer} from './session-list-slice';
import {initialSessionWorkState, rekeySessionWork, sessionWorkReducer} from './session-work-slice';
import {initialPlanState, planReducer, rekeyPlan} from './plan-slice';
import {highlightedSession, initialMainAreaState, mainAreaReducer, rekeyMainArea} from './main-area-slice';
import {initialProjectPageState, projectPageReducer} from './project-page-slice';
import {initialShipStatusState, shipStatusReducer} from './ship-status-slice';
import type {ShipStatusState} from './ship-status-slice';
import {initialTasksState, tasksReducer} from './tasks-slice';
import {initialPhoneAccessState, phoneAccessReducer, rekeyPhoneAccess} from './phone-access-slice';
import {initialSettingsState, settingsReducer} from './settings-slice';
import {initialSessionTaskState, rekeySessionTask, sessionTaskReducer} from './session-task-slice';
import {initialStatusState, statusReducer} from './status-slice';
import {initialToolbarState, toolbarReducer} from './toolbar-slice';
import {initialUpdateState, updateReducer} from './update-slice';
import {initialTerminalState, rekeyTerminal, terminalReducer} from './terminal-slice';
import {initialUsageState, usageReducer} from './usage-slice';
import {initialViewState, rekeyView, viewReducer} from './view-slice';
import type {ActivityState} from './activity-slice';
import type {AnswersState} from './answers-slice';
import type {GrillState} from './grill-slice';
import type {AgentHostState} from './agent-host-slice';
import type {VmsState} from './vms-slice';
import type {HandoffState} from './handoff-slice';
import type {SessionHandoffState} from './session-handoff-slice';
import type {DropUploadState} from './drop-upload-slice';
import type {PagesState} from './pages-slice';
import type {MergeQueueState} from './merge-queue-slice';
import type {InboxSliceState} from './inbox-slice';
import type {IssueManagerState} from './issue-manager-slice';
import type {MergeManagerSliceState} from './merge-manager-slice';
import type {BugPageState} from './bug-page-slice';
import type {GithubState} from './github-slice';
import type {SessionTrayState} from './session-tray-slice';
import type {ArchiveUndoState} from './archive-undo-slice';
import type {AskState} from './ask-slice';
import type {CiStatusState} from './ci-status-slice';
import type {DialogState} from './dialog-slice';
import type {RendererEvent} from './events';
import type {KeysState} from './keys-slice';
import type {QuestionsState} from './questions-slice';
import type {RemoteState} from './remote-slice';
import type {SessionListState} from './session-list-slice';
import type {SessionWorkState} from './session-work-slice';
import type {PlanState} from './plan-slice';
import type {MainAreaState} from './main-area-slice';
import type {ProjectPageState} from './project-page-slice';
import type {TasksState} from './tasks-slice';
import type {PhoneAccessSliceState} from './phone-access-slice';
import type {SettingsState} from './settings-slice';
import type {SessionTaskState} from './session-task-slice';
import type {StatusState} from './status-slice';
import type {ToolbarState} from './toolbar-slice';
import type {UpdateState} from './update-slice';
import type {TerminalState} from './terminal-slice';
import type {UsageState} from './usage-slice';
import type {ViewState} from './view-slice';

export interface RendererState {
    readonly view: ViewState;
    readonly activity: ActivityState;
    readonly questions: QuestionsState;
    readonly answers: AnswersState;
    readonly grill: GrillState;
    readonly remote: RemoteState;
    readonly usage: UsageState;
    readonly toolbar: ToolbarState;
    readonly dialog: DialogState;
    readonly settings: SettingsState;
    readonly keys: KeysState;
    readonly status: StatusState;
    readonly update: UpdateState;
    readonly sessionList: SessionListState;
    readonly terminal: TerminalState;
    readonly sessionWork: SessionWorkState;
    readonly plan: PlanState;
    readonly mainArea: MainAreaState;
    readonly projectPage: ProjectPageState;
    readonly tasks: TasksState;
    readonly ciStatus: CiStatusState;
    readonly ask: AskState;
    readonly phoneAccess: PhoneAccessSliceState;
    readonly sessionTask: SessionTaskState;
    readonly archiveUndo: ArchiveUndoState;
    readonly agentHost: AgentHostState;
    readonly vms: VmsState;
    readonly handoff: HandoffState;
    readonly sessionHandoff: SessionHandoffState;
    readonly sessionBringBack: SessionBringBackState;
    readonly dropUpload: DropUploadState;
    readonly pages: PagesState;
    readonly mergeQueue: MergeQueueState;
    readonly sessionTray: SessionTrayState;
    readonly inbox: InboxSliceState;
    readonly issueManager: IssueManagerState;
    readonly mergeManager: MergeManagerSliceState;
    readonly scheduleManager: ScheduleManagerSliceState;
    /** The create-a-schedule dialog: its step, sentence, draft and save. */
    readonly scheduleCreate: ScheduleCreateState;
    /** The Bug manager page (#414): its items, tab, filter, cursor and Bugsnag reads. */
    readonly bugPage: BugPageState;
    /** GitHub's GraphQL budget: until when expensive reads are held back, for the freshness lines. */
    readonly github: GithubState;
    /** A project's Ship status page: main's answer, its switch, Hide shipped, the unfolded features and the cursor. */
    readonly shipStatus: ShipStatusState;
    /** The workforce (#568): hired workers, notes, Done today, the office, the workers' sessions. */
    readonly workforce: WorkforceState;
    /** The review page: each story's page, what was typed for it, and the acts under their Undo. */
    readonly review: ReviewSliceState;
}

export function initialRendererState(activeSessionId: string | null = null): RendererState {
    return {
        view: initialViewState(activeSessionId),
        activity: initialActivityState,
        questions: initialQuestionsState,
        answers: initialAnswersState,
        grill: initialGrillState,
        remote: initialRemoteState,
        usage: initialUsageState,
        toolbar: initialToolbarState,
        dialog: initialDialogState,
        settings: initialSettingsState,
        keys: initialKeysState,
        status: initialStatusState,
        update: initialUpdateState,
        sessionList: initialSessionListState,
        terminal: initialTerminalState,
        sessionWork: initialSessionWorkState,
        plan: initialPlanState,
        mainArea: initialMainAreaState,
        projectPage: initialProjectPageState,
        tasks: initialTasksState,
        ciStatus: initialCiStatusState,
        ask: initialAskState,
        phoneAccess: initialPhoneAccessState,
        sessionTask: initialSessionTaskState,
        archiveUndo: initialArchiveUndoState,
        agentHost: initialAgentHostState,
        vms: initialVmsState,
        handoff: initialHandoffState,
        sessionHandoff: initialSessionHandoffState,
        sessionBringBack: initialSessionBringBackState,
        dropUpload: initialDropUploadState,
        pages: initialPagesState,
        mergeQueue: initialMergeQueueState,
        sessionTray: initialSessionTrayState,
        inbox: initialInboxState,
        issueManager: initialIssueManagerState,
        mergeManager: initialMergeManagerState,
        scheduleManager: initialScheduleManagerState,
        scheduleCreate: initialScheduleCreateState,
        bugPage: initialBugPageState,
        github: initialGithubState,
        shipStatus: initialShipStatusState,
        workforce: initialWorkforceState,
        review: initialReviewState,
    };
}

export function rootReducer(state: RendererState, event: RendererEvent): RendererState {
    if (event.type === 'sessionForked') return rekeyState(state, event.oldId, event.newId);

    const view = viewReducer(state.view, event);
    // The session on screen *when the event arrived*: none of the activity
    // events move it. Not the active session: one covered by a project or the
    // settings is not being looked at.
    const activity = activityReducer(state.activity, event, highlightedSession(state.mainArea));
    const questions = questionsReducer(state.questions, event);
    // The sets as this event left them, so an entry comes and goes with its set.
    const answers = answersReducer(state.answers, event, questions);
    const grill = grillReducer(state.grill, event);
    const remote = remoteReducer(state.remote, event);
    const usage = usageReducer(state.usage, event);
    const keys = keysReducer(state.keys, event);
    const status = statusReducer(state.status, event);
    const update = updateReducer(state.update, event);
    const settings = settingsReducer(state.settings, event);
    const dialog = dialogReducer(state.dialog, event);
    const toolbar = toolbarReducer(state.toolbar, event);
    const sessionList = sessionListReducer(state.sessionList, event);
    const terminal = terminalReducer(state.terminal, event);
    const sessionWork = sessionWorkReducer(state.sessionWork, event);
    const plan = planReducer(state.plan, event);
    // Closing a page goes back to the active session as this event left it.
    const mainArea = mainAreaReducer(state.mainArea, event, view.activeSessionId);
    const projectPage = projectPageReducer(state.projectPage, event);
    const tasks = tasksReducer(state.tasks, event);
    const ciStatus = ciStatusReducer(state.ciStatus, event);
    const ask = askReducer(state.ask, event);
    const phoneAccess = phoneAccessReducer(state.phoneAccess, event);
    // Link task… follows the BlaakTasks switch as this event left it.
    const sessionTask = sessionTaskReducer(state.sessionTask, event, tasks.enabled);
    const archiveUndo = archiveUndoReducer(state.archiveUndo, event);
    const agentHost = agentHostReducer(state.agentHost, event);
    const vms = vmsReducer(state.vms, event);
    const handoff = handoffReducer(state.handoff, event);
    const sessionHandoff = sessionHandoffReducer(state.sessionHandoff, event);
    const sessionBringBack = sessionBringBackReducer(state.sessionBringBack, event);
    const dropUpload = dropUploadReducer(state.dropUpload, event);
    const pages = pagesReducer(state.pages, event);
    const mergeQueue = mergeQueueReducer(state.mergeQueue, event);
    const sessionTray = sessionTrayReducer(state.sessionTray, event);
    const inbox = inboxReducer(state.inbox, event);
    const issueManager = issueManagerReducer(state.issueManager, event);
    const mergeManager = mergeManagerReducer(state.mergeManager, event);
    const scheduleManager = scheduleManagerReducer(state.scheduleManager, event);
    const scheduleCreate = scheduleCreateReducer(state.scheduleCreate, event);
    const bugPage = bugPageReducer(state.bugPage, event);
    const github = githubReducer(state.github, event);
    const shipStatus = shipStatusReducer(state.shipStatus, event);
    const workforce = workforceReducer(state.workforce, event);
    const review = reviewReducer(state.review, event);

    return settle(state, {
        view,
        activity,
        questions,
        answers,
        grill,
        remote,
        usage,
        keys,
        status,
        update,
        settings,
        dialog,
        toolbar,
        terminal,
        sessionList,
        sessionWork,
        plan,
        mainArea,
        projectPage,
        tasks,
        ciStatus,
        ask,
        phoneAccess,
        sessionTask,
        archiveUndo,
        agentHost,
        vms,
        handoff,
        sessionHandoff,
        sessionBringBack,
        dropUpload,
        pages,
        mergeQueue,
        sessionTray,
        inbox,
        issueManager,
        mergeManager,
        scheduleManager,
        scheduleCreate,
        bugPage,
        github,
        shipStatus,
        workforce,
        review,
    });
}

/**
 * A fork or an accepted plan gave a running session a new id.
 *
 * Every slice keyed by session id moves in this one pass, so no subscriber
 * can ever see a state where some of them have moved and some have not, and
 * nothing is left behind under the old id. A slice added later that keys by
 * session id belongs here too. (Usage is per account, not per session.)
 *
 * The registries outside the store — the open terminals, the shared rows, the
 * write buffers — follow in `app/rekey-registries`, run by the IPC
 * follow-up for this same event.
 */
export function rekeyState(state: RendererState, oldId: string, newId: string): RendererState {
    if (oldId === newId) return state;
    const questions = rekeyQuestions(state.questions, oldId, newId);
    return settle(state, {
        view: rekeyView(state.view, oldId, newId),
        activity: rekeyActivity(state.activity, oldId, newId),
        questions,
        // Keyed by tool-use id, so nothing moves; a set the re-key dropped loses its entry.
        answers: followPending(state.answers, questions),
        // The open round, the card's working state and the answers in flight move with the session.
        grill: rekeyGrill(state.grill, oldId, newId),
        remote: rekeyRemote(state.remote, oldId, newId),
        usage: state.usage,
        keys: rekeyKeys(state.keys, oldId, newId),
        status: state.status,
        update: state.update,
        settings: state.settings,
        dialog: state.dialog,
        toolbar: state.toolbar,
        terminal: rekeyTerminal(state.terminal, oldId, newId),
        // Keyed by element ids, which a re-key leaves alone (see `session-list-slice`).
        sessionList: state.sessionList,
        sessionWork: rekeySessionWork(state.sessionWork, oldId, newId),
        plan: rekeyPlan(state.plan, oldId, newId),
        // The session on screen keeps the main area under its new id.
        mainArea: rekeyMainArea(state.mainArea, oldId, newId),
        // Keyed by project path and row ids, which a re-key leaves alone.
        projectPage: state.projectPage,
        // Keyed by task id; a detail's sessions are asked again as it opens.
        tasks: state.tasks,
        ciStatus: rekeyCiStatus(state.ciStatus, oldId, newId),
        // The box on the empty screen belongs to no session.
        ask: state.ask,
        // A re-keyed session stays on the phone it was on.
        phoneAccess: rekeyPhoneAccess(state.phoneAccess, oldId, newId),
        // A re-keyed session keeps its task.
        sessionTask: rekeySessionTask(state.sessionTask, oldId, newId),
        // An archive taken back brings the session back under its new id.
        archiveUndo: rekeyArchiveUndo(state.archiveUndo, oldId, newId),
        // Keyed by project path and VM key, which a re-key leaves alone.
        agentHost: state.agentHost,
        // Names no session.
        vms: state.vms,
        // Keyed by project path, which a re-key leaves alone.
        handoff: state.handoff,
        // A session handed off keeps its hand-off under its new id.
        sessionHandoff: rekeySessionHandoff(state.sessionHandoff, oldId, newId),
        sessionBringBack: rekeySessionBringBack(state.sessionBringBack, oldId, newId),
        // Names no session: the note is for whichever terminal the files were dropped on.
        dropUpload: state.dropUpload,
        // A page stays with its session under the new id.
        pages: rekeyPages(state.pages, oldId, newId),
        // An errand's session stays the errand's under its new id.
        mergeQueue: rekeyMergeQueue(state.mergeQueue, oldId, newId),
        // The stats on screen stay the session's under its new id.
        sessionTray: rekeySessionTray(state.sessionTray, oldId, newId),
        // Counts, naming no session.
        inbox: state.inbox,
        // Inbox items, naming no session.
        issueManager: state.issueManager,
        // Lanes of PRs, and each session's PRs for Land it.
        mergeManager: rekeyMergeManager(state.mergeManager, oldId, newId),
        scheduleManager: state.scheduleManager,
        // The session a draft is asked for goes with the request made under its old id.
        scheduleCreate: state.scheduleCreate,
        // Keyed by inbox key; a Fix session is found by its worktree.
        bugPage: state.bugPage,
        // Names no session.
        github: state.github,
        // Keyed by project path and GitHub keys, which a re-key leaves alone.
        shipStatus: state.shipStatus,
        // A worker's session stays the worker's, out of the list, under its new id.
        workforce: rekeyWorkforce(state.workforce, oldId, newId),
        // Keyed by note id.
        review: state.review,
    });
}

/** `state` itself when no slice changed, so nobody is told about nothing. */
function settle(state: RendererState, next: RendererState): RendererState {
    for (const key of Object.keys(next) as (keyof RendererState)[]) {
        if (next[key] !== state[key]) return next;
    }
    return state;
}
