package dev.jblaak.switchboard.ui.plans

import dev.jblaak.switchboard.link.LinkState
import dev.jblaak.switchboard.link.SendOutcome
import dev.jblaak.switchboard.protocol.ClientMessage
import dev.jblaak.switchboard.protocol.ExistingBranchChoice
import dev.jblaak.switchboard.protocol.MacFeatures
import dev.jblaak.switchboard.protocol.MapLauncher
import dev.jblaak.switchboard.protocol.PhoneExistingBranch
import dev.jblaak.switchboard.protocol.PhoneIssueRef
import dev.jblaak.switchboard.protocol.PhonePlan
import dev.jblaak.switchboard.protocol.PhonePlanStart
import dev.jblaak.switchboard.protocol.ServerMessage
import dev.jblaak.switchboard.ui.ask.folderOf
import dev.jblaak.switchboard.ui.connected.PhoneLink
import dev.jblaak.switchboard.ui.connected.SessionBoard
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** A plan as the Plans tab names it: enough to ask the Mac for it and to title its screen meanwhile. */
data class PlanRef(
    val repository: String,
    val number: Int,
    val projectPath: String,
    val title: String,
) {
    val issue: PhoneIssueRef get() = PhoneIssueRef(repository, number)
}

/**
 * One plan's screen: reads the plan from the Mac on open, on a pull and after a reconnect, and starts work from it,
 * an issue's session, the current level, or a wayfinder map's launcher, sized to this phone's terminal. A start the
 * Mac turns down because the issue's branch exists offers to continue on it, start fresh, or open its session.
 */
class PlanModel(
    private val link: PhoneLink,
    private val board: SessionBoard,
    private val ref: PlanRef,
    known: PhonePlan?,
    private val events: Events,
    private val newRequestId: () -> String,
    scope: CoroutineScope,
) {

    private val mutableState = MutableStateFlow(
        PlanState(
            title = known?.title ?: ref.title,
            plan = known,
            refreshing = false,
            error = null,
            macTooOld = false,
            openIssue = null,
            starting = null,
            problem = null,
            existing = null,
        ),
    )
    val state: StateFlow<PlanState> = mutableState.asStateFlow()

    /** The start whose answer is awaited; anything for another one is stale. */
    private var requestId: String? = null

    init {
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            link.messages.collect { receive(it) }
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            var wasConnected = link.state.value is LinkState.Connected
            link.state.collect { linkState ->
                val connected = linkState is LinkState.Connected
                if (connected && !wasConnected) request(pulled = false)
                if (!connected) {
                    requestId = null
                    mutableState.update { it.copy(starting = null, refreshing = false) }
                }
                wasConnected = connected
            }
        }
        request(pulled = false)
    }

    /** Pull to refresh: the indicator shows until the Mac answers. */
    fun refresh() {
        request(pulled = true)
    }

    fun openIssue(issue: PhoneIssueRef) {
        mutableState.update { it.withIssueOpen(issue) }
    }

    fun closeIssue() {
        mutableState.update { it.withIssueOpen(null) }
    }

    /** Start session (or Work on ticket): a session on [issue] in a worktree on its own branch. */
    fun startIssue(issue: PhoneIssueRef) {
        start(PhonePlanStart.Issue(issue.repository, issue.number))
    }

    /** Start level: one session coordinating an agent per Ready issue of the current level. */
    fun startLevel() {
        start(PhonePlanStart.Level)
    }

    fun launch(launcher: MapLauncher) {
        start(PhonePlanStart.Launcher(launcher))
    }

    /** "Continue on it": the issue's session starts on the branch that exists, with its changes. */
    fun continueOnBranch() {
        val offer = mutableState.value.existing ?: return
        start(offer.start.copy(existing = ExistingBranchChoice.Reuse))
    }

    /** "Start fresh": the branch and its changes are deleted first. Not offered for the main checkout's branch. */
    fun startFresh() {
        val offer = mutableState.value.existing ?: return
        if (offer.branch.main) return
        start(offer.start.copy(existing = ExistingBranchChoice.Replace))
    }

    private fun start(start: PhonePlanStart) {
        if (mutableState.value.starting != null) return
        val id = newRequestId()
        val size = board.terminalSize.value
        val message = ClientMessage.PlanStart(id, ref.projectPath, ref.issue, start, size?.cols, size?.rows)
        if (link.send(message) == SendOutcome.NotConnected) {
            mutableState.update { it.copy(problem = StartProblem(start, StartFailure.NotConnected)) }
            return
        }
        requestId = id
        mutableState.update { it.copy(starting = start, problem = null) }
    }

    private fun request(pulled: Boolean) {
        val connected = link.state.value as? LinkState.Connected ?: return
        if (MacFeatures.PLANS !in connected.features) {
            mutableState.update { it.copy(macTooOld = true) }
            return
        }
        if (link.send(ClientMessage.PlanGet(ref.repository, ref.number, ref.projectPath)) != SendOutcome.Sent) return
        if (pulled) mutableState.update { it.copy(refreshing = true) }
    }

    private fun receive(message: ServerMessage) {
        when (message) {
            is ServerMessage.Plan -> if (isThisPlan(message.plan.repository, message.plan.number)) {
                mutableState.update { it.copy(title = message.plan.title, plan = message.plan, refreshing = false, error = null) }
            }
            is ServerMessage.PlanError -> if (isThisPlan(message.repository, message.number)) {
                mutableState.update { it.copy(refreshing = false, error = message.error) }
            }
            is ServerMessage.PlanStarted -> if (message.requestId == requestId) started(message.sessionId, message.warning)
            is ServerMessage.PlanStartFailed -> if (message.requestId == requestId) failed(message.reason, message.existing)
            else -> Unit
        }
    }

    private fun isThisPlan(repository: String, number: Int): Boolean {
        return repository.equals(ref.repository, ignoreCase = true) && number == ref.number
    }

    private fun started(sessionId: String, warning: String?) {
        requestId = null
        mutableState.update { it.copy(starting = null, openIssue = null, existing = null) }
        events.planSessionStarted(sessionId, folderOf(ref.projectPath), warning)
    }

    private fun failed(reason: String, existing: PhoneExistingBranch?) {
        requestId = null
        mutableState.update { state ->
            val start = state.starting ?: return@update state
            if (existing != null && start is PhonePlanStart.Issue) {
                state.copy(starting = null, existing = ExistingBranchOffer(start.copy(existing = null), existing))
            } else {
                state.copy(starting = null, problem = StartProblem(start, StartFailure.Mac(reason)))
            }
        }
    }

    /** A sheet opens or closes with no branch offer or issue problem left over from the last one. */
    private fun PlanState.withIssueOpen(issue: PhoneIssueRef?): PlanState {
        return copy(openIssue = issue, existing = null, problem = problem?.takeUnless { it.start is PhonePlanStart.Issue })
    }

    interface Events {
        /** A session started from the plan, active on this phone, in [project] (its folder name); [warning] for a toast. */
        fun planSessionStarted(sessionId: String, project: String, warning: String?)
    }
}

/** What a plan's screen shows. */
data class PlanState(
    /** The plan's title; the list's until the Mac has sent the plan. */
    val title: String,
    /** Null until the Mac has sent it, unless it was seen before. */
    val plan: PhonePlan?,
    /** A pull waits for the Mac. */
    val refreshing: Boolean,
    /** The Mac could not read the plan, in its words. */
    val error: String?,
    /** The Mac's Switchboard predates the Plans tab. */
    val macTooOld: Boolean,
    /** The issue whose detail sheet is up. */
    val openIssue: PhoneIssueRef?,
    /** The start waiting for the Mac, for a spinner on its button. */
    val starting: PhonePlanStart?,
    /** Why the last start didn't, shown by its button. */
    val problem: StartProblem?,
    /** The issue's branch exists: continue on it, start fresh, or open its session. */
    val existing: ExistingBranchOffer?,
)

data class StartProblem(val start: PhonePlanStart, val failure: StartFailure)

sealed interface StartFailure {
    data object NotConnected : StartFailure

    /** The Mac's words. */
    data class Mac(val reason: String) : StartFailure
}

/** An issue's start the Mac turned down because [branch] exists; [start] is the start to send again with a choice. */
data class ExistingBranchOffer(val start: PhonePlanStart.Issue, val branch: PhoneExistingBranch)
