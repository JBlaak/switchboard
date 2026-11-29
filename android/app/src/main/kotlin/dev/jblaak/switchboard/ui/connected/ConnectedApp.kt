package dev.jblaak.switchboard.ui.connected

import android.widget.Toast
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import dev.jblaak.switchboard.R
import dev.jblaak.switchboard.link.LinkState
import dev.jblaak.switchboard.link.SendOutcome
import dev.jblaak.switchboard.ui.ask.AskRoute
import dev.jblaak.switchboard.ui.home.HomeScreen
import dev.jblaak.switchboard.ui.plans.PlanRoute
import dev.jblaak.switchboard.ui.plans.PlansModel
import dev.jblaak.switchboard.ui.plans.PlansRoute
import dev.jblaak.switchboard.ui.session.SessionRoute
import dev.jblaak.switchboard.ui.sessions.LinkStatus
import dev.jblaak.switchboard.ui.sessions.SessionStatus
import dev.jblaak.switchboard.ui.sessions.SessionsScreen
import dev.jblaak.switchboard.ui.sessions.Waiting
import dev.jblaak.switchboard.ui.sessions.rememberMinuteClock
import dev.jblaak.switchboard.ui.sessions.sessionListOf
import dev.jblaak.switchboard.ui.voice.LocalVoiceControls
import dev.jblaak.switchboard.ui.voice.VoiceControls
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The confetti gets a beat on its own before the list comes back; the Mac's row waits as long to slide out. */
private val BACK_AFTER_ARCHIVE = 260.milliseconds

/**
 * Switchboard on the phone once it is connected: the session list and the plans, a session's terminal and its
 * questions, a plan with its levels, and Ask Patch. It owns its own navigation; the app shell shows it while the
 * link is connected (or reconnecting).
 *
 * [board] and [voice] must have been created before the link started (see [SessionBoard]); the screens get [voice]
 * as [LocalVoiceControls]. [deviceId] is this phone's, from [LinkState.Connected], and [macName] the Mac's.
 * [onMenuClick] is the session list's menu (pairing and settings).
 */
@Composable
fun ConnectedApp(
    link: PhoneLink,
    board: SessionBoard,
    voice: VoiceControls,
    deviceId: String,
    macName: String,
    onMenuClick: () -> Unit,
) {
    val navigation = remember { ConnectedNavigation() }
    val plans = rememberScopedModel(link) { scope -> PlansModel(link, scope) }
    val route by navigation.route.collectAsState()
    val confetti = remember { Confetti() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val resources = LocalResources.current
    val density = LocalDensity.current.density

    LaunchedEffect(board) {
        board.archiveFailures.collect { error ->
            Toast.makeText(context, resources.getString(R.string.session_archive_failed, error), Toast.LENGTH_LONG).show()
        }
    }

    CompositionLocalProvider(LocalVoiceControls provides voice) {
        Box(Modifier.fillMaxSize()) {
            AnimatedContent(targetState = route, contentKey = { it::class }, label = "connected route") { current ->
                when (current) {
                    is ConnectedRoute.Home -> HomeScreen(
                        tab = current.tab,
                        onTabSelected = navigation::tabSelected,
                        sessions = {
                            SessionsRoute(
                                link = link,
                                board = board,
                                deviceId = deviceId,
                                macName = macName,
                                navigation = navigation,
                                onArchived = { from -> confetti.burst(from, density) },
                                onMenuClick = onMenuClick,
                            )
                        },
                        plans = { PlansRoute(plans, onPlanClick = navigation::planOpened) },
                    )
                    is ConnectedRoute.Plan -> PlanRoute(
                        link = link,
                        board = board,
                        plans = plans,
                        plan = current.plan,
                        onSessionStarted = navigation::sessionStarted,
                        onOpenSession = { sessionId -> navigation.sessionOpened(sessionId, questionsOpen = false) },
                        onBack = navigation::back,
                    )
                    is ConnectedRoute.Session -> SessionRoute(
                        link = link,
                        board = board,
                        deviceId = deviceId,
                        sessionId = current.sessionId,
                        startedIn = current.startedIn,
                        questionsOpen = current.questionsOpen,
                        onArchived = { from ->
                            confetti.burst(from, density)
                            scope.launch {
                                delay(BACK_AFTER_ARCHIVE)
                                navigation.sessionArchived(current.sessionId)
                            }
                        },
                        onSnoozed = { navigation.sessionSnoozed(current.sessionId) },
                        onBack = navigation::back,
                    )
                    ConnectedRoute.Ask -> AskRoute(
                        link = link,
                        board = board,
                        onSessionStarted = navigation::sessionStarted,
                        onClose = navigation::back,
                    )
                }
            }
            ConfettiLayer(confetti, Modifier.fillMaxSize())
        }
    }
}

@Composable
private fun SessionsRoute(
    link: PhoneLink,
    board: SessionBoard,
    deviceId: String,
    macName: String,
    navigation: ConnectedNavigation,
    /** A row was archived by a swipe: confetti from [from], as from the session screen's button. */
    onArchived: (from: Offset) -> Unit,
    onMenuClick: () -> Unit,
) {
    val context = LocalContext.current
    val sessions by board.sessions.collectAsState()
    val pending by board.pending.collectAsState()
    val macBattery by board.macBattery.collectAsState()
    val snoozable by board.snoozable.collectAsState()
    val linkState by link.state.collectAsState()
    val now = rememberMinuteClock()
    SessionsScreen(
        list = sessionListOf(sessions, pending, deviceId, now),
        now = now,
        macName = macName,
        macBattery = macBattery,
        snoozable = snoozable,
        linkStatus = when (linkState) {
            is LinkState.Connected -> LinkStatus.Connected
            LinkState.Reconnecting, LinkState.Connecting, LinkState.Searching -> LinkStatus.Reconnecting
            else -> LinkStatus.Offline
        },
        onSessionClick = { row ->
            val answering = row.status == SessionStatus.NeedsYou && row.waiting is Waiting.Questions
            navigation.sessionOpened(row.id, questionsOpen = answering)
        },
        onArchive = { row, from ->
            val sent = board.archive(row.id) == SendOutcome.Sent
            if (sent) onArchived(from) else Toast.makeText(context, R.string.session_archive_offline, Toast.LENGTH_SHORT).show()
            sent
        },
        onSnooze = { row, until ->
            val sent = board.snooze(row.id, until) == SendOutcome.Sent
            if (!sent) Toast.makeText(context, R.string.session_archive_offline, Toast.LENGTH_SHORT).show()
            sent
        },
        onAskPatchClick = navigation::askOpened,
        onMenuClick = onMenuClick,
    )
}
