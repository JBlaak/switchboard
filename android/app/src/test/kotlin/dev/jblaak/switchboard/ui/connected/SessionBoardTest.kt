package dev.jblaak.switchboard.ui.connected

import dev.jblaak.switchboard.link.LinkState
import dev.jblaak.switchboard.link.SendOutcome
import dev.jblaak.switchboard.protocol.ClientMessage
import dev.jblaak.switchboard.protocol.GrillSendState
import dev.jblaak.switchboard.protocol.GrillView
import dev.jblaak.switchboard.protocol.MacBattery
import dev.jblaak.switchboard.protocol.MacFeatures
import dev.jblaak.switchboard.protocol.PendingQuestions
import dev.jblaak.switchboard.protocol.ServerMessage
import dev.jblaak.switchboard.ui.session.TerminalSize
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SessionBoardTest {

    private val link = FakePhoneLink()

    private fun TestScope.newBoard() = SessionBoard(link, backgroundScope)

    @Test
    fun `the sessions message is the list, in the Mac's order`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()

        /* When */
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("b"), phoneSession("a"))))

        /* Then */
        assertEquals(listOf("b", "a"), board.sessions.value.map { it.id })
    }

    @Test
    fun `the Mac's battery is what it last said`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.MacBatteryChanged(MacBattery(percent = 64, charging = false)))

        /* When */
        link.macSays(ServerMessage.MacBatteryChanged(MacBattery(percent = 63, charging = true)))

        /* Then */
        assertEquals(MacBattery(percent = 63, charging = true), board.macBattery.value)
    }

    @Test
    fun `a Mac without a battery has none`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()

        /* When */
        link.macSays(ServerMessage.MacBatteryChanged(battery = null))

        /* Then */
        assertEquals(null, board.macBattery.value)
    }

    @Test
    fun `a re-key keeps the row in its place under the new id`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"), phoneSession("b"), phoneSession("c"))))

        /* When */
        link.macSays(ServerMessage.SessionRekeyed(from = "b", to = "b2"))

        /* Then */
        assertEquals(listOf("a", "b2", "c"), board.sessions.value.map { it.id })
    }

    @Test
    fun `a re-key moves the session's pending questions along`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Questions(listOf(pendingQuestions("b"))))

        /* When */
        link.macSays(ServerMessage.SessionRekeyed(from = "b", to = "b2"))

        /* Then */
        assertEquals(listOf("b2"), board.pending.value.map { it.sessionId })
    }

    @Test
    fun `an exited session leaves the list`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"), phoneSession("b"))))

        /* When */
        link.macSays(ServerMessage.Exited("a", exitCode = 0))

        /* Then */
        assertEquals(listOf("b"), board.sessions.value.map { it.id })
    }

    @Test
    fun `an owner change shows on the row`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"))))

        /* When */
        link.macSays(ServerMessage.Owner("a", THIS_PHONE))

        /* Then */
        assertEquals(THIS_PHONE, board.sessions.value.single().owner)
    }

    @Test
    fun `the last terminal size is remembered for Ask Patch`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()

        /* When */
        board.terminalMeasured(TerminalSize(48, 30))

        /* Then */
        assertEquals(TerminalSize(48, 30), board.terminalSize.value)
    }

    @Test
    fun `archiving sends archive and takes the session off the list at once`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"), phoneSession("b"))))

        /* When */
        val outcome = board.archive("a")

        /* Then */
        assertEquals(SendOutcome.Sent, outcome)
        assertEquals(listOf(ClientMessage.Archive("a")), link.sent)
        assertEquals(listOf("b"), board.sessions.value.map { it.id })
    }

    @Test
    fun `an archived session stays hidden while the Mac is still stopping it`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"), phoneSession("b"))))
        board.archive("a")

        /* When */
        link.macSays(ServerMessage.ArchiveResult("a", ok = true))
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"), phoneSession("b"))))

        /* Then */
        assertEquals(listOf("b"), board.sessions.value.map { it.id })
    }

    @Test
    fun `an archive the Mac could not do brings the session back and says why`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        val failures = mutableListOf<String>()
        backgroundScope.launch { board.archiveFailures.toList(failures) }
        runCurrent()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"), phoneSession("b"))))
        board.archive("a")

        /* When */
        link.macSays(ServerMessage.ArchiveResult("a", ok = false, error = "Could not stop it"))

        /* Then */
        assertEquals(listOf("a", "b"), board.sessions.value.map { it.id })
        assertEquals(listOf("Could not stop it"), failures)
    }

    @Test
    fun `archiving while not connected sends nothing and hides nothing`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"))))
        link.state.value = LinkState.Reconnecting

        /* When */
        val outcome = board.archive("a")

        /* Then */
        assertEquals(SendOutcome.NotConnected, outcome)
        assertEquals(listOf("a"), board.sessions.value.map { it.id })
    }

    private fun macSnoozes() {
        link.state.value = LinkState.Connected(DEVICE_ID, "joris-mbp.local", features = setOf(MacFeatures.SNOOZE))
    }

    @Test
    fun `snoozing sends snooze and shows the session asleep at once`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        macSnoozes()
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"), phoneSession("b"))))

        /* When */
        val outcome = board.snooze("a", until = 5_000)

        /* Then */
        assertEquals(SendOutcome.Sent, outcome)
        assertEquals(listOf(ClientMessage.Snooze("a", until = 5_000)), link.sent)
        assertEquals(listOf(5_000L, null), board.sessions.value.map { it.snoozedUntil })
    }

    @Test
    fun `waking sends snooze without a time and shows the session awake at once`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        macSnoozes()
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a", snoozedUntil = 5_000))))

        /* When */
        board.snooze("a", until = null)

        /* Then */
        assertEquals(listOf(ClientMessage.Snooze("a", until = null)), link.sent)
        assertEquals(listOf(null), board.sessions.value.map { it.snoozedUntil })
    }

    @Test
    fun `the Mac's next list replaces a snooze shown here`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        macSnoozes()
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"))))
        board.snooze("a", until = 5_000)

        /* When */
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a", snoozedUntil = 6_000))))

        /* Then */
        assertEquals(listOf(6_000L), board.sessions.value.map { it.snoozedUntil })
    }

    @Test
    fun `a snooze shown here follows its session through a re-key`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        macSnoozes()
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"))))
        board.snooze("a", until = 5_000)

        /* When */
        link.macSays(ServerMessage.SessionRekeyed(from = "a", to = "a2"))

        /* Then */
        assertEquals(listOf("a2" to 5_000L), board.sessions.value.map { it.id to it.snoozedUntil })
    }

    @Test
    fun `snoozing while not connected sends nothing and changes nothing`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        macSnoozes()
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"))))
        link.state.value = LinkState.Reconnecting

        /* When */
        val outcome = board.snooze("a", until = 5_000)

        /* Then */
        assertEquals(SendOutcome.NotConnected, outcome)
        assertEquals(listOf(null), board.sessions.value.map { it.snoozedUntil })
    }

    @Test
    fun `a Mac that named snooze takes it`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()

        /* When */
        macSnoozes()

        /* Then */
        assertTrue(board.snoozable.value)
    }

    @Test
    fun `an older Mac is not offered snoozing and is sent none`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"))))

        /* When */
        val outcome = board.snooze("a", until = 5_000)

        /* Then */
        assertFalse(board.snoozable.value)
        assertEquals(SendOutcome.NotConnected, outcome)
        assertEquals(emptyList<ClientMessage>(), link.sent)
        assertEquals(listOf(null), board.sessions.value.map { it.snoozedUntil })
    }

    @Test
    fun `a session archived elsewhere leaves the list with its questions`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Sessions(listOf(phoneSession("a"), phoneSession("b"))))
        link.macSays(ServerMessage.Questions(listOf(pendingQuestions("a"))))

        /* When */
        link.macSays(ServerMessage.Archived("a"))

        /* Then */
        assertEquals(listOf("b"), board.sessions.value.map { it.id })
        assertEquals(emptyList<PendingQuestions>(), board.pending.value)
    }

    @Test
    fun `the grill message is every open round`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()

        /* When */
        link.macSays(ServerMessage.Grill(listOf(grillView("a"), grillView("b"))))

        /* Then */
        assertEquals(listOf("a", "b"), board.grills.value.map { it.sessionId })
    }

    @Test
    fun `a re-key moves the session's round along`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Grill(listOf(grillView("a"))))

        /* When */
        link.macSays(ServerMessage.SessionRekeyed(from = "a", to = "a2"))

        /* Then */
        assertEquals(listOf("a2"), board.grills.value.map { it.sessionId })
    }

    @Test
    fun `an exited session's round goes with it`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val board = newBoard()
        link.macSays(ServerMessage.Grill(listOf(grillView("a"), grillView("b"))))

        /* When */
        link.macSays(ServerMessage.Exited("a", exitCode = 0))

        /* Then */
        assertEquals(listOf("b"), board.grills.value.map { it.sessionId })
    }

    private fun grillView(sessionId: String) = GrillView(
        sessionId = sessionId,
        roundId = "round-$sessionId",
        revision = 0,
        preamble = "",
        questions = emptyList(),
        dropped = 0,
        agentsRunning = 0,
        send = GrillSendState.Idle,
        asking = null,
    )
}
