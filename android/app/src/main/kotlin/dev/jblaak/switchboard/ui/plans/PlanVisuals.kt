package dev.jblaak.switchboard.ui.plans

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.jblaak.switchboard.R
import dev.jblaak.switchboard.protocol.NodeState
import dev.jblaak.switchboard.protocol.PhonePlanPullRequest
import dev.jblaak.switchboard.protocol.PullRequestState
import dev.jblaak.switchboard.protocol.WayfinderTicketType
import dev.jblaak.switchboard.theme.SwitchboardTheme
import dev.jblaak.switchboard.ui.connected.CompassIcon
import dev.jblaak.switchboard.ui.connected.StackIcon

/** A node state's ink, as the Mac's plan diagram draws it. */
@Composable
fun nodeStateColorOf(state: NodeState): Color {
    val colors = SwitchboardTheme.colors
    return when (state) {
        NodeState.Merged, NodeState.Closed, NodeState.Done -> colors.merged
        NodeState.NotPlanned, NodeState.Locked -> colors.textFaint
        NodeState.Review -> colors.needsYou.dot
        NodeState.Draft -> colors.pinned.dot
        NodeState.Claimed -> colors.ready.dot
        NodeState.Ready -> colors.accent
    }
}

@Composable
fun nodeStateLabelOf(state: NodeState): String {
    return stringResource(
        when (state) {
            NodeState.Merged -> R.string.plan_state_merged
            NodeState.Closed -> R.string.plan_state_closed
            NodeState.Done -> R.string.plan_state_done
            NodeState.NotPlanned -> R.string.plan_state_not_planned
            NodeState.Review -> R.string.plan_state_review
            NodeState.Draft -> R.string.plan_state_draft
            NodeState.Claimed -> R.string.plan_state_claimed
            NodeState.Ready -> R.string.plan_state_ready
            NodeState.Locked -> R.string.plan_state_locked
        },
    )
}

/** A compass for a wayfinder map, a stack of levels for an epic. */
@Composable
fun PlanGlyph(wayfinder: Boolean, tint: Color, modifier: Modifier) {
    Icon(
        imageVector = if (wayfinder) CompassIcon else StackIcon,
        contentDescription = stringResource(if (wayfinder) R.string.plans_kind_map else R.string.plans_kind_epic),
        tint = tint,
        modifier = modifier,
    )
}

/** A small rounded label. */
@Composable
fun PlanChip(text: String, ink: Color, fill: Color, modifier: Modifier) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .height(22.dp)
            .clip(RoundedCornerShape(11.dp))
            .background(fill)
            .padding(horizontal = 8.dp),
    ) {
        Text(text, style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp), color = ink, maxLines = 1)
    }
}

/** `#601 +20 −4`, coloured by the PR's state: merged purple, open green, a draft yellow, closed red. */
@Composable
fun PullRequestChip(pullRequest: PhonePlanPullRequest, onClick: (() -> Unit)?) {
    val colors = SwitchboardTheme.colors
    val ink = when {
        pullRequest.state == PullRequestState.Merged -> colors.merged
        pullRequest.state == PullRequestState.Closed -> colors.danger
        pullRequest.draft -> colors.pinned.ink
        else -> colors.running.ink
    }
    val number = if (pullRequest.draft && pullRequest.state == PullRequestState.Open) {
        stringResource(R.string.plan_pr_draft, pullRequest.number)
    } else {
        stringResource(R.string.plan_number, pullRequest.number)
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier
            .height(22.dp)
            .clip(RoundedCornerShape(11.dp))
            .background(colors.bgBase)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 8.dp),
    ) {
        Text(number, style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp), color = ink, maxLines = 1)
        Text(
            stringResource(R.string.plan_pr_lines, pullRequest.additions, pullRequest.deletions),
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp),
            color = colors.textMuted,
            maxLines = 1,
        )
    }
}

@Composable
fun TicketChip(type: WayfinderTicketType) {
    val colors = SwitchboardTheme.colors
    val label = stringResource(
        when (type) {
            WayfinderTicketType.Research -> R.string.plan_ticket_research
            WayfinderTicketType.Prototype -> R.string.plan_ticket_prototype
            WayfinderTicketType.Grilling -> R.string.plan_ticket_grilling
            WayfinderTicketType.Task -> R.string.plan_ticket_task
        },
    )
    PlanChip(label, ink = colors.remote.ink, fill = colors.remote.fill, modifier = Modifier)
}

/** A green dot and "running": a session owns the issue. */
@Composable
fun RunningMark() {
    val colors = SwitchboardTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        Box(
            Modifier
                .size(7.dp)
                .clip(RoundedCornerShape(50))
                .background(colors.running.dot),
        )
        Text(
            stringResource(R.string.plan_running),
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp),
            color = colors.running.ink,
        )
    }
}

/** "https://github.com/jblaak/switchboard/pull/601". */
fun pullRequestUrlOf(repository: String, number: Int): String = "https://github.com/$repository/pull/$number"
