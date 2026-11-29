package dev.jblaak.switchboard.ui.plans

import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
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
import dev.jblaak.switchboard.protocol.PhonePlanSection
import dev.jblaak.switchboard.protocol.PhonePlanSummary
import dev.jblaak.switchboard.protocol.PlanSectionKind
import dev.jblaak.switchboard.theme.SwitchboardTheme

/** The Plans tab: pinned plans first, then each project's, each a row with its progress. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlansScreen(state: PlansState, onRefresh: () -> Unit, onPlanClick: (PhonePlanSummary) -> Unit) {
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        PullToRefreshBox(
            isRefreshing = state is PlansState.Listed && state.refreshing,
            onRefresh = onRefresh,
            modifier = Modifier.safeDrawingPadding(),
        ) {
            LazyColumn(contentPadding = PaddingValues(bottom = 24.dp), modifier = Modifier.fillMaxSize()) {
                item(key = "header") { PlansHeader() }
                when (state) {
                    PlansState.Loading -> item(key = "loading") { PlansLoading(Modifier.animateItem()) }
                    PlansState.MacTooOld -> item(key = "too-old") {
                        PlansMessage(
                            title = stringResource(R.string.plans_mac_too_old_title),
                            body = stringResource(R.string.plan_mac_too_old),
                            modifier = Modifier.animateItem(),
                        )
                    }
                    is PlansState.Listed -> listed(state, onPlanClick)
                }
            }
        }
    }
}

private fun LazyListScope.listed(state: PlansState.Listed, onPlanClick: (PhonePlanSummary) -> Unit) {
    state.error?.let { error ->
        item(key = "error") { MutedLine(stringResource(R.string.plans_error, error), Modifier.animateItem()) }
    }
    if (state.error == null && state.isEmpty) {
        item(key = "empty") {
            PlansMessage(
                title = stringResource(R.string.plans_empty_title),
                body = stringResource(R.string.plans_empty),
                modifier = Modifier.animateItem(),
            )
        }
    }
    for (section in state.sections) {
        if (section.plans.isEmpty() && section.error == null) continue
        val sectionKey = "${section.kind}:${section.projectPath}"
        item(key = "section-$sectionKey") { SectionTitle(section.title, Modifier.animateItem()) }
        section.error?.let { error ->
            item(key = "section-error-$sectionKey") { MutedLine(error, Modifier.animateItem()) }
        }
        items(section.plans, key = { "$sectionKey/${it.repository}#${it.number}" }) { plan ->
            PlanRow(
                plan,
                onClick = { onPlanClick(plan) },
                modifier = Modifier
                    .animateItem()
                    .padding(horizontal = 12.dp, vertical = 4.dp),
            )
        }
        item(key = "gap-$sectionKey") { Box(Modifier.height(12.dp)) }
    }
}

@Composable
private fun PlansHeader() {
    Text(
        text = stringResource(R.string.plans_title),
        style = MaterialTheme.typography.headlineMedium,
        color = SwitchboardTheme.colors.textStrong,
        modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 22.dp, bottom = 16.dp),
    )
}

@Composable
private fun PlansLoading(modifier: Modifier) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier.padding(horizontal = 20.dp, vertical = 24.dp),
    ) {
        CircularProgressIndicator(Modifier.size(18.dp), color = SwitchboardTheme.colors.accent, strokeWidth = 2.dp)
        Text(stringResource(R.string.plans_loading), style = MaterialTheme.typography.bodyMedium, color = SwitchboardTheme.colors.textMuted)
    }
}

@Composable
private fun PlansMessage(title: String, body: String, modifier: Modifier) {
    Column(modifier.padding(horizontal = 20.dp, vertical = 24.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, color = SwitchboardTheme.colors.textStrong)
        Text(body, style = MaterialTheme.typography.bodyMedium, color = SwitchboardTheme.colors.textMuted)
    }
}

@Composable
private fun MutedLine(text: String, modifier: Modifier) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = SwitchboardTheme.colors.textMuted,
        modifier = modifier.padding(horizontal = 20.dp, vertical = 4.dp),
    )
}

@Composable
private fun SectionTitle(title: String, modifier: Modifier) {
    Text(
        text = title.uppercase(),
        style = MaterialTheme.typography.labelSmall,
        color = SwitchboardTheme.colors.textMuted,
        modifier = modifier.padding(start = 20.dp, end = 20.dp, bottom = 4.dp),
    )
}

@Composable
private fun PlanRow(plan: PhonePlanSummary, onClick: () -> Unit, modifier: Modifier) {
    val colors = SwitchboardTheme.colors
    val progress = progressOf(plan)
    Row(
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(colors.bgPanel)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        PlanGlyph(plan.wayfinder, tint = if (plan.wayfinder) colors.remote.ink else colors.accent, modifier = Modifier.padding(top = 1.dp).size(20.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                text = plan.title,
                style = MaterialTheme.typography.titleSmall,
                color = colors.textStrong,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = "${stringResource(R.string.plan_number, plan.number)} · ${progressText(progress)}",
                    style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp),
                    color = colors.textMuted,
                    maxLines = 1,
                )
            }
            if (progress !is PlanProgress.Tickets && plan.total > 0) {
                LinearProgressIndicator(
                    progress = { plan.done.toFloat() / plan.total },
                    color = colors.accent,
                    trackColor = colors.line,
                    gapSize = 0.dp,
                    drawStopIndicator = {},
                    modifier = Modifier
                        .padding(top = 4.dp)
                        .fillMaxWidth()
                        .height(3.dp)
                        .clip(RoundedCornerShape(2.dp)),
                )
            }
        }
    }
}

@Composable
private fun progressText(progress: PlanProgress): String {
    return when (progress) {
        is PlanProgress.OnLevel -> stringResource(R.string.plans_progress_level, progress.level, progress.done, progress.total)
        is PlanProgress.Counted -> stringResource(R.string.plans_progress_cleared, progress.done, progress.total)
        is PlanProgress.Tickets -> pluralStringResource(R.plurals.plans_progress_map, progress.open, progress.open)
    }
}

@Preview(name = "Dark", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Preview(name = "Light", uiMode = Configuration.UI_MODE_NIGHT_NO)
@Composable
internal fun PlansScreenPreview() {
    val path = "/Users/joris/Development/JBlaak/switchboard"
    SwitchboardTheme {
        PlansScreen(
            state = PlansState.Listed(
                sections = listOf(
                    PhonePlanSection(
                        PlanSectionKind.Pinned,
                        "Pinned",
                        projectPath = null,
                        plans = listOf(PhonePlanSummary("jblaak/switchboard", 540, "Plans on the Android app", false, path, 2, 3, 3, 7)),
                    ),
                    PhonePlanSection(
                        PlanSectionKind.Project,
                        "switchboard",
                        projectPath = path,
                        plans = listOf(
                            PhonePlanSummary("jblaak/switchboard", 420, "Merge manager", true, path, null, 0, 8, 10),
                            PhonePlanSummary("jblaak/switchboard", 338, "Session tray", false, path, null, 2, 6, 6),
                        ),
                    ),
                    PhonePlanSection(
                        PlanSectionKind.Project,
                        "james",
                        projectPath = "/Users/joris/Development/james",
                        plans = emptyList(),
                        error = "GitHub's rate limit is spent until 14:05",
                    ),
                ),
                error = null,
                refreshing = false,
            ),
            onRefresh = {},
            onPlanClick = {},
        )
    }
}

@Preview(name = "Mac too old", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Composable
internal fun PlansScreenMacTooOldPreview() {
    SwitchboardTheme {
        PlansScreen(state = PlansState.MacTooOld, onRefresh = {}, onPlanClick = {})
    }
}

@Preview(name = "Empty", uiMode = Configuration.UI_MODE_NIGHT_NO)
@Composable
internal fun PlansScreenEmptyPreview() {
    SwitchboardTheme {
        PlansScreen(state = PlansState.Listed(emptyList(), error = null, refreshing = false), onRefresh = {}, onPlanClick = {})
    }
}
