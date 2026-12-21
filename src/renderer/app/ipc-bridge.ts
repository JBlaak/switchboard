/**
 * The one place the renderer listens to the main process.
 *
 * Every `window.api.on*` is subscribed here, once, and turned into a
 * `RendererEvent` for the store. Nothing is decided here: the reducers record
 * what changed, and the follow-ups that still have to touch the DOM or the
 * terminals subscribe to the store (see `ipc-listeners`).
 *
 * The exception is the terminal byte stream. It is far too frequent for a
 * store, and nothing but the terminal it belongs to cares about it, so it goes
 * straight to the terminal manager.
 */
import {hostKeyOfPath} from '../ui/vms/vm-hosts';
import type {RendererEvent} from '../state/events';
import type {SwitchboardApi} from '../../ipc/api';

/**
 * Subscribe to every push channel.
 *
 * `send` is the store's `dispatch` and `terminalData` the terminal manager's
 * buffer; both are passed in so the bridge loads in node, where the tests
 * drive it with a fake `api`. Answers the unsubscribe for all of them, so a
 * reload or a test can tear the bridge down without leaking listeners in the
 * preload.
 */
export function installIpcBridge(
    api: SwitchboardApi,
    send: (event: RendererEvent) => void,
    terminalData: (sessionId: string, data: string) => void,
): () => void {
    const unsubscribes = [
        api.onTerminalData(terminalData),
        api.onProcessExited((sessionId, exitCode) => send({type: 'processExited', sessionId, exitCode})),
        api.onSessionForked((oldId, newId) => send({type: 'sessionForked', oldId, newId})),
        api.onCliBusyState((sessionId, busy) => send({type: 'cliBusyState', sessionId, busy})),
        api.onTerminalNotification((sessionId, message) => send({type: 'terminalNotification', sessionId, message})),
        api.onSessionNeedsAttention((sessionId) => send({type: 'sessionNeedsAttention', sessionId})),
        api.onSessionAgents((sessionId, agents) => send({type: 'sessionAgents', sessionId, agents})),
        api.onSessionBackgroundTasks((sessionId, tasks) => send({type: 'sessionBackgroundTasks', sessionId, tasks})),
        // Stamped on arrival: the countdowns are measured from when it got here.
        api.onRemoteStatus((sessionId, status) =>
            send({type: 'remoteStatus', sessionId, status, receivedAt: Date.now()}),
        ),
        api.onQuestionsAsked((pending) => send({type: 'questionsAsked', pending})),
        api.onQuestionsSettled((settled) => send({type: 'questionsSettled', settled})),
        api.onGrillChanged((changed) => send({type: 'grillChanged', changed})),
        api.onPageShown((page) => send({type: 'pageShown', page})),
        api.onProjectsChanged(() => send({type: 'projectsChanged'})),
        api.onStatusUpdate((text, kind) => send({type: 'statusUpdate', text, kind})),
        api.onFullscreenChanged((isFullscreen) => send({type: 'fullscreenChanged', isFullscreen})),
        api.onUpdateAvailable((update) => send({type: 'updateAvailable', update})),
        api.onUpdateProgress((progress) => send({type: 'updateProgress', progress})),
        api.onSessionWorkSnapshot((snapshot) => send({type: 'sessionWorkSnapshot', snapshot})),
        api.onPrStatusChanged((change) => send({type: 'prStatusChanged', change})),
        api.onMergeQueueChanged((change) => send({type: 'mergeQueueChanged', change})),
        api.onLaunchRequested((projectPath, initialPrompt) =>
            send({type: 'launchRequested', projectPath, initialPrompt}),
        ),
        api.onPickerRequested((initialPrompt, reason) => send({type: 'pickerRequested', initialPrompt, reason})),
        api.onPhoneAccessChanged((state) => send({type: 'phoneAccessChanged', state})),
        api.onTerminalOwnerChanged((sessionId, owner) => send({type: 'terminalOwnerChanged', sessionId, owner})),
        api.onSessionStarted((sessionId, projectPath) => send({type: 'sessionStarted', sessionId, projectPath})),
        api.onSessionArchived((sessionId) => send({type: 'sessionArchived', sessionId})),
        api.onSessionLanded((sessionId) => send({type: 'sessionLanded', sessionId})),
        api.onTasksChanged((update) => send({type: 'tasksChanged', update})),
        api.onSessionTaskChanged((sessionId, taskId) => send({type: 'sessionTaskChanged', sessionId, taskId})),
        api.onInboxChanged((summary) => send({type: 'inboxChanged', summary})),
        api.onMergeManagerChanged((state) => send({type: 'mergeManagerChanged', state})),
        api.onPullRequestsMerged((repositories) => send({type: 'pullRequestsMerged', repositories})),
        api.onScheduleManagerChanged((facts) => send({type: 'scheduleManagerChanged', facts})),
        api.onWorkforceChanged((view) => send({type: 'workforceChanged', view})),
        api.onGithubBudgetHeld((until) => send({type: 'githubBudgetHeld', until})),
        api.onPowerChanged((onBattery) => send({type: 'powerChanged', onBattery})),
        // Main names the host by the path the install was asked with; the store keys VMs by `user@host:port`.
        api.onAgentInstallProgress((path, line) =>
            send({type: 'agentInstallProgress', hostKey: hostKeyOfPath(path) ?? path, line}),
        ),
        api.onHandoffProgress((localPath, line) => send({type: 'handoffProgress', localPath, line})),
        api.onVmHostsChanged(() => send({type: 'vmHostsChanged'})),
        api.onBringBackProgress((copyPath, line) => send({type: 'bringBackProgress', copyPath, line})),
        api.onSessionHandoffPhase((sessionId, phase) => send({type: 'sessionHandoffPhase', sessionId, phase})),
        api.onSessionBringBackPhase((sessionId, phase) => send({type: 'sessionBringBackPhase', sessionId, phase})),
    ];
    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
}
