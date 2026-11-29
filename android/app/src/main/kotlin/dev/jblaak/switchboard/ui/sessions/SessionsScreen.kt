package dev.jblaak.switchboard.ui.sessions

import android.content.res.Configuration
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.jblaak.switchboard.R
import dev.jblaak.switchboard.protocol.ErrandKind
import dev.jblaak.switchboard.protocol.MacBattery
import dev.jblaak.switchboard.theme.StatusColors
import dev.jblaak.switchboard.theme.SwitchboardTheme
import dev.jblaak.switchboard.ui.connected.AddIcon
import dev.jblaak.switchboard.ui.connected.ArchiveIcon
import dev.jblaak.switchboard.ui.connected.DownIcon
import dev.jblaak.switchboard.ui.connected.LaptopIcon
import dev.jblaak.switchboard.ui.connected.MoonIcon
import dev.jblaak.switchboard.ui.connected.MoreIcon
import dev.jblaak.switchboard.ui.connected.PaperPlaneIcon
import dev.jblaak.switchboard.ui.connected.PatchFigure
import dev.jblaak.switchboard.ui.connected.PhoneIcon
import dev.jblaak.switchboard.ui.connected.WrenchIcon
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import nl.jblaak.patch.PatchMood
import nl.jblaak.patch.PatchMove
import nl.jblaak.patch.PatchScene
import nl.jblaak.patch.PatchTime
import nl.jblaak.patch.rememberPatchState

/** How the link stands, for the line under the title. */
enum class LinkStatus { Connected, Reconnecting, Offline }

/**
 * The session list. A row swipes left to archive and, on a Mac that takes it ([snoozable]), right to the snooze
 * sheet; [onArchive] and [onSnooze] say whether it went, so a row that didn't comes back.
 */
@Composable
fun SessionsScreen(
    list: SessionList,
    /** Epoch ms, from [rememberMinuteClock], as [list] was laid out. */
    now: Long,
    macName: String,
    macBattery: MacBattery?,
    linkStatus: LinkStatus,
    snoozable: Boolean,
    onSessionClick: (row: SessionRow) -> Unit,
    /** With the middle of the row, in window coordinates, for the confetti. */
    onArchive: (row: SessionRow, from: Offset) -> Boolean,
    /** A time in epoch ms, or null to wake. */
    onSnooze: (row: SessionRow, until: Long?) -> Boolean,
    onAskPatchClick: () -> Unit,
    onMenuClick: () -> Unit,
) {
    var errandsOpen by remember { mutableStateOf(false) }
    var snoozedOpen by remember { mutableStateOf(false) }
    var snoozeTarget by remember { mutableStateOf<SessionRow?>(null) }
    val actions = RowActions(
        snoozable = snoozable,
        snoozingId = snoozeTarget?.id,
        onArchive = onArchive,
        onSnoozeAsked = { row -> snoozeTarget = row },
    )
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Box(Modifier.safeDrawingPadding()) {
            LazyColumn(
                contentPadding = PaddingValues(bottom = 104.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                item(key = "header") { SessionsHeader(macName, macBattery, linkStatus, onMenuClick) }
                item(key = "counts") { StatusCounts(list) }
                if (list.isEmpty) {
                    item(key = "empty") { EmptySessions() }
                }
                section(SessionStatus.NeedsYou, list.needsYou, now, actions, onSessionClick)
                section(SessionStatus.Working, list.working, now, actions, onSessionClick)
                section(SessionStatus.Ready, list.ready, now, actions, onSessionClick)
                if (list.errands.isNotEmpty()) {
                    item(key = "errands") { ErrandsChip(list, onClick = { errandsOpen = true }, modifier = Modifier.animateItem()) }
                }
                snoozedFold(
                    rows = list.snoozed,
                    open = snoozedOpen,
                    now = now,
                    snoozable = snoozable,
                    onToggle = { snoozedOpen = !snoozedOpen },
                    onSessionClick = onSessionClick,
                    onWake = { row -> onSnooze(row, null) },
                )
            }
            ExtendedFloatingActionButton(
                onClick = onAskPatchClick,
                icon = { Icon(AddIcon, contentDescription = null, modifier = Modifier.size(20.dp)) },
                text = { Text(stringResource(R.string.sessions_ask_patch), style = MaterialTheme.typography.labelLarge) },
                shape = RoundedCornerShape(18.dp),
                containerColor = SwitchboardTheme.colors.accent,
                contentColor = SwitchboardTheme.colors.onAccent,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 16.dp, bottom = 16.dp),
            )
        }
    }
    if (errandsOpen && list.errands.isNotEmpty()) {
        ErrandsSheet(
            errands = list.errands,
            onErrandClick = { row ->
                errandsOpen = false
                onSessionClick(row)
            },
            onClose = { errandsOpen = false },
        )
    }
    snoozeTarget?.let { row ->
        SnoozeSheet(
            snoozedUntil = row.snoozedUntil,
            onPick = { until ->
                onSnooze(row, until)
                snoozeTarget = null
            },
            onClose = { snoozeTarget = null },
        )
    }
}

/** What a row's swipes do; [snoozingId] is the row whose snooze sheet is open, held swiped out meanwhile. */
private class RowActions(
    val snoozable: Boolean,
    val snoozingId: String?,
    val onArchive: (row: SessionRow, from: Offset) -> Boolean,
    val onSnoozeAsked: (row: SessionRow) -> Unit,
)

/** The time now, epoch ms, ticking each minute: elapsed labels move on and a passed snooze comes back. */
@Composable
internal fun rememberMinuteClock(): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(1.minutes)
            now = System.currentTimeMillis()
        }
    }
    return now
}

@Composable
private fun SessionsHeader(macName: String, macBattery: MacBattery?, linkStatus: LinkStatus, onMenuClick: () -> Unit) {
    val colors = SwitchboardTheme.colors
    val mood = if (linkStatus == LinkStatus.Connected) PatchMood.Calm else PatchMood.Worried
    val scene = PatchScene(PatchMove.Wave, mood, line = "", PatchTime.Day, sky = null)
    val patch = rememberPatchState(scene)
    LaunchedEffect(mood) {
        if (patch.scene != scene) patch.appear(scene)
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier.padding(start = 14.dp, end = 8.dp, top = 8.dp, bottom = 12.dp),
    ) {
        PatchFigure(state = patch, size = 60.dp, modifier = Modifier)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                text = stringResource(R.string.sessions_title),
                style = MaterialTheme.typography.headlineMedium,
                color = colors.textStrong,
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Dot(
                    color = when (linkStatus) {
                        LinkStatus.Connected -> colors.running.dot
                        LinkStatus.Reconnecting -> colors.pinned.dot
                        LinkStatus.Offline -> colors.textFaint
                    },
                    size = 8,
                )
                val link = stringResource(
                    when (linkStatus) {
                        LinkStatus.Connected -> R.string.sessions_link_connected
                        LinkStatus.Reconnecting -> R.string.sessions_link_reconnecting
                        LinkStatus.Offline -> R.string.sessions_link_offline
                    },
                    macName,
                )
                Text(
                    // Only while connected: a level heard before a drop may be stale.
                    text = if (linkStatus == LinkStatus.Connected && macBattery != null) {
                        stringResource(
                            if (macBattery.charging) R.string.sessions_mac_battery_charging else R.string.sessions_mac_battery,
                            link,
                            macBattery.percent,
                        )
                    } else {
                        link
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textMuted,
                )
            }
        }
        IconButton(onClick = onMenuClick, modifier = Modifier.size(48.dp)) {
            Icon(
                MoreIcon,
                contentDescription = stringResource(R.string.sessions_menu),
                tint = colors.textDim,
                modifier = Modifier.size(22.dp),
            )
        }
    }
}

@Composable
private fun StatusCounts(list: SessionList) {
    val colors = SwitchboardTheme.colors
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 16.dp),
    ) {
        if (list.needsYou.isNotEmpty()) {
            CountChip(pluralStringResource(R.plurals.sessions_count_needs_you, list.needsYou.size, list.needsYou.size), colors.needsYou)
        }
        if (list.working.isNotEmpty()) {
            CountChip(pluralStringResource(R.plurals.sessions_count_working, list.working.size, list.working.size), colors.running)
        }
        if (list.ready.isNotEmpty()) {
            CountChip(pluralStringResource(R.plurals.sessions_count_ready, list.ready.size, list.ready.size), colors.ready)
        }
    }
}

@Composable
private fun CountChip(text: String, status: StatusColors) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .height(32.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(status.fill)
            .padding(horizontal = 14.dp),
    ) {
        Text(text, style = MaterialTheme.typography.labelMedium, color = status.ink)
    }
}

@Composable
private fun ErrandsChip(list: SessionList, onClick: () -> Unit, modifier: Modifier) {
    val colors = SwitchboardTheme.colors
    val needingYou = list.errandsNeedingYou
    val text = if (needingYou > 0) {
        pluralStringResource(R.plurals.sessions_count_needs_you, needingYou, needingYou)
    } else {
        pluralStringResource(R.plurals.sessions_errands_count, list.errands.size, list.errands.size)
    }
    val fill = if (needingYou > 0) colors.needsYou.fill else colors.bgPanel
    val ink = if (needingYou > 0) colors.needsYou.ink else colors.textMuted
    Box(modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp)) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .height(32.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(fill)
                .clickable(onClick = onClick)
                .padding(horizontal = 14.dp),
        ) {
            Icon(WrenchIcon, contentDescription = null, tint = ink, modifier = Modifier.size(14.dp))
            Text(text, style = MaterialTheme.typography.labelMedium, color = ink)
        }
    }
}

/** Every errand, one row each; tapping one opens its session as a row in the list does. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ErrandsSheet(errands: List<SessionRow>, onErrandClick: (SessionRow) -> Unit, onClose: () -> Unit) {
    val colors = SwitchboardTheme.colors
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.bgPanel,
    ) {
        Text(
            text = stringResource(R.string.sessions_errands_title),
            style = MaterialTheme.typography.titleMedium,
            color = colors.textStrong,
            modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 8.dp),
        )
        LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
            items(errands, key = { it.id }) { row ->
                ErrandSheetRow(row, onClick = { onErrandClick(row) })
            }
        }
    }
}

@Composable
private fun ErrandSheetRow(row: SessionRow, onClick: () -> Unit) {
    val colors = SwitchboardTheme.colors
    val errand = row.errand ?: return
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 12.dp),
    ) {
        ErrandIcon(
            errand.kind,
            tint = if (errand.needsYou) colors.needsYou.dot else colors.textDim,
            modifier = Modifier.size(18.dp),
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(
                text = stringResource(R.string.sessions_errand_title, errand.number, errand.doing),
                style = MaterialTheme.typography.titleSmall,
                color = if (errand.needsYou) colors.needsYou.ink else colors.textStrong,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = errand.repository,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** A wrench for a fix, a paper plane for a nudge. */
@Composable
private fun ErrandIcon(kind: ErrandKind, tint: Color, modifier: Modifier) {
    Icon(
        imageVector = if (kind == ErrandKind.Fix) WrenchIcon else PaperPlaneIcon,
        contentDescription = stringResource(if (kind == ErrandKind.Fix) R.string.sessions_errand_fix else R.string.sessions_errand_nudge),
        tint = tint,
        modifier = modifier,
    )
}

@Composable
private fun EmptySessions() {
    Text(
        text = stringResource(R.string.sessions_empty),
        style = MaterialTheme.typography.bodyMedium,
        color = SwitchboardTheme.colors.textMuted,
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 24.dp),
    )
}

private fun LazyListScope.section(
    status: SessionStatus,
    rows: List<SessionRow>,
    now: Long,
    actions: RowActions,
    onSessionClick: (SessionRow) -> Unit,
) {
    if (rows.isEmpty()) return
    item(key = "section-$status") {
        SectionTitle(status, Modifier.animateItem())
    }
    items(rows, key = { it.id }) { row ->
        SwipeableRow(
            row = row,
            actions = actions,
            modifier = Modifier
                .animateItem()
                .padding(horizontal = 12.dp, vertical = 4.dp),
        ) {
            if (row.status == SessionStatus.NeedsYou) {
                NeedsYouRow(row, now, onClick = { onSessionClick(row) }, modifier = Modifier)
            } else {
                CompactRow(row, onClick = { onSessionClick(row) }, modifier = Modifier)
            }
        }
    }
    item(key = "gap-$status") { Spacer(Modifier.height(16.dp)) }
}

/**
 * A row that swipes left to archive and right to snooze. The snooze swipe doesn't take the row away by itself: it
 * stays out while the sheet is open and comes back when the sheet goes without a pick.
 */
@Composable
private fun SwipeableRow(row: SessionRow, actions: RowActions, modifier: Modifier, content: @Composable () -> Unit) {
    val state = rememberSwipeToDismissBoxState()
    val scope = rememberCoroutineScope()
    var middle by remember { mutableStateOf(Offset.Zero) }
    val snoozeOpen = actions.snoozingId == row.id
    LaunchedEffect(snoozeOpen) {
        if (!snoozeOpen && state.currentValue == SwipeToDismissBoxValue.StartToEnd) state.reset()
    }
    val archiveLabel = stringResource(R.string.sessions_swipe_archive)
    val snoozeLabel = stringResource(R.string.sessions_swipe_snooze)
    SwipeToDismissBox(
        state = state,
        backgroundContent = { SwipeBackground(state.dismissDirection) },
        modifier = modifier
            .onGloballyPositioned { middle = it.boundsInWindow().center }
            .semantics {
                customActions = listOfNotNull(
                    CustomAccessibilityAction(archiveLabel) { actions.onArchive(row, middle) },
                    if (actions.snoozable) {
                        CustomAccessibilityAction(snoozeLabel) {
                            actions.onSnoozeAsked(row)
                            true
                        }
                    } else {
                        null
                    },
                )
            },
        enableDismissFromStartToEnd = actions.snoozable,
        onDismiss = { direction ->
            when (direction) {
                SwipeToDismissBoxValue.EndToStart -> if (!actions.onArchive(row, middle)) scope.launch { state.reset() }
                SwipeToDismissBoxValue.StartToEnd -> actions.onSnoozeAsked(row)
                SwipeToDismissBoxValue.Settled -> Unit
            }
        },
    ) {
        content()
    }
}

/** Under a swiped row: red with the archive box going left, the moon going right. */
@Composable
private fun SwipeBackground(direction: SwipeToDismissBoxValue) {
    if (direction == SwipeToDismissBoxValue.Settled) return
    val colors = SwitchboardTheme.colors
    val archiving = direction == SwipeToDismissBoxValue.EndToStart
    Box(
        contentAlignment = if (archiving) Alignment.CenterEnd else Alignment.CenterStart,
        modifier = Modifier
            .fillMaxSize()
            .clip(MaterialTheme.shapes.medium)
            .background(if (archiving) colors.danger else colors.remote.fill)
            .padding(horizontal = 22.dp),
    ) {
        Icon(
            imageVector = if (archiving) ArchiveIcon else MoonIcon,
            contentDescription = null,
            tint = if (archiving) colors.bgBase else colors.remote.ink,
            modifier = Modifier.size(22.dp),
        )
    }
}

/** At the end of the list: "Snoozed · 3", unfolding into the snoozed rows, each with when it comes back. */
private fun LazyListScope.snoozedFold(
    rows: List<SessionRow>,
    open: Boolean,
    now: Long,
    snoozable: Boolean,
    onToggle: () -> Unit,
    onSessionClick: (SessionRow) -> Unit,
    onWake: (SessionRow) -> Unit,
) {
    if (rows.isEmpty()) return
    item(key = "snoozed") { SnoozedLine(rows.size, open, onToggle, Modifier.animateItem()) }
    if (!open) return
    items(rows, key = { it.id }) { row ->
        SnoozedRow(
            row = row,
            now = now,
            snoozable = snoozable,
            onClick = { onSessionClick(row) },
            onWake = { onWake(row) },
            modifier = Modifier
                .animateItem()
                .padding(horizontal = 12.dp, vertical = 4.dp),
        )
    }
}

@Composable
private fun SnoozedLine(count: Int, open: Boolean, onToggle: () -> Unit, modifier: Modifier) {
    val colors = SwitchboardTheme.colors
    val turn by animateFloatAsState(if (open) 180f else 0f, label = "snoozed fold")
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .fillMaxWidth()
            .clickable(
                onClickLabel = stringResource(if (open) R.string.sessions_snoozed_hide else R.string.sessions_snoozed_show),
                onClick = onToggle,
            )
            .padding(horizontal = 20.dp, vertical = 12.dp),
    ) {
        Icon(MoonIcon, contentDescription = null, tint = colors.textFaint, modifier = Modifier.size(16.dp))
        Text(
            text = stringResource(R.string.sessions_snoozed, count),
            style = MaterialTheme.typography.labelMedium,
            color = colors.textMuted,
            modifier = Modifier.weight(1f),
        )
        Icon(DownIcon, contentDescription = null, tint = colors.textFaint, modifier = Modifier.size(16.dp).rotate(turn))
    }
}

@Composable
private fun SnoozedRow(row: SessionRow, now: Long, snoozable: Boolean, onClick: () -> Unit, onWake: () -> Unit, modifier: Modifier) {
    val colors = SwitchboardTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(colors.bgPanel)
            .clickable(onClick = onClick)
            .padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
    ) {
        Icon(MoonIcon, contentDescription = null, tint = colors.remote.dot, modifier = Modifier.size(18.dp))
        Column(Modifier.weight(1f).padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            RowTitle(row, MaterialTheme.typography.titleSmall)
            Text(
                text = "${row.remote ?: row.project} · ${row.snoozedUntil?.let { snoozedUntilText(it, now) }.orEmpty()}",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (snoozable) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .height(32.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.remote.fill)
                    .clickable(onClick = onWake)
                    .padding(horizontal = 14.dp),
            ) {
                Text(stringResource(R.string.snooze_wake), style = MaterialTheme.typography.labelMedium, color = colors.remote.ink)
            }
        }
    }
}

@Composable
private fun SectionTitle(status: SessionStatus, modifier: Modifier) {
    Text(
        text = stringResource(
            when (status) {
                SessionStatus.NeedsYou -> R.string.sessions_section_needs_you
                SessionStatus.Working -> R.string.sessions_section_working
                SessionStatus.Ready -> R.string.sessions_section_ready
            },
        ).uppercase(),
        style = MaterialTheme.typography.labelSmall,
        color = statusColorsOf(status).ink,
        modifier = modifier.padding(start = 20.dp, end = 20.dp, bottom = 4.dp),
    )
}

@Composable
private fun NeedsYouRow(row: SessionRow, now: Long, onClick: () -> Unit, modifier: Modifier) {
    val colors = SwitchboardTheme.colors
    Row(
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(colors.bgRaised)
            .clickable(onClick = onClick)
            .padding(16.dp),
    ) {
        if (row.errand != null) {
            ErrandIcon(row.errand.kind, tint = colors.needsYou.dot, modifier = Modifier.padding(top = 2.dp).size(18.dp))
        } else {
            Dot(colors.needsYou.dot, size = 10, modifier = Modifier.padding(top = 7.dp))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            RowTitle(row, MaterialTheme.typography.titleMedium)
            Text(
                text = if (row.errand != null) {
                    stringResource(R.string.sessions_errand_meta, row.project, waitingText(row.waiting))
                } else {
                    "${row.project} · ${waitingText(row.waiting)}"
                },
                style = MaterialTheme.typography.bodySmall,
                color = colors.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.padding(top = 8.dp),
            ) {
                if (row.waiting is Waiting.Questions) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .height(26.dp)
                            .clip(RoundedCornerShape(13.dp))
                            .background(colors.needsYou.fill)
                            .padding(horizontal = 10.dp),
                    ) {
                        Text(
                            stringResource(R.string.sessions_answer),
                            style = MaterialTheme.typography.labelMedium.copy(fontSize = 12.sp),
                            color = colors.needsYou.ink,
                        )
                    }
                }
                PlaceLabel(row.place)
            }
        }
        Text(
            text = elapsedLabelOrNull(row.changedAt, now) ?: stringResource(R.string.sessions_elapsed_now),
            style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp),
            color = colors.textFaint,
        )
    }
}

@Composable
private fun CompactRow(row: SessionRow, onClick: () -> Unit, modifier: Modifier) {
    val colors = SwitchboardTheme.colors
    val status = statusColorsOf(row.status)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(colors.bgPanel)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        if (row.status == SessionStatus.Working) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.size(18.dp)) {
                Dot(status.dot.copy(alpha = 0.18f), size = 18)
                Dot(status.dot, size = 10)
            }
        } else {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.size(18.dp)) { Dot(status.dot, size = 10) }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            RowTitle(row, MaterialTheme.typography.titleSmall)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = "${row.remote ?: row.project} ·",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                PlaceLabel(row.place)
            }
        }
    }
}

@Composable
private fun RowTitle(row: SessionRow, style: androidx.compose.ui.text.TextStyle) {
    val colors = SwitchboardTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            text = row.name,
            style = style,
            color = colors.textStrong,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (row.remote != null) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .height(20.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(colors.remote.fill)
                    .padding(horizontal = 7.dp),
            ) {
                Text(
                    stringResource(R.string.sessions_ssh),
                    style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp, letterSpacing = 0.5.sp),
                    color = colors.remote.ink,
                )
            }
        }
    }
}

@Composable
private fun PlaceLabel(place: TerminalPlace) {
    val colors = SwitchboardTheme.colors
    val here = place == TerminalPlace.ThisPhone
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        Icon(
            imageVector = placeIconOf(place),
            contentDescription = null,
            tint = if (here) colors.accent else colors.textFaint,
            modifier = Modifier.size(13.dp),
        )
        Text(
            text = placeText(place),
            style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp),
            color = if (here) colors.accent else colors.textFaint,
            maxLines = 1,
        )
    }
}

fun placeIconOf(place: TerminalPlace): ImageVector = if (place == TerminalPlace.Mac) LaptopIcon else PhoneIcon

@Composable
fun placeText(place: TerminalPlace): String {
    return when (place) {
        TerminalPlace.Mac -> stringResource(R.string.sessions_place_mac)
        TerminalPlace.ThisPhone -> stringResource(R.string.sessions_place_this_phone)
        is TerminalPlace.OtherPhone -> stringResource(R.string.sessions_place_other_phone, place.name)
    }
}

@Composable
private fun waitingText(waiting: Waiting?): String {
    return when (waiting) {
        is Waiting.Questions -> pluralStringResource(R.plurals.sessions_questions_waiting, waiting.count, waiting.count)
        Waiting.Terminal -> stringResource(R.string.sessions_waiting_terminal)
        null -> stringResource(R.string.sessions_section_needs_you)
    }
}

@Composable
fun statusColorsOf(status: SessionStatus): StatusColors {
    val colors = SwitchboardTheme.colors
    return when (status) {
        SessionStatus.NeedsYou -> colors.needsYou
        SessionStatus.Working -> colors.running
        SessionStatus.Ready -> colors.ready
    }
}

@Composable
fun Dot(color: Color, size: Int, modifier: Modifier = Modifier) {
    Box(
        modifier
            .size(size.dp)
            .clip(CircleShape)
            .background(color),
    )
}

@Preview(name = "Dark", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Preview(name = "Light", uiMode = Configuration.UI_MODE_NIGHT_NO)
@Composable
internal fun SessionsScreenPreview() {
    val now = System.currentTimeMillis()
    val stuckNudge = previewRow("7", "Nudge the reviewer on #398", "switchboard", SessionStatus.NeedsYou, Waiting.Terminal, TerminalPlace.Mac, now)
        .copy(errand = Errand(ErrandKind.Nudge, 398, "jblaak/switchboard", "stopped", needsYou = true))
    SwitchboardTheme {
        SessionsScreen(
            now = now,
            list = SessionList(
                needsYou = listOf(
                    previewRow("1", "Phone access pairing flow", "switchboard", SessionStatus.NeedsYou, Waiting.Questions(3), TerminalPlace.Mac, now - 2.minutes.inWholeMilliseconds),
                    previewRow("2", "Citius reconnect after sleep", "kmm-sessionmanager", SessionStatus.NeedsYou, Waiting.Terminal, TerminalPlace.Mac, now - 9.minutes.inWholeMilliseconds),
                    stuckNudge,
                ),
                working = listOf(
                    previewRow("3", "Release notes for v2.8.2", "switchboard", SessionStatus.Working, null, TerminalPlace.ThisPhone, now),
                    previewRow("4", "Runner disk cleanup", "ci-runner-bootstrap", SessionStatus.Working, null, TerminalPlace.Mac, now).copy(remote = "ci-mini"),
                ),
                ready = listOf(
                    previewRow("5", "Grill follow-ups from #192", "switchboard", SessionStatus.Ready, null, TerminalPlace.OtherPhone("Pixel 8"), now),
                ),
                errands = listOf(
                    previewRow("6", "Fix checks on #431", "switchboard", SessionStatus.Working, null, TerminalPlace.Mac, now)
                        .copy(errand = Errand(ErrandKind.Fix, 431, "jblaak/switchboard", "fixing checks", needsYou = false)),
                    stuckNudge,
                ),
                snoozed = previewSnoozed(now),
            ),
            macName = "joris-mbp.local",
            macBattery = MacBattery(percent = 37, charging = true),
            linkStatus = LinkStatus.Connected,
            snoozable = true,
            onSessionClick = {},
            onArchive = { _, _ -> true },
            onSnooze = { _, _ -> true },
            onAskPatchClick = {},
            onMenuClick = {},
        )
    }
}

@Preview(name = "Empty dark", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Preview(name = "Empty light", uiMode = Configuration.UI_MODE_NIGHT_NO)
@Composable
internal fun SessionsScreenEmptyPreview() {
    SwitchboardTheme {
        SessionsScreen(
            list = SessionList(emptyList(), emptyList(), emptyList(), snoozed = emptyList()),
            now = System.currentTimeMillis(),
            macName = "joris-mbp.local",
            macBattery = null,
            linkStatus = LinkStatus.Reconnecting,
            snoozable = true,
            onSessionClick = {},
            onArchive = { _, _ -> true },
            onSnooze = { _, _ -> true },
            onAskPatchClick = {},
            onMenuClick = {},
        )
    }
}

@Preview(name = "Snoozed dark", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Preview(name = "Snoozed light", uiMode = Configuration.UI_MODE_NIGHT_NO)
@Composable
internal fun SnoozedFoldPreview() {
    val now = System.currentTimeMillis()
    val rows = previewSnoozed(now)
    SwitchboardTheme {
        Surface(color = MaterialTheme.colorScheme.background) {
            Column(Modifier.padding(vertical = 8.dp)) {
                SnoozedLine(rows.size, open = true, onToggle = {}, modifier = Modifier)
                for (row in rows) {
                    SnoozedRow(
                        row = row,
                        now = now,
                        snoozable = true,
                        onClick = {},
                        onWake = {},
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                    )
                }
            }
        }
    }
}

private fun previewSnoozed(now: Long): List<SessionRow> {
    return listOf(
        previewRow("8", "Bump Patch to v0.13", "switchboard", SessionStatus.Ready, null, TerminalPlace.Mac, now)
            .copy(snoozedUntil = now + 2.hours.inWholeMilliseconds),
        previewRow("9", "Flaky e2e on CI", "switchboard", SessionStatus.NeedsYou, Waiting.Terminal, TerminalPlace.Mac, now)
            .copy(snoozedUntil = now + 3.days.inWholeMilliseconds),
    )
}

private fun previewRow(
    id: String,
    name: String,
    project: String,
    status: SessionStatus,
    waiting: Waiting?,
    place: TerminalPlace,
    changedAt: Long,
): SessionRow {
    return SessionRow(id, name, project, remote = null, status, waiting, place, changedAt, snoozedUntil = null)
}
