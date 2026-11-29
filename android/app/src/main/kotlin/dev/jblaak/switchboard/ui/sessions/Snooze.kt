package dev.jblaak.switchboard.ui.sessions

import java.time.DayOfWeek
import java.time.ZonedDateTime
import java.time.format.TextStyle
import java.util.Locale

/**
 * Snoozing a session: keeping its row out of the list until a set time, as the Mac's moon does
 * (`src/domain/session/snooze.ts`, whose rules these are).
 *
 * The options are fixed moments in local time, offered only while they are still ahead. A time another option
 * already offers is not offered twice, so on a Friday afternoon "This evening" stands for the weekend too, and on
 * a Sunday "Tomorrow" stands for next week.
 */
enum class SnoozeMoment { AfterLunch, LaterToday, ThisEvening, Tomorrow, LaterThisWeek, ThisWeekend, NextWeek }

data class SnoozeOption(val moment: SnoozeMoment, val until: ZonedDateTime)

/** The snooze options open at [now], earliest first, in [now]'s zone. */
fun snoozeOptions(now: ZonedDateTime): List<SnoozeOption> {
    val candidates = listOf(
        SnoozeMoment.AfterLunch to at(now, days = 0, hours = 12, minutes = 30),
        SnoozeMoment.LaterToday to at(now, days = 0, hours = 15),
        SnoozeMoment.ThisEvening to at(now, days = 0, hours = 18),
        SnoozeMoment.Tomorrow to at(now, days = 1, hours = 8),
        SnoozeMoment.LaterThisWeek to laterThisWeek(now),
        SnoozeMoment.ThisWeekend to thisWeekend(now),
        SnoozeMoment.NextWeek to nextWeek(now),
    )
    val options = mutableListOf<SnoozeOption>()
    for ((moment, until) in candidates) {
        if (until == null || !until.isAfter(now)) continue
        if (options.any { it.until.isEqual(until) }) continue
        options += SnoozeOption(moment, until)
    }
    return options
}

/** Whether a session snoozed until [snoozedUntil] (epoch ms, or none) is still asleep at [now]. */
fun isSnoozed(snoozedUntil: Long?, now: Long): Boolean = snoozedUntil != null && snoozedUntil > now

/** "15:00" on [now]'s day, "Wed 08:00" on another, as the Mac's snooze menu reads. */
fun snoozeTimeLabel(until: ZonedDateTime, now: ZonedDateTime, locale: Locale): String {
    val local = until.withZoneSameInstant(now.zone)
    val time = "%02d:%02d".format(locale, local.hour, local.minute)
    if (local.toLocalDate() == now.toLocalDate()) return time
    return "${local.dayOfWeek.getDisplayName(TextStyle.SHORT, locale)} $time"
}

private fun at(now: ZonedDateTime, days: Long, hours: Int, minutes: Int = 0): ZonedDateTime {
    return now.toLocalDate().plusDays(days).atTime(hours, minutes).atZone(now.zone)
}

/** Where the week's working morning lands: two days on from a Monday or a Tuesday, else none. */
private fun laterThisWeek(now: ZonedDateTime): ZonedDateTime? {
    val day = now.dayOfWeek
    return if (day == DayOfWeek.MONDAY || day == DayOfWeek.TUESDAY) at(now, days = 2, hours = 8) else null
}

/** This week's Friday at 18:00; the week runs Monday to Sunday, so on a Sunday it has passed. */
private fun thisWeekend(now: ZonedDateTime): ZonedDateTime? {
    val day = now.dayOfWeek
    if (day == DayOfWeek.SUNDAY) return null
    return at(now, days = (DayOfWeek.FRIDAY.value - day.value).toLong(), hours = 18)
}

/** The coming Monday at 08:00: a week on from a Monday, tomorrow from a Sunday. */
private fun nextWeek(now: ZonedDateTime): ZonedDateTime {
    return at(now, days = (8 - now.dayOfWeek.value).toLong(), hours = 8)
}
