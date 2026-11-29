package dev.jblaak.switchboard.ui.plans

import android.content.res.Configuration
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.jblaak.switchboard.R
import dev.jblaak.switchboard.protocol.IssueState
import dev.jblaak.switchboard.protocol.MapLauncher
import dev.jblaak.switchboard.protocol.NodeState
import dev.jblaak.switchboard.protocol.PhoneExistingBranch
import dev.jblaak.switchboard.protocol.PhoneIssueRef
import dev.jblaak.switchboard.protocol.PhonePlan
import dev.jblaak.switchboard.protocol.PhonePlanAcceptance
import dev.jblaak.switchboard.protocol.PhonePlanBlocker
import dev.jblaak.switchboard.protocol.PhonePlanIssue
import dev.jblaak.switchboard.protocol.PhonePlanLevel
import dev.jblaak.switchboard.protocol.PhonePlanParent
import dev.jblaak.switchboard.protocol.PhonePlanPullRequest
import dev.jblaak.switchboard.protocol.PhonePlanStart
import dev.jblaak.switchboard.protocol.PullRequestState
import dev.jblaak.switchboard.protocol.WayfinderTicketType
import dev.jblaak.switchboard.theme.SwitchboardTheme
import dev.jblaak.switchboard.ui.connected.BackIcon
import dev.jblaak.switchboard.ui.connected.CheckIcon

/** What a plan's screen can do; the [PlanModel] behind it, or nothing in a preview. */
interface PlanActions {
    fun back()
    fun refresh()
    fun openIssue(issue: PhoneIssueRef)
    fun closeIssue()
    fun startIssue(issue: PhoneIssueRef)
    fun startLevel()
    fun launch(launcher: MapLauncher)
    fun continueOnBranch()
    fun startFresh()
    fun openSession(sessionId: String)
}

/** A plan: its level actions on top, then its levels, each issue a row that opens its detail sheet. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlanScreen(state: PlanState, actions: PlanActions) {
    val colors = SwitchboardTheme.colors
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(Modifier.safeDrawingPadding()) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 4.dp, end = 16.dp, top = 4.dp)) {
                IconButton(onClick = actions::back, modifier = Modifier.size(48.dp)) {
                    Icon(BackIcon, contentDescription = stringResource(R.string.plan_back), tint = colors.textDim, modifier = Modifier.size(22.dp))
                }
                state.plan?.let { plan ->
                    Text(
                        text = "${stringResource(R.string.plan_number, plan.number)} · ${plan.repository}",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            PullToRefreshBox(isRefreshing = state.refreshing, onRefresh = actions::refresh, modifier = Modifier.weight(1f)) {
                LazyColumn(contentPadding = PaddingValues(bottom = 32.dp), modifier = Modifier.fillMaxSize()) {
                    item(key = "header") { PlanHeader(state) }
                    val plan = state.plan
                    when {
                        plan != null -> plan(plan, state, actions)
                        state.macTooOld -> item(key = "too-old") { MutedText(stringResource(R.string.plan_mac_too_old)) }
                        state.error != null -> item(key = "error") { MutedText(stringResource(R.string.plan_error, state.error)) }
                        else -> item(key = "loading") { Loading() }
                    }
                }
            }
        }
    }
    val plan = state.plan
    val open = state.openIssue?.let { plan?.issueOrNull(it) }
    if (plan != null && open != null) {
        IssueSheet(plan, open, state, actions)
    }
}

@Composable
private fun PlanHeader(state: PlanState) {
    val colors = SwitchboardTheme.colors
    val plan = state.plan
    Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        plan?.parent?.let { parent ->
            Text(
                text = stringResource(R.string.plan_parent, parent.number, parent.title),
                style = MaterialTheme.typography.bodySmall,
                color = colors.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (plan != null) {
                PlanGlyph(plan.wayfinder, tint = if (plan.wayfinder) colors.remote.ink else colors.accent, modifier = Modifier.padding(top = 4.dp).size(22.dp))
            }
            Text(state.title, style = MaterialTheme.typography.headlineSmall, color = colors.textStrong)
        }
        plan?.warnings?.forEach { warning ->
            Text(warning, style = MaterialTheme.typography.bodySmall, color = colors.textMuted)
        }
        if (plan != null && state.error != null) {
            Text(stringResource(R.string.plan_refresh_error, state.error), style = MaterialTheme.typography.bodySmall, color = colors.textMuted)
        }
    }
}

private fun LazyListScope.plan(plan: PhonePlan, state: PlanState, actions: PlanActions) {
    when (val action = planActionOf(plan)) {
        is PlanAction.StartLevel -> item(key = "start-level") { StartLevel(action, state, actions) }
        PlanAction.MapLaunchers -> item(key = "launchers") { MapLaunchers(state, actions) }
        PlanAction.None -> Unit
    }
    for (level in plan.levels) {
        val status = levelStatusOf(level.level, plan.current)
        item(key = "level-${level.level}") { LevelTitle(level.level, status, Modifier.animateItem()) }
        val issues = level.issues.mapNotNull(plan::issueOrNull)
        items(issues, key = { "${it.repository}#${it.number}" }) { issue ->
            IssueRow(
                issue,
                onClick = { actions.openIssue(issue.ref) },
                modifier = Modifier
                    .animateItem()
                    .padding(horizontal = 12.dp, vertical = 3.dp),
            )
        }
        item(key = "level-gap-${level.level}") { Spacer(Modifier.height(14.dp)) }
    }
}

@Composable
private fun StartLevel(action: PlanAction.StartLevel, state: PlanState, actions: PlanActions) {
    var confirming by remember { mutableStateOf(false) }
    Column(Modifier.padding(start = 20.dp, end = 20.dp, bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        StartButton(
            text = pluralStringResource(R.plurals.plan_start_level, action.issues.size, action.issues.size, action.level),
            starting = state.starting.isStarting(PhonePlanStart.Level),
            onClick = { confirming = true },
            modifier = Modifier.fillMaxWidth(),
        )
        ProblemFor(state, PhonePlanStart.Level)
    }
    if (confirming) {
        val numbers = action.issues.joinToString(", ") { "#${it.number}" }
        ConfirmDialog(
            title = stringResource(R.string.plan_start_level_confirm_title, action.level),
            body = stringResource(R.string.plan_start_level_confirm, action.level, numbers),
            confirm = stringResource(R.string.plan_start),
            onConfirm = {
                confirming = false
                actions.startLevel()
            },
            onDismiss = { confirming = false },
        )
    }
}

@Composable
private fun MapLaunchers(state: PlanState, actions: PlanActions) {
    val next = PhonePlanStart.Launcher(MapLauncher.Next)
    val reconcile = PhonePlanStart.Launcher(MapLauncher.Reconcile)
    Column(Modifier.padding(start = 20.dp, end = 20.dp, bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StartButton(
                text = stringResource(R.string.plan_next_ticket),
                starting = state.starting.isStarting(next),
                onClick = { actions.launch(MapLauncher.Next) },
                modifier = Modifier.weight(1f),
            )
            SecondaryButton(
                text = stringResource(R.string.plan_reconcile),
                starting = state.starting.isStarting(reconcile),
                onClick = { actions.launch(MapLauncher.Reconcile) },
                modifier = Modifier.weight(1f),
            )
        }
        ProblemFor(state, next)
        ProblemFor(state, reconcile)
    }
}

@Composable
private fun LevelTitle(level: Int, status: LevelStatus, modifier: Modifier) {
    val colors = SwitchboardTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = modifier.padding(start = 20.dp, end = 20.dp, bottom = 4.dp),
    ) {
        if (status == LevelStatus.Cleared) {
            Icon(CheckIcon, contentDescription = null, tint = colors.merged, modifier = Modifier.size(13.dp))
        }
        Text(
            text = stringResource(
                when (status) {
                    LevelStatus.Cleared -> R.string.plan_level_cleared
                    LevelStatus.Current -> R.string.plan_level_current
                    LevelStatus.Ahead -> R.string.plan_level
                },
                level,
            ).uppercase(),
            style = MaterialTheme.typography.labelSmall,
            color = when (status) {
                LevelStatus.Cleared -> colors.merged
                LevelStatus.Current -> colors.accent
                LevelStatus.Ahead -> colors.textMuted
            },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun IssueRow(issue: PhonePlanIssue, onClick: () -> Unit, modifier: Modifier) {
    val colors = SwitchboardTheme.colors
    val closed = issue.state.isClosed
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(if (issue.state == NodeState.Locked) colors.bgBase else colors.bgPanel)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
    ) {
        Box(
            Modifier
                .padding(top = 5.dp)
                .size(10.dp)
                .clip(CircleShape)
                .background(nodeStateColorOf(issue.state)),
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                text = "${stringResource(R.string.plan_number, issue.number)} ${issue.title}",
                style = MaterialTheme.typography.titleSmall,
                color = if (closed) colors.textMuted else colors.textStrong,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    nodeStateLabelOf(issue.state),
                    style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp),
                    color = nodeStateColorOf(issue.state),
                    modifier = Modifier.align(Alignment.CenterVertically),
                )
                issue.ticketType?.let { TicketChip(it) }
                issue.pullRequests.forEach { PullRequestChip(it, onClick = null) }
                if (issue.sessionId != null) Box(Modifier.align(Alignment.CenterVertically)) { RunningMark() }
            }
            if (issue.unlocks.isNotEmpty()) {
                Text(
                    text = stringResource(R.string.plan_unlocks, issue.unlocks.joinToString(", ") { "#${it.number}" }),
                    style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp),
                    color = colors.textMuted,
                )
            }
        }
    }
}

/** The mint call to action, with a spinner in place of its words while its start waits for the Mac. */
@Composable
fun StartButton(text: String, starting: Boolean, onClick: () -> Unit, modifier: Modifier) {
    val colors = SwitchboardTheme.colors
    Button(
        onClick = { if (!starting) onClick() },
        shape = CircleShape,
        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
        modifier = modifier.height(46.dp),
    ) {
        if (starting) {
            CircularProgressIndicator(Modifier.size(18.dp), color = colors.onAccent, strokeWidth = 2.dp)
        } else {
            Text(text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** The ringed second choice, with a spinner like [StartButton]'s. */
@Composable
fun SecondaryButton(text: String, starting: Boolean, onClick: () -> Unit, modifier: Modifier) {
    val colors = SwitchboardTheme.colors
    OutlinedButton(
        onClick = { if (!starting) onClick() },
        shape = CircleShape,
        border = BorderStroke(1.dp, colors.borderStrong),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.textStrong),
        modifier = modifier.height(46.dp),
    ) {
        if (starting) {
            CircularProgressIndicator(Modifier.size(18.dp), color = colors.textStrong, strokeWidth = 2.dp)
        } else {
            Text(text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Why the start behind this button didn't, when it didn't. */
@Composable
fun ProblemFor(state: PlanState, start: PhonePlanStart) {
    val problem = state.problem?.takeIf { it.isFor(start) } ?: return
    Text(
        text = when (val failure = problem.failure) {
            StartFailure.NotConnected -> stringResource(R.string.plan_not_connected)
            is StartFailure.Mac -> failure.reason
        },
        style = MaterialTheme.typography.bodySmall,
        color = SwitchboardTheme.colors.danger,
    )
}

@Composable
fun ConfirmDialog(title: String, body: String, confirm: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    val colors = SwitchboardTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.bgRaised,
        title = { Text(title, color = colors.textStrong) },
        text = { Text(body, color = colors.text) },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text(confirm, color = colors.accent) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.plan_cancel), color = colors.textDim) }
        },
    )
}

@Composable
private fun MutedText(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        color = SwitchboardTheme.colors.textMuted,
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 16.dp),
    )
}

@Composable
private fun Loading() {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 16.dp),
    ) {
        CircularProgressIndicator(Modifier.size(18.dp), color = SwitchboardTheme.colors.accent, strokeWidth = 2.dp)
        Text(stringResource(R.string.plan_loading), style = MaterialTheme.typography.bodyMedium, color = SwitchboardTheme.colors.textMuted)
    }
}

private val previewActions = object : PlanActions {
    override fun back() = Unit
    override fun refresh() = Unit
    override fun openIssue(issue: PhoneIssueRef) = Unit
    override fun closeIssue() = Unit
    override fun startIssue(issue: PhoneIssueRef) = Unit
    override fun startLevel() = Unit
    override fun launch(launcher: MapLauncher) = Unit
    override fun continueOnBranch() = Unit
    override fun startFresh() = Unit
    override fun openSession(sessionId: String) = Unit
}

internal fun previewPlan(): PhonePlan {
    val repo = "jblaak/switchboard"
    fun issue(number: Int, title: String, state: NodeState, unlocks: List<Int> = emptyList(), sessionId: String? = null, pullRequests: List<PhonePlanPullRequest> = emptyList()) =
        PhonePlanIssue(
            repository = repo,
            number = number,
            title = title,
            state = state,
            summary = "Add the **Plans** tab next to Sessions, listing pinned plans first.",
            acceptance = listOf(PhonePlanAcceptance("Pinned plans come first", true), PhonePlanAcceptance("Pull to refresh", false)),
            pullRequests = pullRequests,
            blockedBy = listOf(
                PhonePlanBlocker(repo, 541, "Protocol messages", IssueState.Closed, outside = false),
                PhonePlanBlocker("jblaak/patch", 12, "Plan glyphs", IssueState.Open, outside = true),
            ),
            unlocks = unlocks.map { PhoneIssueRef(repo, it) },
            ticketType = null,
            sessionId = sessionId,
        )
    return PhonePlan(
        repository = repo,
        number = 540,
        title = "Plans on the Android app",
        wayfinder = false,
        projectPath = "/Users/joris/Development/JBlaak/switchboard",
        parent = PhonePlanParent(repo, 500, "Phone parity"),
        current = 2,
        levels = listOf(
            PhonePlanLevel(1, listOf(PhoneIssueRef(repo, 541))),
            PhonePlanLevel(2, listOf(PhoneIssueRef(repo, 542), PhoneIssueRef(repo, 543))),
            PhonePlanLevel(3, listOf(PhoneIssueRef(repo, 544))),
        ),
        issues = listOf(
            issue(541, "Protocol messages", NodeState.Merged, unlocks = listOf(542, 543), pullRequests = listOf(PhonePlanPullRequest(600, PullRequestState.Merged, false, 159, 1))),
            issue(542, "Plans tab", NodeState.Ready, unlocks = listOf(544)),
            issue(543, "Plan screen", NodeState.Draft, sessionId = "s-4", pullRequests = listOf(PhonePlanPullRequest(601, PullRequestState.Open, true, 20, 4))),
            issue(544, "Issue sheet", NodeState.Locked),
        ),
        warnings = listOf("#539 was closed without a PR"),
        levelStart = listOf(PhoneIssueRef(repo, 542)),
    )
}

private fun previewState(plan: PhonePlan?): PlanState = PlanState(
    title = plan?.title ?: "Plans on the Android app",
    plan = plan,
    refreshing = false,
    error = null,
    macTooOld = false,
    openIssue = null,
    starting = null,
    problem = null,
    existing = null,
)

@Preview(name = "Dark", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Preview(name = "Light", uiMode = Configuration.UI_MODE_NIGHT_NO)
@Composable
internal fun PlanScreenPreview() {
    SwitchboardTheme {
        PlanScreen(previewState(previewPlan()), previewActions)
    }
}

@Preview(name = "Wayfinder map", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Composable
internal fun PlanScreenMapPreview() {
    val plan = previewPlan().let { plan ->
        plan.copy(
            title = "Merge manager",
            wayfinder = true,
            parent = null,
            warnings = emptyList(),
            levelStart = emptyList(),
            issues = plan.issues.map { it.copy(ticketType = WayfinderTicketType.Grilling) },
        )
    }
    SwitchboardTheme {
        PlanScreen(previewState(plan).copy(starting = PhonePlanStart.Launcher(MapLauncher.Next)), previewActions)
    }
}

@Preview(name = "Loading", uiMode = Configuration.UI_MODE_NIGHT_NO)
@Composable
internal fun PlanScreenLoadingPreview() {
    SwitchboardTheme {
        PlanScreen(previewState(null), previewActions)
    }
}

@Preview(name = "Issue sheet", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Composable
internal fun PlanScreenIssuePreview() {
    val plan = previewPlan()
    SwitchboardTheme {
        PlanScreen(previewState(plan).copy(openIssue = PhoneIssueRef(plan.repository, 542)), previewActions)
    }
}

@Preview(name = "Existing branch", uiMode = Configuration.UI_MODE_NIGHT_NO)
@Composable
internal fun PlanScreenExistingBranchPreview() {
    val plan = previewPlan()
    val start = PhonePlanStart.Issue(plan.repository, 542)
    SwitchboardTheme {
        PlanScreen(
            previewState(plan).copy(
                openIssue = PhoneIssueRef(plan.repository, 542),
                existing = ExistingBranchOffer(start, PhoneExistingBranch("542-plans-tab", changedFiles = 3, ahead = 2, main = false, sessionId = "s-3")),
            ),
            previewActions,
        )
    }
}
