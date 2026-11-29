package dev.jblaak.switchboard.ui.sessions

import java.time.DayOfWeek
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.TextStyle
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Mac's cases (`test/session-snooze.test.ts`). October 2026 runs Mon 19 … Sun 25. */
class SnoozeTest {

    private val zone = ZoneId.of("Europe/Amsterdam")

    private fun local(day: Int, hours: Int, minutes: Int = 0): ZonedDateTime {
        return ZonedDateTime.of(2026, 10, day, hours, minutes, 0, 0, zone)
    }

    /** The options as moment → "Mon 19 12:30", for comparing at a glance. */
    private fun offered(now: ZonedDateTime): Map<SnoozeMoment, String> {
        return snoozeOptions(now).associate { (moment, until) ->
            val day = until.dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.ENGLISH)
            moment to "%s %02d %02d:%02d".format(day, until.dayOfMonth, until.hour, until.minute)
        }
    }

    @Test
    fun `on a Monday morning every option is open, later this week landing on Wednesday`() {
        /* When */
        val options = offered(local(19, 9))

        /* Then */
        assertEquals(
            linkedMapOf(
                SnoozeMoment.AfterLunch to "Mon 19 12:30",
                SnoozeMoment.LaterToday to "Mon 19 15:00",
                SnoozeMoment.ThisEvening to "Mon 19 18:00",
                SnoozeMoment.Tomorrow to "Tue 20 08:00",
                SnoozeMoment.LaterThisWeek to "Wed 21 08:00",
                SnoozeMoment.ThisWeekend to "Fri 23 18:00",
                SnoozeMoment.NextWeek to "Mon 26 08:00",
            ).toList(),
            options.toList(),
        )
    }

    @Test
    fun `on a Tuesday later this week lands on Thursday morning`() {
        /* When */
        val options = offered(local(20, 9))

        /* Then */
        assertEquals("Thu 22 08:00", options[SnoozeMoment.LaterThisWeek])
    }

    @Test
    fun `from Wednesday on there is no later this week`() {
        /* When */
        val options = offered(local(21, 9))

        /* Then */
        assertNull(options[SnoozeMoment.LaterThisWeek])
        assertEquals("Fri 23 18:00", options[SnoozeMoment.ThisWeekend])
    }

    @Test
    fun `a time of day that has passed is no longer offered`() {
        /* When */
        val options = offered(local(20, 12, 30))

        /* Then */
        assertEquals(
            listOf(
                SnoozeMoment.LaterToday,
                SnoozeMoment.ThisEvening,
                SnoozeMoment.Tomorrow,
                SnoozeMoment.LaterThisWeek,
                SnoozeMoment.ThisWeekend,
                SnoozeMoment.NextWeek,
            ),
            options.keys.toList(),
        )
    }

    @Test
    fun `in the evening only the days ahead are offered`() {
        /* When */
        val options = offered(local(19, 18))

        /* Then */
        assertEquals(
            listOf(SnoozeMoment.Tomorrow, SnoozeMoment.LaterThisWeek, SnoozeMoment.ThisWeekend, SnoozeMoment.NextWeek),
            options.keys.toList(),
        )
    }

    @Test
    fun `on a Friday afternoon this evening stands for the weekend too`() {
        /* When */
        val options = offered(local(23, 14))

        /* Then */
        assertEquals(
            listOf(
                SnoozeMoment.LaterToday to "Fri 23 15:00",
                SnoozeMoment.ThisEvening to "Fri 23 18:00",
                SnoozeMoment.Tomorrow to "Sat 24 08:00",
                SnoozeMoment.NextWeek to "Mon 26 08:00",
            ),
            options.toList(),
        )
    }

    @Test
    fun `on a Saturday tomorrow and next week are offered`() {
        /* When */
        val options = offered(local(24, 19))

        /* Then */
        assertEquals(
            listOf(SnoozeMoment.Tomorrow to "Sun 25 08:00", SnoozeMoment.NextWeek to "Mon 26 08:00"),
            options.toList(),
        )
    }

    @Test
    fun `on a Sunday tomorrow is next week, and offered once`() {
        /* When */
        val options = offered(local(25, 19))

        /* Then */
        assertEquals(listOf(SnoozeMoment.Tomorrow to "Mon 26 08:00"), options.toList())
    }

    @Test
    fun `next week is the coming Monday morning from any day of the week`() {
        /* Given */
        val days = 19..25

        /* When */
        val fromEachDay = days.map { day ->
            snoozeOptions(local(day, 23, 59)).first { option ->
                option.moment == SnoozeMoment.NextWeek ||
                    (option.moment == SnoozeMoment.Tomorrow && option.until.dayOfWeek == DayOfWeek.MONDAY)
            }
        }

        /* Then */
        for (option in fromEachDay) assertTrue(option.until.isEqual(local(26, 8)))
    }

    @Test
    fun `a session is asleep until its time and awake from it`() {
        /* Given */
        val until = local(19, 15).toInstant().toEpochMilli()

        /* When */
        val before = isSnoozed(until, local(19, 14, 59).toInstant().toEpochMilli())
        val after = isSnoozed(until, local(19, 15).toInstant().toEpochMilli())

        /* Then */
        assertTrue(before)
        assertFalse(after)
    }

    @Test
    fun `a session without a snooze is awake`() {
        /* When */
        val snoozed = isSnoozed(null, local(19, 9).toInstant().toEpochMilli())

        /* Then */
        assertFalse(snoozed)
    }

    @Test
    fun `a time today reads as the time alone`() {
        /* When */
        val label = snoozeTimeLabel(local(19, 15), now = local(19, 9), Locale.ENGLISH)

        /* Then */
        assertEquals("15:00", label)
    }

    @Test
    fun `a time on another day reads with its day`() {
        /* When */
        val label = snoozeTimeLabel(local(21, 8), now = local(19, 9), Locale.ENGLISH)

        /* Then */
        assertEquals("Wed 08:00", label)
    }
}
