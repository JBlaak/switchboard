package dev.jblaak.switchboard.ui.sessions

import android.content.res.Configuration
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import dev.jblaak.switchboard.R
import dev.jblaak.switchboard.theme.SwitchboardTheme
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * The snooze options as they stand when it opens, label left and time right, as the Mac's moon menu lists them;
 * Wake first while the session is snoozed. [onPick] gets a time in epoch ms, or null for Wake.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SnoozeSheet(snoozedUntil: Long?, onPick: (until: Long?) -> Unit, onClose: () -> Unit) {
    // Read when it opens, so only times still ahead are offered.
    val now = remember { ZonedDateTime.now() }
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = SwitchboardTheme.colors.bgPanel,
    ) {
        SnoozeChoices(now, snoozedUntil, onPick)
    }
}

/** "until 15:00" today, "until Wed 08:00" another day: when a snoozed row comes back. */
@Composable
fun snoozedUntilText(until: Long, now: Long): String {
    val zone = ZoneId.systemDefault()
    val locale = LocalConfiguration.current.locales[0]
    val time = snoozeTimeLabel(Instant.ofEpochMilli(until).atZone(zone), Instant.ofEpochMilli(now).atZone(zone), locale)
    return stringResource(R.string.sessions_snoozed_until, time)
}

@Composable
private fun SnoozeChoices(now: ZonedDateTime, snoozedUntil: Long?, onPick: (until: Long?) -> Unit) {
    val colors = SwitchboardTheme.colors
    val locale = LocalConfiguration.current.locales[0]
    Column(Modifier.padding(bottom = 24.dp)) {
        Text(
            text = stringResource(R.string.snooze_title),
            style = MaterialTheme.typography.titleMedium,
            color = colors.textStrong,
            modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 8.dp),
        )
        if (isSnoozed(snoozedUntil, now.toInstant().toEpochMilli())) {
            SnoozeChoice(stringResource(R.string.snooze_wake), stringResource(R.string.snooze_wake_meta), onClick = { onPick(null) })
        }
        for (option in snoozeOptions(now)) {
            SnoozeChoice(
                label = stringResource(labelOf(option.moment)),
                time = snoozeTimeLabel(option.until, now, locale),
                onClick = { onPick(option.until.toInstant().toEpochMilli()) },
            )
        }
    }
}

@Composable
private fun SnoozeChoice(label: String, time: String, onClick: () -> Unit) {
    val colors = SwitchboardTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 14.dp),
    ) {
        Text(label, style = MaterialTheme.typography.bodyLarge, color = colors.textStrong, modifier = Modifier.weight(1f))
        Text(time, style = MaterialTheme.typography.bodyMedium, color = colors.textMuted)
    }
}

private fun labelOf(moment: SnoozeMoment): Int {
    return when (moment) {
        SnoozeMoment.AfterLunch -> R.string.snooze_after_lunch
        SnoozeMoment.LaterToday -> R.string.snooze_later_today
        SnoozeMoment.ThisEvening -> R.string.snooze_this_evening
        SnoozeMoment.Tomorrow -> R.string.snooze_tomorrow
        SnoozeMoment.LaterThisWeek -> R.string.snooze_later_this_week
        SnoozeMoment.ThisWeekend -> R.string.snooze_this_weekend
        SnoozeMoment.NextWeek -> R.string.snooze_next_week
    }
}

@Preview(name = "Dark", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Preview(name = "Light", uiMode = Configuration.UI_MODE_NIGHT_NO)
@Composable
internal fun SnoozeSheetPreview() {
    val mondayMorning = ZonedDateTime.of(2026, 10, 19, 9, 0, 0, 0, ZoneId.systemDefault())
    SwitchboardTheme {
        Surface(color = SwitchboardTheme.colors.bgPanel) {
            SnoozeChoices(
                now = mondayMorning,
                snoozedUntil = mondayMorning.plusHours(6).toInstant().toEpochMilli(),
                onPick = {},
            )
        }
    }
}
