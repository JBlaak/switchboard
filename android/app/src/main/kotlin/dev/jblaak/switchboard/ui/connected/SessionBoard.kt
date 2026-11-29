package dev.jblaak.switchboard.ui.connected

import dev.jblaak.switchboard.link.LinkState
import dev.jblaak.switchboard.link.SendOutcome
import dev.jblaak.switchboard.protocol.ClientMessage
import dev.jblaak.switchboard.protocol.GrillView
import dev.jblaak.switchboard.protocol.MacBattery
import dev.jblaak.switchboard.protocol.MacFeatures
import dev.jblaak.switchboard.protocol.PendingQuestions
import dev.jblaak.switchboard.protocol.PhoneSession
import dev.jblaak.switchboard.protocol.ServerMessage
import dev.jblaak.switchboard.ui.session.TerminalSize
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/**
 * The Mac's running sessions, pending questions, open grilling rounds and battery, as the phone last heard them. They arrive right after
 * `welcome` and then on every change, and [PhoneLink.messages] does not replay, so create the board before the
 * link starts and keep it as long as the link.
 */
class SessionBoard(private val link: PhoneLink, scope: CoroutineScope) {

    /** The list as the Mac last sent it, archiving ones included. */
    private var received: List<PhoneSession> = emptyList()

    /** Archived here and not yet gone from the Mac's list: hidden meanwhile, back if the Mac couldn't stop them. */
    private var archiving: Set<String> = emptySet()

    /**
     * Snoozed or woken here (session id to the time, null for awake) and not yet in a list from the Mac, which
     * carries the truth: shown so meanwhile, as the Mac's row dozes off at once.
     */
    private var snoozing: Map<String, Long?> = emptyMap()

    private val mutableSessions = MutableStateFlow<List<PhoneSession>>(emptyList())

    /** Whether the Mac takes [snooze]: an older one doesn't, and the phone then offers no snoozing at all. */
    val snoozable: StateFlow<Boolean> = link.state
        .map(::offersSnooze)
        .stateIn(scope, SharingStarted.Eagerly, offersSnooze(link.state.value))

    /** In the Mac's sidebar order. */
    val sessions: StateFlow<List<PhoneSession>> = mutableSessions.asStateFlow()

    private val mutableArchiveFailures = MutableSharedFlow<String>(
        extraBufferCapacity = 4,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )

    /** Why an archive failed, as the Mac said it; the session is listed again. */
    val archiveFailures: SharedFlow<String> = mutableArchiveFailures.asSharedFlow()

    private val mutablePending = MutableStateFlow<List<PendingQuestions>>(emptyList())
    val pending: StateFlow<List<PendingQuestions>> = mutablePending.asStateFlow()

    private val mutableGrills = MutableStateFlow<List<GrillView>>(emptyList())

    /** Every session's open grilling round with its draft answers, as the Mac last showed them. */
    val grills: StateFlow<List<GrillView>> = mutableGrills.asStateFlow()

    private val mutableMacBattery = MutableStateFlow<MacBattery?>(null)

    /** The Mac's battery as it last said; null before it says, and on a Mac without one. */
    val macBattery: StateFlow<MacBattery?> = mutableMacBattery.asStateFlow()

    private val mutableTerminalSize = MutableStateFlow<TerminalSize?>(null)

    /** The size this phone's terminal last fitted to, for a session Ask Patch starts; null before the first one. */
    val terminalSize: StateFlow<TerminalSize?> = mutableTerminalSize.asStateFlow()

    init {
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            link.messages.collect { receive(it) }
        }
    }

    fun terminalMeasured(size: TerminalSize) {
        mutableTerminalSize.value = size
    }

    /** Asks the Mac to archive [sessionId] and takes it off the list at once, as the Mac's row slides out. */
    fun archive(sessionId: String): SendOutcome {
        val outcome = link.send(ClientMessage.Archive(sessionId))
        if (outcome == SendOutcome.Sent) {
            archiving = archiving + sessionId
            publish()
        }
        return outcome
    }

    /**
     * Asks the Mac to snooze [sessionId] until [until] (epoch ms), or to wake it with null, and shows it so at once.
     * Sends nothing to a Mac that doesn't take it ([snoozable]).
     */
    fun snooze(sessionId: String, until: Long?): SendOutcome {
        if (!snoozable.value) return SendOutcome.NotConnected
        val outcome = link.send(ClientMessage.Snooze(sessionId, until))
        if (outcome == SendOutcome.Sent) {
            snoozing = snoozing + (sessionId to until)
            publish()
        }
        return outcome
    }

    private fun receive(message: ServerMessage) {
        when (message) {
            is ServerMessage.Sessions -> {
                received = message.sessions
                snoozing = emptyMap()
                // Gone from the Mac's list: nothing left to hide.
                archiving = archiving.filterTo(mutableSetOf()) { id -> received.any { it.id == id } }
                publish()
            }
            is ServerMessage.Questions -> mutablePending.value = message.pending
            is ServerMessage.Grill -> mutableGrills.value = message.views
            is ServerMessage.MacBatteryChanged -> mutableMacBattery.value = message.battery
            is ServerMessage.SessionRekeyed -> rekey(message.from, message.to)
            is ServerMessage.Owner -> {
                received = received.map { session ->
                    if (session.id == message.sessionId) session.copy(owner = message.owner) else session
                }
                publish()
            }
            is ServerMessage.Exited -> drop(message.sessionId)
            is ServerMessage.Archived -> drop(message.sessionId)
            is ServerMessage.ArchiveResult -> if (!message.ok) {
                archiving = archiving - message.sessionId
                publish()
                mutableArchiveFailures.tryEmit(message.error.orEmpty())
            }
            else -> Unit
        }
    }

    /** Ended or archived: off the list, with its questions and round, before the Mac's next list says so. */
    private fun drop(sessionId: String) {
        received = received.filterNot { it.id == sessionId }
        archiving = archiving - sessionId
        publish()
        mutablePending.value = mutablePending.value.filterNot { it.sessionId == sessionId }
        mutableGrills.value = mutableGrills.value.filterNot { it.sessionId == sessionId }
    }

    private fun publish() {
        mutableSessions.value = received
            .filterNot { it.id in archiving }
            .map { session -> if (session.id in snoozing) session.copy(snoozedUntil = snoozing[session.id]) else session }
    }

    private fun rekey(from: String, to: String) {
        received = received.map { session ->
            if (session.id == from) session.copy(id = to) else session
        }
        if (from in archiving) archiving = archiving - from + to
        if (from in snoozing) snoozing = snoozing - from + (to to snoozing[from])
        publish()
        mutablePending.value = mutablePending.value.map { set ->
            if (set.sessionId == from) set.copy(sessionId = to) else set
        }
        mutableGrills.value = mutableGrills.value.map { view ->
            if (view.sessionId == from) view.copy(sessionId = to) else view
        }
    }
}

private fun offersSnooze(state: LinkState): Boolean {
    return state is LinkState.Connected && MacFeatures.SNOOZE in state.features
}
