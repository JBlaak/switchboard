package dev.jblaak.switchboard.ui.session

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalContext
import dev.jblaak.switchboard.R
import dev.jblaak.switchboard.protocol.PendingQuestions
import dev.jblaak.switchboard.ui.connected.PhoneLink
import dev.jblaak.switchboard.ui.connected.SessionBoard
import dev.jblaak.switchboard.ui.connected.rememberScopedModel
import dev.jblaak.switchboard.ui.questions.QuestionSheetRoute
import dev.jblaak.switchboard.ui.sessions.SnoozeSheet
import dev.jblaak.switchboard.ui.voice.rememberHoldToTalk
import dev.jblaak.switchboard.ui.voice.withDictated

/** A session's screen, wired to its [SessionModel], with the question sheet over it when asked for. */
@Composable
fun SessionRoute(
    link: PhoneLink,
    board: SessionBoard,
    deviceId: String,
    sessionId: String,
    startedIn: String?,
    questionsOpen: Boolean,
    /** The session was archived from here: confetti from [from], then back to the list. */
    onArchived: (from: Offset) -> Unit,
    /** The session was snoozed from here: back to the list, where it waits under Snoozed. */
    onSnoozed: () -> Unit,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val model = rememberScopedModel(sessionId, onLeave = SessionModel::close) { scope ->
        SessionModel(link, board, deviceId, sessionId, startedIn, scope)
    }
    val state by model.state.collectAsState()
    val chat = rememberScopedModel(sessionId, onLeave = ChatModel::hide) { scope -> ChatModel(link, sessionId, scope) }
    val chatState by chat.state.collectAsState()
    val chatList = remember(sessionId) { LazyListState() }
    val viewChoice = rememberSessionViewChoice()
    val view by viewChoice.view.collectAsState()
    var prompt by rememberSaveable { mutableStateOf("") }
    val voice = rememberHoldToTalk(sessionId) { heard -> prompt = withDictated(prompt, heard) }
    var sheetSet by remember { mutableStateOf<PendingQuestions?>(null) }
    var sheetWanted by remember { mutableStateOf(questionsOpen) }
    var snoozeOpen by remember { mutableStateOf(false) }

    LaunchedEffect(sheetWanted, state.pendingQuestions) {
        val pending = state.pendingQuestions
        if (sheetWanted && pending != null && sheetSet == null) {
            sheetSet = pending
            sheetWanted = false
        }
    }
    LaunchedEffect(state.archivedElsewhere) {
        if (state.archivedElsewhere) onBack()
    }
    LaunchedEffect(model) {
        model.landResults.collect { note ->
            Toast.makeText(context, note.text, if (note.failed) Toast.LENGTH_LONG else Toast.LENGTH_SHORT).show()
        }
    }
    LaunchedEffect(view) {
        if (view == SessionView.Chat) chat.show() else chat.hide()
    }
    BackHandler(onBack = onBack)

    SessionScreen(
        state = state,
        prompt = prompt,
        onPromptChange = { prompt = it },
        onSend = {
            model.sendPrompt(prompt)
            prompt = ""
        },
        onKey = model::press,
        voice = voice,
        onUseHere = model::useHere,
        onAnswer = { sheetWanted = true },
        onStartedNoteDismissed = model::startedNoteDismissed,
        onArchive = { from ->
            if (model.archive()) {
                onArchived(from)
            } else {
                Toast.makeText(context, R.string.session_archive_offline, Toast.LENGTH_SHORT).show()
            }
        },
        onSnooze = { snoozeOpen = true },
        onBack = onBack,
        view = view,
        onLand = {
            if (!model.land()) Toast.makeText(context, R.string.session_archive_offline, Toast.LENGTH_SHORT).show()
        },
        onUnland = {
            if (!model.unland()) Toast.makeText(context, R.string.session_archive_offline, Toast.LENGTH_SHORT).show()
        },
        onDraftTapped = { hint -> Toast.makeText(context, hint, Toast.LENGTH_SHORT).show() },
        onToggleView = viewChoice::toggle,
        terminal = { modifier ->
            TerminalView(
                writes = model.terminalWrites,
                onOpened = model::terminalOpened,
                onResized = model::terminalResized,
                onInput = model::terminalInput,
                modifier = modifier,
            )
        },
        chat = { modifier -> ChatView(chatState, chatList, modifier) },
    )
    if (snoozeOpen) {
        SnoozeSheet(
            snoozedUntil = state.snoozedUntil,
            onPick = { until ->
                snoozeOpen = false
                when {
                    !model.snooze(until) -> Toast.makeText(context, R.string.session_archive_offline, Toast.LENGTH_SHORT).show()
                    until != null -> onSnoozed()
                }
            },
            onClose = { snoozeOpen = false },
        )
    }
    sheetSet?.let { set ->
        QuestionSheetRoute(link, board.grills, set, state.name, onClose = { sheetSet = null })
    }
}
