package dev.jblaak.switchboard.ui.plans

import dev.jblaak.switchboard.link.LinkState
import dev.jblaak.switchboard.protocol.ClientMessage
import dev.jblaak.switchboard.protocol.PhoneIssueRef
import dev.jblaak.switchboard.protocol.PhonePlanSection
import dev.jblaak.switchboard.protocol.PlanSectionKind
import dev.jblaak.switchboard.protocol.ServerMessage
import dev.jblaak.switchboard.ui.connected.FakePhoneLink
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PlansModelTest {

    private val link = FakePhoneLink().apply { connectedToMac() }

    private fun TestScope.newModel(): PlansModel = PlansModel(link, backgroundScope)

    @Test
    fun `showing the tab asks the Mac for its plans`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()

        /* When */
        model.show()

        /* Then */
        assertEquals(listOf(ClientMessage.PlansList), link.sent)
        assertEquals(PlansState.Loading, model.state.value)
    }

    @Test
    fun `the Mac's answer lists its sections`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        model.show()
        val sections = listOf(pinnedSection(planSummary(540)))

        /* When */
        link.macSays(ServerMessage.Plans(sections))

        /* Then */
        assertEquals(PlansState.Listed(sections, error = null, refreshing = false), model.state.value)
    }

    @Test
    fun `a section the Mac could not read is listed with its error`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        model.show()
        val failed = PhonePlanSection(PlanSectionKind.Project, "james", "/Users/joris/james", emptyList(), error = "rate limited")

        /* When */
        link.macSays(ServerMessage.Plans(listOf(failed)))

        /* Then */
        val listed = model.state.value as PlansState.Listed
        assertEquals("rate limited", listed.sections.single().error)
        assertEquals(false, listed.isEmpty)
    }

    @Test
    fun `no plans anywhere is empty`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        model.show()

        /* When */
        link.macSays(ServerMessage.Plans(listOf(pinnedSection())))

        /* Then */
        assertTrue((model.state.value as PlansState.Listed).isEmpty)
    }

    @Test
    fun `nothing read at all keeps the Mac's error`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        model.show()

        /* When */
        link.macSays(ServerMessage.Plans(emptyList(), error = "gh is not signed in"))

        /* Then */
        assertEquals(PlansState.Listed(emptyList(), error = "gh is not signed in", refreshing = false), model.state.value)
    }

    @Test
    fun `pulling to refresh asks again and shows the indicator until the answer`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        model.show()
        link.macSays(ServerMessage.Plans(emptyList()))

        /* When */
        model.refresh()

        /* Then */
        assertEquals(listOf(ClientMessage.PlansList, ClientMessage.PlansList), link.sent)
        assertEquals(true, (model.state.value as PlansState.Listed).refreshing)
    }

    @Test
    fun `the answer to a pull hides the indicator`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        model.show()
        link.macSays(ServerMessage.Plans(emptyList()))
        model.refresh()

        /* When */
        link.macSays(ServerMessage.Plans(listOf(pinnedSection(planSummary()))))

        /* Then */
        assertEquals(false, (model.state.value as PlansState.Listed).refreshing)
    }

    @Test
    fun `showing the tab again keeps the last list while it asks`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        model.show()
        val sections = listOf(pinnedSection(planSummary()))
        link.macSays(ServerMessage.Plans(sections))
        model.hide()

        /* When */
        model.show()

        /* Then */
        assertEquals(PlansState.Listed(sections, error = null, refreshing = false), model.state.value)
        assertEquals(2, link.sent.size)
    }

    @Test
    fun `a Mac without the Plans tab is asked nothing and needs updating`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        link.connectedToMac(plans = false)
        val model = newModel()

        /* When */
        model.show()

        /* Then */
        assertEquals(emptyList<ClientMessage>(), link.sent)
        assertEquals(PlansState.MacTooOld, model.state.value)
    }

    @Test
    fun `a reconnect while shown asks again`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        model.show()
        link.state.value = LinkState.Reconnecting

        /* When */
        link.connectedToMac()

        /* Then */
        assertEquals(listOf(ClientMessage.PlansList, ClientMessage.PlansList), link.sent)
    }

    @Test
    fun `a reconnect while hidden asks nothing`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        model.show()
        model.hide()
        link.state.value = LinkState.Reconnecting

        /* When */
        link.connectedToMac()

        /* Then */
        assertEquals(listOf(ClientMessage.PlansList), link.sent)
    }

    @Test
    fun `a plan laid out by the Mac is kept for its screen`() = runTest(UnconfinedTestDispatcher()) {
        /* Given */
        val model = newModel()
        val plan = phonePlan()

        /* When */
        link.macSays(ServerMessage.Plan(plan))

        /* Then */
        assertEquals(plan, model.knownPlan(PhoneIssueRef(REPO, 540)))
        assertNull(model.knownPlan(PhoneIssueRef(REPO, 1)))
    }
}
