/**
 * What the renderer does after the main process pushed something.
 *
 * The pushes arrive through the bridge (`ipc-bridge`) and the reducers record
 * what they change; what is left here is the follow-up that state alone does
 * not cover — re-keying the registries outside the store, laying the list out
 * again when a row changed section, the scrollback banners, a debounced
 * re-fetch. Each handler is a store subscriber for one event, so it runs with
 * the state already updated and the state from before it in hand.
 *
 * Subscribers rather than functions the bridge calls, so the bridge stays a
 * plain event source and a React surface can replace any one of these by
 * subscribing for itself. Installed before every other subscriber, which a
 * re-key relies on (see `onSessionForked`).
 */
import {loadProjects} from '../features/sessions/session-list';
import {relayoutSessionList} from '../ui/session-list/relayout';
import {celebrateArchivedRow} from '../ui/session-list/leave';
import {launchRocketFromRow} from '../ui/merge-manager/land-actions';
import {closeArchivedSession, dropPendingSession, writeExitBanner} from '../features/sessions/session-actions';
import {pollActiveSessions} from '../features/sessions/session-poller';
import {
    continueHere,
    continueOnVm,
    launchClaudeSession,
    trackStartedElsewhere,
} from '../features/sessions/session-actions';
import {loadHandoffHosts} from '../ui/project-page/handoff-actions';
import {sessionRunIn} from '../state/session-handoff-slice';
import {bringBackRunIn} from '../state/session-bring-back-slice';
import {projectAt} from '../ui/ask/actions';
import {openDialog} from '../ui/dialogs/actions';
import {setHeaderIdentity} from '../features/sessions/terminal-header';
import {handleRemoteStatus} from '../features/remote/connection-log';
import {busyChanged} from '../state/activity-slice';
import {errandsChanged} from '../state/errand-index';
import {workerSessionsChanged} from '../state/workforce-slice';
import {turnHolds} from '../../domain/session/background-tasks';
import {getState, onEvent} from '../state/app-store';
import {pendingSessions, sessionMap} from '../state/session-store';
import {rekeyRegistries} from './rekey-registries';
import {refreshAfterMerge} from '../features/merge-refresh/after-merge';
import type {RendererState} from '../state/root';

/**
 * How long to wait before re-fetching after a filesystem change.
 *
 * A CLI turn writes a burst of transcript lines; each one is a change event, and
 * re-fetching per event would fetch dozens of times for one answer.
 */
const PROJECTS_CHANGED_DEBOUNCE_MS = 300;

let projectsChangedTimer: ReturnType<typeof setTimeout> | null = null;

export function installIpcListeners(): void {
    onEvent('processExited', ({sessionId, exitCode}) => onProcessExited(sessionId, exitCode));
    // A merge: every view showing that repository's PRs, issues or plans asks again now.
    onEvent('pullRequestsMerged', ({repositories}, state) => refreshAfterMerge(repositories, state));
    onEvent('sessionForked', ({oldId, newId}, state) => onSessionForked(oldId, newId, state));

    // A working↔ready flip moves the row between sections, and a row's section
    // is only recomputed by a render — the class alone would leave it stranded
    // under its old heading. Not a re-sort: the open session keeps its slot.
    onEvent('cliBusyState', ({sessionId}, state, previous) => {
        if (busyChanged(previous.activity, state.activity, sessionId)) relayoutSessionList();
    });
    // The header shows the notice itself; see `terminal-slice`.
    onEvent('terminalNotification', ({sessionId}, state, previous) => {
        // "Waiting for your input" settles the session; see `activityReducer`.
        if (busyChanged(previous.activity, state.activity, sessionId)) relayoutSessionList();
    });

    // What a turn ended with still running decides whether it is working, the
    // user's turn or merging, and so its section (see `domain/session/tiers`).
    onEvent('sessionBackgroundTasks', ({sessionId}, state, previous) => {
        const holds = (s: RendererState) => turnHolds(s.activity.background[sessionId] ?? []);
        if (holds(state) !== holds(previous)) relayoutSessionList();
    });
    // Whether a watching session's PRs land on their own decides whether it is
    // merging; only a session whose turn holds only watches can move for it.
    onEvent('prStatusChanged', (_event, state) => {
        if (anyWatching(state)) relayoutSessionList();
    });
    onEvent('mergeQueueChanged', (_event, state, previous) => {
        if (anyWatching(state) || errandsChanged(previous, state)) relayoutSessionList();
    });
    // Which sessions are errands decides whether they sit on the Automatic shelf
    // or in the user's sections, and a stuck one also asks in Blocked.
    onEvent('mergeManagerChanged', (_event, state, previous) => {
        if (errandsChanged(previous, state)) relayoutSessionList();
    });
    // So does the Bug manager starting a triage, or one stopping or finishing.
    onEvent('inboxChanged', (_event, state, previous) => {
        if (errandsChanged(previous, state)) relayoutSessionList();
    });
    // And a scheduled run starting, ending or being seen: the Automatic shelf lists it until then.
    onEvent('scheduleManagerChanged', (_event, state, previous) => {
        if (errandsChanged(previous, state)) relayoutSessionList();
    });
    // A worker's session stays out of the list until it is taken over (#568).
    onEvent('workforceChanged', (_event, state, previous) => {
        if (workerSessionsChanged(previous.workforce, state.workforce)) relayoutSessionList();
    });

    onEvent('remoteStatus', ({sessionId, status}, _state, previous) => {
        handleRemoteStatus(sessionId, status, previous.remote.statuses[sessionId]);
    });
    onEvent('projectsChanged', onProjectsChanged);

    // Quick Ask (#142): the pop-up's text, routed in main. The launch only puts
    // the session on screen here; the window stays behind the app the user is in
    // (R3). Patch says its line from the empty screen (`EmptyScreenPatch`).
    onEvent('launchRequested', ({projectPath, initialPrompt}) => {
        void launchClaudeSession(projectAt(projectPath), {initialPrompt});
    });
    onEvent('pickerRequested', ({initialPrompt}) => {
        openDialog({kind: 'projectPicker', initialPrompt});
    });
    // Phone access (#194): a session a phone started is in the sidebar at once.
    onEvent('sessionStarted', ({sessionId, projectPath}) => trackStartedElsewhere(sessionId, projectPath));
    // A session handed off to a VM (#276 stage 3) continues in its own row and terminal.
    onEvent('sessionHandoffPhase', ({sessionId}, state, previous) => onHandedOff(sessionId, state, previous));
    onEvent('sessionHandoffFinished', ({sessionId}, state, previous) => onHandedOff(sessionId, state, previous));
    // A VM session brought back (#276) continues here in its own row and terminal.
    onEvent('sessionBringBackPhase', ({sessionId}, state, previous) => onBroughtBack(sessionId, state, previous));
    onEvent('bringBackFinishedRun', ({sessionId}, state, previous) => onBroughtBack(sessionId, state, previous));
    // Hand off to… in the session tray needs the VM hosts; an install or a removal changes which projects are on one.
    onEvent('agentProjectsLoaded', (_event, state, previous) => {
        if (state.handoff.hosts === null || state.agentHost !== previous.agentHost) void loadHandoffHosts();
    });
    // A phone archived a session, or the session archived itself: it leaves the
    // window as ⌘E would take it, confetti and all, then the list refetches.
    // A session landed its own PR (`land` tool): the rocket takes off from its row, as Land it's does.
    onEvent('sessionLanded', ({sessionId}) => launchRocketFromRow(sessionId));

    onEvent('sessionArchived', ({sessionId}) => {
        celebrateArchivedRow(sessionId);
        closeArchivedSession(sessionId);
        onProjectsChanged();
    });

    // Fullscreen hides the macOS traffic lights, so the space the collapsed
    // sidebar reserves for them is dead weight; the stylesheet reclaims it off this class.
    onEvent('fullscreenChanged', ({isFullscreen}) => {
        document.documentElement.classList.toggle('fullscreen', isFullscreen);
    });
}

/** Some session's turn ended with only watches running. */
function anyWatching(state: RendererState): boolean {
    return Object.values(state.activity.background).some((tasks) => turnHolds(tasks) === 'watches');
}

/**
 * A fork or an accepted plan re-keyed a running session.
 *
 * The store has already moved every slice; `rekeyRegistries` moves what lives
 * outside it, first, because everything after looks the session up under its
 * new id. Every other subscriber, the React tree's included, hears about the
 * re-key after this has run (see `bootstrap`), so it finds the terminal moved
 * too.
 *
 * The row keeps its local key across the re-key, so React keeps the same
 * element across the new layout: it stays in its slot and stays highlighted,
 * and only its id changes. The header is named from the row, now and again
 * once the fetch has brought the new transcript's title.
 */
function onSessionForked(oldId: string, newId: string, state: RendererState): void {
    rekeyRegistries(oldId, newId, state);
    relayoutSessionList();
    nameHeaderAfterRekey(newId);
    void loadProjects().then(() => nameHeaderAfterRekey(newId));
    void pollActiveSessions();
}

/** Put the re-keyed session's id and name in the header, if it is the one on screen. */
function nameHeaderAfterRekey(sessionId: string): void {
    if (getState().view.activeSessionId !== sessionId) return;
    const row = sessionMap.get(sessionId);
    if (row) setHeaderIdentity(row);
}

/**
 * A session's process ended.
 *
 * A plain terminal is ephemeral and goes immediately. A Claude session stays
 * mounted with its exit banner visible, so the user can read what happened —
 * the terminal is torn down when they click the row again.
 */
function onProcessExited(sessionId: string, exitCode: number): void {
    writeExitBanner(sessionId, exitCode);

    if (sessionMap.get(sessionId)?.type === 'terminal') {
        dropPendingSession(sessionId);
        sessionMap.delete(sessionId);
        relayoutSessionList();
        void pollActiveSessions();
        return;
    }

    // Stamp the exit so the reconciliation pass can eventually tidy up a row no
    // real session was ever written for — see `isPendingAbandoned`.
    const pending = pendingSessions.get(sessionId);
    if (pending && !pending.exitedAt) pending.exitedAt = Date.now();

    void pollActiveSessions();
}

/** The hand-off of `sessionId` just finished: its row and terminal follow it to the VM, once. */
function onHandedOff(sessionId: string, state: RendererState, previous: RendererState): void {
    const run = sessionRunIn(state.sessionHandoff, sessionId);
    if (run.phase !== 'done' || sessionRunIn(previous.sessionHandoff, sessionId).phase === 'done') return;
    continueOnVm(sessionId, run.copyPath);
    onProjectsChanged();
}

/** The Bring back of `sessionId` just finished: its row and terminal follow it to this Mac, once. */
function onBroughtBack(sessionId: string, state: RendererState, previous: RendererState): void {
    const run = bringBackRunIn(state.sessionBringBack, sessionId);
    if (run.phase !== 'done' || bringBackRunIn(previous.sessionBringBack, sessionId).phase === 'done') return;
    continueHere(sessionId, run.projectPath);
    onProjectsChanged();
}

/** The transcripts on disk changed. */
function onProjectsChanged(): void {
    if (projectsChangedTimer) clearTimeout(projectsChangedTimer);
    projectsChangedTimer = setTimeout(() => {
        projectsChangedTimer = null;
        void loadProjects();
    }, PROJECTS_CHANGED_DEBOUNCE_MS);
}
