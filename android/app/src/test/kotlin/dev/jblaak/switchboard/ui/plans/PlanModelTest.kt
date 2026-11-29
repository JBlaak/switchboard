package dev.jblaak.switchboard.ui.plans

import dev.jblaak.switchboard.link.LinkState
import dev.jblaak.switchboard.protocol.ClientMessage
import dev.jblaak.switchboard.protocol.ExistingBranchChoice
import dev.jblaak.switchboard.protocol.MapLauncher
import dev.jblaak.switchboard.protocol.PhoneExistingBranch
import dev.jblaak.switchboard.protocol.PhoneIssueRef
import dev.jblaak.switchboard.protocol.PhonePlan
import dev.jblaak.switchboard.protocol.PhonePlanStart
import dev.jblaak.switchboard.protocol.ServerMessage
import dev.jblaak.switchboard.ui.connected.FakePhoneLink
import dev.jblaak.switchboard.ui.connected.SessionBoard
import dev.jblaak.switchboard.ui.session.TerminalSize
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PlanModelTest {

    private val link = FakePhoneLink().apply { connectedToMac() }
    private val events = RecordingEvents()
    private var requests = 0
    private val issue = PhoneIssueRef(REPO, 542)
    private val branch = PhoneExistingBranch("542-plans-tab", changedFiles = 3, ahead = 2, main = false, sessionId = "s-3")

    private fun TestScope.newModel(known: PhonePlan? = null, size: TerminalSize? = TerminalSize(48, 30)): PlanModel {
        val board = SessionBoard(link, backgroundScope)
        size?.let(board::terminalMeasured)
        return PlanModel(link, board, EPIC_REF, known, events, newRequestId = { "r-${++requests}" }, backgroundScope)
    }

    private fun TestScope.loadedModel(plan: PhonePlan = phonePlan()): PlanModel {
        val model = newModel()
        link.macSays(ServerMessage.Plan(plan))
        link.sent.clear()
        return model
    }

    private fun planStart(id: String, start: PhonePlanStart, cols: Int? = 48, rows: Int? = 30): ClientMessage.PlanStart {
        return ClientMessage.PlanStart(id, SWITCHBOARD, PhoneIssueRef(REPO, 540), start, cols, rows)
    }

    @Test
    fun `opening the screen asks the Mac for the plan`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val ref = EPIC_REF

        /* When */
        newModel()

        /* Then */
        assertEquals(listOf(ClientMessage.PlanGet(ref.repository, ref.number, ref.projectPath)), link.sent)
    }

    @Test
    fun `the screen starts from the plan as it was last seen`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val known = phonePlan()

        /* When */
        val model = newModel(known = known)

        /* Then */
        assertEquals(known, model.state.value.plan)
    }

    @Test
    fun `the Mac's plan is shown`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        val plan = phonePlan()

        /* When */
        link.macSays(ServerMessage.Plan(plan))

        /* Then */
        assertEquals(plan, model.state.value.plan)
        assertEquals(plan.title, model.state.value.title)
    }

    @Test
    fun `another plan's answer is not this one's`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()

        /* When */
        link.macSays(ServerMessage.Plan(phonePlan(number = 420)))

        /* Then */
        assertNull(model.state.value.plan)
    }

    @Test
    fun `a plan the Mac could not read shows its error`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()

        /* When */
        link.macSays(ServerMessage.PlanError(REPO, 540, "not found"))

        /* Then */
        assertEquals("not found", model.state.value.error)
    }

    @Test
    fun `pulling to refresh asks again until the Mac answers`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()

        /* When */
        model.refresh()

        /* Then */
        assertEquals(listOf(ClientMessage.PlanGet(REPO, 540, SWITCHBOARD)), link.sent)
        assertTrue(model.state.value.refreshing)
    }

    @Test
    fun `a Mac without the Plans tab is asked nothing`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        link.connectedToMac(plans = false)

        /* When */
        val model = newModel()

        /* Then */
        assertEquals(emptyList<ClientMessage>(), link.sent)
        assertTrue(model.state.value.macTooOld)
    }

    @Test
    fun `starting an issue sends it at this phone's terminal size`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()

        /* When */
        model.startIssue(issue)

        /* Then */
        val start = PhonePlanStart.Issue(REPO, 542)
        assertEquals(listOf(planStart("r-1", start)), link.sent)
        assertEquals(start, model.state.value.starting)
    }

    @Test
    fun `without a terminal size yet the start leaves it out`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel(size = null)
        link.sent.clear()

        /* When */
        model.startLevel()

        /* Then */
        assertEquals(listOf(planStart("r-1", PhonePlanStart.Level, cols = null, rows = null)), link.sent)
    }

    @Test
    fun `a map's launcher starts with its launcher`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel(phonePlan(wayfinder = true, levelStart = emptyList()))

        /* When */
        model.launch(MapLauncher.Reconcile)

        /* Then */
        assertEquals(listOf(planStart("r-1", PhonePlanStart.Launcher(MapLauncher.Reconcile))), link.sent)
    }

    @Test
    fun `a second start while one waits is ignored`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        model.startLevel()

        /* When */
        model.startIssue(issue)

        /* Then */
        assertEquals(1, link.sent.size)
    }

    @Test
    fun `a started session opens with its project`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        model.openIssue(issue)
        model.startIssue(issue)

        /* When */
        link.macSays(ServerMessage.PlanStarted("r-1", "s-9", warning = "no PR to stack on"))

        /* Then */
        assertEquals(listOf(Started("s-9", "switchboard", "no PR to stack on")), events.started)
        assertNull(model.state.value.starting)
        assertNull(model.state.value.openIssue)
    }

    @Test
    fun `another request's start is not this one's`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        model.startLevel()

        /* When */
        link.macSays(ServerMessage.PlanStarted("r-other", "s-9"))

        /* Then */
        assertEquals(emptyList<Started>(), events.started)
        assertEquals(PhonePlanStart.Level, model.state.value.starting)
    }

    @Test
    fun `a refused start shows the Mac's reason by its button`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        model.startLevel()

        /* When */
        link.macSays(ServerMessage.PlanStartFailed("r-1", "No Ready issues on level 2"))

        /* Then */
        assertEquals(StartProblem(PhonePlanStart.Level, StartFailure.Mac("No Ready issues on level 2")), model.state.value.problem)
        assertNull(model.state.value.starting)
    }

    @Test
    fun `a start that can't be sent says so`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        link.state.value = LinkState.Reconnecting

        /* When */
        model.startLevel()

        /* Then */
        assertEquals(StartProblem(PhonePlanStart.Level, StartFailure.NotConnected), model.state.value.problem)
    }

    @Test
    fun `an existing branch offers to continue or start fresh`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        model.openIssue(issue)
        model.startIssue(issue)

        /* When */
        link.macSays(ServerMessage.PlanStartFailed("r-1", "Branch exists", existing = branch))

        /* Then */
        assertEquals(ExistingBranchOffer(PhonePlanStart.Issue(REPO, 542), branch), model.state.value.existing)
        assertNull(model.state.value.problem)
    }

    @Test
    fun `continuing on the branch starts again reusing it`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        model.startIssue(issue)
        link.macSays(ServerMessage.PlanStartFailed("r-1", "Branch exists", existing = branch))

        /* When */
        model.continueOnBranch()

        /* Then */
        assertEquals(planStart("r-2", PhonePlanStart.Issue(REPO, 542, ExistingBranchChoice.Reuse)), link.sent.last())
    }

    @Test
    fun `starting fresh starts again replacing it`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        model.startIssue(issue)
        link.macSays(ServerMessage.PlanStartFailed("r-1", "Branch exists", existing = branch))

        /* When */
        model.startFresh()

        /* Then */
        assertEquals(planStart("r-2", PhonePlanStart.Issue(REPO, 542, ExistingBranchChoice.Replace)), link.sent.last())
    }

    @Test
    fun `the main checkout's branch is never started fresh`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        model.startIssue(issue)
        link.macSays(ServerMessage.PlanStartFailed("r-1", "Branch exists", existing = branch.copy(main = true)))

        /* When */
        model.startFresh()

        /* Then */
        assertEquals(1, link.sent.size)
    }

    @Test
    fun `closing the issue drops the branch offer`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        model.openIssue(issue)
        model.startIssue(issue)
        link.macSays(ServerMessage.PlanStartFailed("r-1", "Branch exists", existing = branch))

        /* When */
        model.closeIssue()

        /* Then */
        assertNull(model.state.value.existing)
        assertNull(model.state.value.openIssue)
    }

    @Test
    fun `a dropped connection gives the button back`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = loadedModel()
        model.startLevel()

        /* When */
        link.state.value = LinkState.Reconnecting

        /* Then */
        assertNull(model.state.value.starting)
    }

    @Test
    fun `a reconnect reads the plan again`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        loadedModel()
        link.state.value = LinkState.Reconnecting

        /* When */
        link.connectedToMac()

        /* Then */
        assertEquals(listOf(ClientMessage.PlanGet(REPO, 540, SWITCHBOARD)), link.sent)
    }

    private data class Started(val sessionId: String, val project: String, val warning: String?)

    private class RecordingEvents : PlanModel.Events {
        val started = mutableListOf<Started>()

        override fun planSessionStarted(sessionId: String, project: String, warning: String?) {
            started += Started(sessionId, project, warning)
        }
    }
}
