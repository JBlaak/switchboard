package dev.jblaak.switchboard.ui.connected

import dev.jblaak.switchboard.ui.plans.PlanRef
import org.junit.Assert.assertEquals
import org.junit.Test

class ConnectedNavigationTest {

    private val navigation = ConnectedNavigation()
    private val sessionsHome = ConnectedRoute.Home(HomeTab.Sessions)
    private val plan = PlanRef("jblaak/switchboard", 540, "/Users/joris/Development/switchboard", "Plans on the Android app")

    @Test
    fun `the app opens on the session list`() {
        /* Given */
        val fresh = ConnectedNavigation()

        /* When */
        val route = fresh.route.value

        /* Then */
        assertEquals(sessionsHome, route)
    }

    @Test
    fun `answering from the list opens the session with its questions up`() {
        /* Given */
        val sessionId = "s-1"

        /* When */
        navigation.sessionOpened(sessionId, questionsOpen = true)

        /* Then */
        assertEquals(ConnectedRoute.Session("s-1", startedIn = null, questionsOpen = true, returnTo = sessionsHome), navigation.route.value)
    }

    @Test
    fun `a session Ask Patch started replaces Ask Patch`() {
        /* Given */
        navigation.askOpened()

        /* When */
        navigation.sessionStarted("s-9", "switchboard")

        /* Then */
        assertEquals(ConnectedRoute.Session("s-9", startedIn = "switchboard", questionsOpen = false, returnTo = sessionsHome), navigation.route.value)
    }

    @Test
    fun `back from a session is the list`() {
        /* Given */
        navigation.sessionOpened("s-1", questionsOpen = false)

        /* When */
        navigation.back()

        /* Then */
        assertEquals(sessionsHome, navigation.route.value)
    }

    @Test
    fun `archiving the open session goes back to the list`() {
        /* Given */
        navigation.sessionOpened("s-1", questionsOpen = false)

        /* When */
        navigation.sessionArchived("s-1")

        /* Then */
        assertEquals(sessionsHome, navigation.route.value)
    }

    @Test
    fun `archiving a session that is no longer open leaves the screen alone`() {
        /* Given */
        navigation.askOpened()

        /* When */
        navigation.sessionArchived("s-1")

        /* Then */
        assertEquals(ConnectedRoute.Ask, navigation.route.value)
    }

    @Test
    fun `picking the plans tab shows the plans`() {
        /* Given */
        val tab = HomeTab.Plans

        /* When */
        navigation.tabSelected(tab)

        /* Then */
        assertEquals(ConnectedRoute.Home(HomeTab.Plans), navigation.route.value)
    }

    @Test
    fun `back from a plan is the plans tab`() {
        /* Given */
        navigation.planOpened(plan)

        /* When */
        navigation.back()

        /* Then */
        assertEquals(ConnectedRoute.Home(HomeTab.Plans), navigation.route.value)
    }

    @Test
    fun `back from a session a plan started is the plan`() {
        /* Given */
        navigation.planOpened(plan)
        navigation.sessionStarted("s-9", "switchboard")

        /* When */
        navigation.back()

        /* Then */
        assertEquals(ConnectedRoute.Plan(plan), navigation.route.value)
    }

    @Test
    fun `back from a session opened from a plan is the plan`() {
        /* Given */
        navigation.planOpened(plan)
        navigation.sessionOpened("s-4", questionsOpen = false)

        /* When */
        navigation.back()

        /* Then */
        assertEquals(ConnectedRoute.Plan(plan), navigation.route.value)
    }

    @Test
    fun `snoozing the open session goes back home`() {
        /* Given */
        navigation.sessionOpened("s-1", questionsOpen = false)

        /* When */
        navigation.sessionSnoozed("s-1")

        /* Then */
        assertEquals(ConnectedRoute.Home(HomeTab.Sessions), navigation.route.value)
    }
}
