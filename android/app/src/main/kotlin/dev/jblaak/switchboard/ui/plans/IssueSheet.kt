package dev.jblaak.switchboard.ui.plans

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.jblaak.switchboard.R
import dev.jblaak.switchboard.components.MarkdownText
import dev.jblaak.switchboard.protocol.ExistingBranchChoice
import dev.jblaak.switchboard.protocol.IssueState
import dev.jblaak.switchboard.protocol.PhonePlan
import dev.jblaak.switchboard.protocol.PhonePlanAcceptance
import dev.jblaak.switchboard.protocol.PhonePlanBlocker
import dev.jblaak.switchboard.protocol.PhonePlanIssue
import dev.jblaak.switchboard.protocol.PhonePlanStart
import dev.jblaak.switchboard.theme.SwitchboardTheme
import dev.jblaak.switchboard.ui.connected.CheckIcon

/** An issue's detail: its summary, acceptance, blockers and PRs, and what can be done with it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun IssueSheet(plan: PhonePlan, issue: PhonePlanIssue, state: PlanState, actions: PlanActions) {
    val colors = SwitchboardTheme.colors
    ModalBottomSheet(
        onDismissRequest = actions::closeIssue,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.bgPanel,
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(16.dp),
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, bottom = 28.dp),
        ) {
            IssueTitle(issue)
            if (issue.summary.isNotBlank()) {
                MarkdownText(issue.summary, style = MaterialTheme.typography.bodyMedium, color = colors.text)
            }
            if (issue.acceptance.isNotEmpty()) {
                Part(stringResource(R.string.plan_issue_acceptance)) {
                    issue.acceptance.forEach { AcceptanceLine(it) }
                }
            }
            if (issue.blockedBy.isNotEmpty()) {
                Part(stringResource(R.string.plan_issue_blocked_by)) {
                    issue.blockedBy.forEach { BlockerLine(it, plan.repository) }
                }
            }
            if (issue.pullRequests.isNotEmpty()) {
                PullRequests(issue)
            }
            if (issue.unlocks.isNotEmpty()) {
                Text(
                    text = stringResource(R.string.plan_unlocks, issue.unlocks.joinToString(", ") { "#${it.number}" }),
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textMuted,
                )
            }
            IssueActions(plan, issue, state, actions)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun IssueTitle(issue: PhonePlanIssue) {
    val colors = SwitchboardTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.align(Alignment.CenterVertically),
            ) {
                Box(
                    Modifier
                        .size(9.dp)
                        .clip(CircleShape)
                        .background(nodeStateColorOf(issue.state)),
                )
                Text(
                    "${stringResource(R.string.plan_number, issue.number)} · ${nodeStateLabelOf(issue.state)}",
                    style = MaterialTheme.typography.labelMedium,
                    color = nodeStateColorOf(issue.state),
                )
            }
            issue.ticketType?.let { TicketChip(it) }
            if (issue.sessionId != null) Box(Modifier.align(Alignment.CenterVertically)) { RunningMark() }
        }
        Text(issue.title, style = MaterialTheme.typography.titleLarge, color = colors.textStrong)
    }
}

@Composable
private fun Part(title: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title.uppercase(), style = MaterialTheme.typography.labelSmall, color = SwitchboardTheme.colors.textMuted)
        content()
    }
}

@Composable
private fun AcceptanceLine(line: PhonePlanAcceptance) {
    val colors = SwitchboardTheme.colors
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .padding(top = 2.dp)
                .size(16.dp)
                .clip(RoundedCornerShape(4.dp))
                .then(
                    if (line.done) {
                        Modifier.background(colors.accent)
                    } else {
                        Modifier.border(1.5.dp, colors.borderStrong, RoundedCornerShape(4.dp))
                    },
                ),
        ) {
            if (line.done) Icon(CheckIcon, contentDescription = null, tint = colors.onAccent, modifier = Modifier.size(12.dp))
        }
        Text(line.text, style = MaterialTheme.typography.bodyMedium, color = if (line.done) colors.textMuted else colors.text)
    }
}

@Composable
private fun BlockerLine(blocker: PhonePlanBlocker, planRepository: String) {
    val colors = SwitchboardTheme.colors
    val number = if (blocker.repository.equals(planRepository, ignoreCase = true)) {
        stringResource(R.string.plan_number, blocker.number)
    } else {
        "${blocker.repository}#${blocker.number}"
    }
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(
            Modifier
                .padding(top = 6.dp)
                .size(8.dp)
                .clip(CircleShape)
                .background(if (blocker.state == IssueState.Closed) colors.merged else colors.textFaint),
        )
        Column(Modifier.weight(1f)) {
            Text("$number ${blocker.title}", style = MaterialTheme.typography.bodyMedium, color = colors.text)
            if (blocker.outside) {
                Text(stringResource(R.string.plan_issue_outside), style = MaterialTheme.typography.bodySmall, color = colors.textMuted)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PullRequests(issue: PhonePlanIssue) {
    val uriHandler = LocalUriHandler.current
    Part(stringResource(R.string.plan_issue_pull_requests)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            issue.pullRequests.forEach { pullRequest ->
                PullRequestChip(
                    pullRequest,
                    onClick = { runCatching { uriHandler.openUri(pullRequestUrlOf(issue.repository, pullRequest.number)) } },
                )
            }
        }
    }
}

@Composable
private fun IssueActions(plan: PhonePlan, issue: PhonePlanIssue, state: PlanState, actions: PlanActions) {
    val existing = state.existing?.takeIf { it.start.repository == issue.repository && it.start.number == issue.number }
    if (existing != null) {
        ExistingBranch(existing, state, actions)
        return
    }
    val start = PhonePlanStart.Issue(issue.repository, issue.number)
    when (val action = issueActionOf(issue, plan.wayfinder)) {
        is IssueAction.OpenSession -> StartButton(
            text = stringResource(R.string.plan_issue_open_session),
            starting = false,
            onClick = { actions.openSession(action.sessionId) },
            modifier = Modifier.fillMaxWidth(),
        )
        is IssueAction.Start -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            StartButton(
                text = stringResource(
                    when {
                        action.ticket && action.stacked -> R.string.plan_issue_work_on_ticket_stacked
                        action.ticket -> R.string.plan_issue_work_on_ticket
                        action.stacked -> R.string.plan_issue_start_stacked
                        else -> R.string.plan_issue_start
                    },
                ),
                starting = state.starting.isStarting(start),
                onClick = { actions.startIssue(issue.ref) },
                modifier = Modifier.fillMaxWidth(),
            )
            ProblemFor(state, start)
        }
        IssueAction.None -> Unit
    }
}

/** The issue's branch exists: what is on it, and Continue on it, Start fresh (confirmed) or Open session. */
@Composable
private fun ExistingBranch(offer: ExistingBranchOffer, state: PlanState, actions: PlanActions) {
    val colors = SwitchboardTheme.colors
    val branch = offer.branch
    var confirmingFresh by remember { mutableStateOf(false) }
    val reuse = offer.start.copy(existing = ExistingBranchChoice.Reuse)
    val replace = offer.start.copy(existing = ExistingBranchChoice.Replace)
    Column(
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(colors.bgRaised)
            .padding(16.dp),
    ) {
        Text(stringResource(R.string.plan_existing_title, branch.branch), style = MaterialTheme.typography.titleSmall, color = colors.textStrong)
        Text(
            text = if (branch.changedFiles == 0 && branch.ahead == 0) {
                stringResource(R.string.plan_existing_clean)
            } else {
                listOf(
                    pluralStringResource(R.plurals.plan_existing_changed, branch.changedFiles, branch.changedFiles),
                    pluralStringResource(R.plurals.plan_existing_ahead, branch.ahead, branch.ahead),
                ).joinToString(" · ")
            },
            style = MaterialTheme.typography.bodySmall,
            color = colors.textMuted,
        )
        if (branch.main) {
            Text(stringResource(R.string.plan_existing_main), style = MaterialTheme.typography.bodySmall, color = colors.textMuted)
        }
        StartButton(
            text = stringResource(R.string.plan_existing_continue),
            starting = state.starting == reuse,
            onClick = actions::continueOnBranch,
            modifier = Modifier.fillMaxWidth(),
        )
        if (!branch.main) {
            SecondaryButton(
                text = stringResource(R.string.plan_existing_fresh),
                starting = state.starting == replace,
                onClick = { confirmingFresh = true },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        ProblemFor(state, offer.start)
        branch.sessionId?.let { sessionId ->
            SecondaryButton(
                text = stringResource(R.string.plan_issue_open_session),
                starting = false,
                onClick = { actions.openSession(sessionId) },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
    if (confirmingFresh) {
        ConfirmDialog(
            title = stringResource(R.string.plan_existing_fresh_confirm_title),
            body = stringResource(R.string.plan_existing_fresh_confirm, branch.branch),
            confirm = stringResource(R.string.plan_existing_fresh_confirm_button),
            onConfirm = {
                confirmingFresh = false
                actions.startFresh()
            },
            onDismiss = { confirmingFresh = false },
        )
    }
}
