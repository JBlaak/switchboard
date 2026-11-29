package dev.jblaak.switchboard.ui.plans

import dev.jblaak.switchboard.link.LinkState
import dev.jblaak.switchboard.link.SendOutcome
import dev.jblaak.switchboard.protocol.ClientMessage
import dev.jblaak.switchboard.protocol.MacFeatures
import dev.jblaak.switchboard.protocol.PhoneIssueRef
import dev.jblaak.switchboard.protocol.PhonePlan
import dev.jblaak.switchboard.protocol.PhonePlanSection
import dev.jblaak.switchboard.protocol.ServerMessage
import dev.jblaak.switchboard.ui.connected.PhoneLink
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * The Plans tab: asks the Mac for its plans each time the tab is shown, on a pull, and after a reconnect while shown,
 * and keeps what it last heard meanwhile. Also keeps every plan it has seen laid out, so a plan's screen opens on
 * what it showed last while the Mac reads it again. Lives as long as the connected app.
 */
class PlansModel(private val link: PhoneLink, scope: CoroutineScope) {

    private val mutableState = MutableStateFlow<PlansState>(PlansState.Loading)
    val state: StateFlow<PlansState> = mutableState.asStateFlow()

    private var shown = false
    private val known = mutableMapOf<PhoneIssueRef, PhonePlan>()

    init {
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            link.messages.collect { receive(it) }
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            var wasConnected = link.state.value is LinkState.Connected
            link.state.collect { linkState ->
                val connected = linkState is LinkState.Connected
                if (connected && !wasConnected && shown) request(pulled = false)
                if (!connected) mutableState.update { if (it is PlansState.Listed) it.copy(refreshing = false) else it }
                wasConnected = connected
            }
        }
    }

    /** The tab is on screen: read the plans again. */
    fun show() {
        shown = true
        request(pulled = false)
    }

    fun hide() {
        shown = false
    }

    /** Pull to refresh: the indicator shows until the Mac answers. */
    fun refresh() {
        request(pulled = true)
    }

    /** The plan as it was last laid out, for its screen to start from; null when not seen yet. */
    fun knownPlan(ref: PhoneIssueRef): PhonePlan? = known[ref]

    private fun request(pulled: Boolean) {
        val connected = link.state.value as? LinkState.Connected ?: return
        if (MacFeatures.PLANS !in connected.features) {
            mutableState.value = PlansState.MacTooOld
            return
        }
        if (link.send(ClientMessage.PlansList) != SendOutcome.Sent) return
        mutableState.update {
            when (it) {
                is PlansState.Listed -> it.copy(refreshing = it.refreshing || pulled)
                PlansState.Loading, PlansState.MacTooOld -> PlansState.Loading
            }
        }
    }

    private fun receive(message: ServerMessage) {
        when (message) {
            is ServerMessage.Plans -> mutableState.value = PlansState.Listed(message.sections, message.error, refreshing = false)
            is ServerMessage.Plan -> known[message.plan.ref] = message.plan
            else -> Unit
        }
    }
}

/** What the Plans tab shows. */
sealed interface PlansState {
    /** Asked for, not answered yet. */
    data object Loading : PlansState

    /** The Mac's Switchboard predates the Plans tab. */
    data object MacTooOld : PlansState

    /**
     * Pinned first, then a section per project. [error] when nothing could be read at all; [refreshing] while a
     * pull waits for the Mac.
     */
    data class Listed(val sections: List<PhonePlanSection>, val error: String?, val refreshing: Boolean) : PlansState {
        val isEmpty: Boolean get() = sections.none { it.plans.isNotEmpty() || it.error != null }
    }
}
