package dev.jblaak.switchboard.ui.plans

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.platform.LocalContext
import dev.jblaak.switchboard.protocol.MapLauncher
import dev.jblaak.switchboard.protocol.PhoneIssueRef
import dev.jblaak.switchboard.protocol.PhonePlanSummary
import dev.jblaak.switchboard.ui.connected.PhoneLink
import dev.jblaak.switchboard.ui.connected.SessionBoard
import dev.jblaak.switchboard.ui.connected.rememberScopedModel
import java.util.UUID

/** The Plans tab, wired to [model]: the plans are read again each time it shows. */
@Composable
fun PlansRoute(model: PlansModel, onPlanClick: (PlanRef) -> Unit) {
    val state by model.state.collectAsState()
    DisposableEffect(model) {
        model.show()
        onDispose { model.hide() }
    }
    PlansScreen(
        state = state,
        onRefresh = model::refresh,
        onPlanClick = { plan: PhonePlanSummary -> onPlanClick(PlanRef(plan.repository, plan.number, plan.projectPath, plan.title)) },
    )
}

/** A plan's screen, wired to its [PlanModel]; a [warning] that came with a started session shows as a toast. */
@Composable
fun PlanRoute(
    link: PhoneLink,
    board: SessionBoard,
    plans: PlansModel,
    plan: PlanRef,
    onSessionStarted: (sessionId: String, project: String) -> Unit,
    onOpenSession: (sessionId: String) -> Unit,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val started by rememberUpdatedState(onSessionStarted)
    val model = rememberScopedModel(plan) { scope ->
        val events = object : PlanModel.Events {
            override fun planSessionStarted(sessionId: String, project: String, warning: String?) {
                warning?.let { Toast.makeText(context, it, Toast.LENGTH_LONG).show() }
                started(sessionId, project)
            }
        }
        PlanModel(link, board, plan, plans.knownPlan(plan.issue), events, newRequestId = { UUID.randomUUID().toString() }, scope)
    }
    val state by model.state.collectAsState()
    val back by rememberUpdatedState(onBack)
    val openSession by rememberUpdatedState(onOpenSession)
    val actions = remember(model) {
        object : PlanActions {
            override fun back() = back()
            override fun refresh() = model.refresh()
            override fun openIssue(issue: PhoneIssueRef) = model.openIssue(issue)
            override fun closeIssue() = model.closeIssue()
            override fun startIssue(issue: PhoneIssueRef) = model.startIssue(issue)
            override fun startLevel() = model.startLevel()
            override fun launch(launcher: MapLauncher) = model.launch(launcher)
            override fun continueOnBranch() = model.continueOnBranch()
            override fun startFresh() = model.startFresh()
            override fun openSession(sessionId: String) = openSession(sessionId)
        }
    }
    BackHandler(onBack = onBack)
    PlanScreen(state, actions)
}
