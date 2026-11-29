package dev.jblaak.switchboard.ui.connected

import dev.jblaak.switchboard.ui.plans.PlanRef
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Where the connected app is: home (the session list or the plans), with a session, a plan or Ask Patch over it. A
 * session goes back to where it was opened from: home, or the plan it was started or opened from.
 */
class ConnectedNavigation {

    private val mutableRoute = MutableStateFlow<ConnectedRoute>(ConnectedRoute.Home(HomeTab.Sessions))
    val route: StateFlow<ConnectedRoute> = mutableRoute.asStateFlow()

    fun tabSelected(tab: HomeTab) {
        if (mutableRoute.value is ConnectedRoute.Home) mutableRoute.value = ConnectedRoute.Home(tab)
    }

    /** [questionsOpen] opens the session with its question sheet up, from a row's "Answer". */
    fun sessionOpened(sessionId: String, questionsOpen: Boolean) {
        mutableRoute.value = ConnectedRoute.Session(sessionId, startedIn = null, questionsOpen = questionsOpen, returnTo = returnPoint())
    }

    fun askOpened() {
        mutableRoute.value = ConnectedRoute.Ask
    }

    fun planOpened(plan: PlanRef) {
        mutableRoute.value = ConnectedRoute.Plan(plan)
    }

    /** Ask Patch or a plan started a session: it replaces Ask Patch, so back goes to the list; a plan stays behind it. */
    fun sessionStarted(sessionId: String, project: String) {
        mutableRoute.value = ConnectedRoute.Session(sessionId, startedIn = project, questionsOpen = false, returnTo = returnPoint())
    }

    /** Archived from its screen: back, unless something else has been opened meanwhile. */
    fun sessionArchived(sessionId: String) {
        if ((mutableRoute.value as? ConnectedRoute.Session)?.sessionId == sessionId) back()
    }

    /** Snoozed from its screen: back as after an archive, the row now under Snoozed. */
    fun sessionSnoozed(sessionId: String) {
        sessionArchived(sessionId)
    }

    fun back() {
        mutableRoute.value = when (val route = mutableRoute.value) {
            is ConnectedRoute.Session -> route.returnTo
            is ConnectedRoute.Plan -> ConnectedRoute.Home(HomeTab.Plans)
            ConnectedRoute.Ask -> ConnectedRoute.Home(HomeTab.Sessions)
            is ConnectedRoute.Home -> route
        }
    }

    private fun returnPoint(): ConnectedRoute {
        return when (val route = mutableRoute.value) {
            is ConnectedRoute.Home, is ConnectedRoute.Plan -> route
            is ConnectedRoute.Session -> route.returnTo
            ConnectedRoute.Ask -> ConnectedRoute.Home(HomeTab.Sessions)
        }
    }
}

enum class HomeTab { Sessions, Plans }

sealed interface ConnectedRoute {
    data class Home(val tab: HomeTab) : ConnectedRoute

    /** [returnTo] is where back goes: home, or a plan. */
    data class Session(
        val sessionId: String,
        val startedIn: String?,
        val questionsOpen: Boolean,
        val returnTo: ConnectedRoute,
    ) : ConnectedRoute

    data class Plan(val plan: PlanRef) : ConnectedRoute

    data object Ask : ConnectedRoute
}
