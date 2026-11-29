package dev.jblaak.switchboard.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

internal fun fixture(path: String): String {
    val resource = requireNotNull(Fixtures::class.java.getResource("/protocol/$path.json")) { "No fixture $path" }
    return resource.readText()
}

internal fun jsonOf(text: String): JsonElement = Json.parseToJsonElement(text)

private object Fixtures

internal val clientFixtures: List<Pair<String, ClientMessage>> = listOf(
    "hello" to ClientMessage.Hello(protocol = 1, appVersion = "0.1.0"),
    "pair" to ClientMessage.Pair(code = "482913", deviceName = "Pixel 9"),
    "attach" to ClientMessage.Attach(sessionId = "s-1", cols = 48, rows = 30),
    "detach" to ClientMessage.Detach(sessionId = "s-1"),
    "size" to ClientMessage.Size(sessionId = "s-1", cols = 80, rows = 24),
    "use-here" to ClientMessage.UseHere(sessionId = "s-1"),
    "input" to ClientMessage.Input(sessionId = "s-1", data = "yes\r"),
    "answer" to ClientMessage.Answer(
        sessionId = "s-1",
        toolUseId = "toolu_01",
        answers = mapOf(
            "Which transport?" to "WebSocket (Recommended)",
            "Which screens?" to "Sessions, Terminal",
        ),
    ),
    "ask" to ClientMessage.Ask(requestId = "r-1", text = "Bump the release notes for v2.8.2", cols = null, rows = null),
    "ask-sized" to ClientMessage.Ask(requestId = "r-1", text = "Bump the release notes for v2.8.2", cols = 48, rows = 30),
    "ask-cancel" to ClientMessage.AskCancel(requestId = "r-1"),
    "ask-start" to ClientMessage.AskStart(
        requestId = "r-1",
        projectPath = "/Users/joris/Development/switchboard",
        prompt = "Bump the release notes",
        cols = null,
        rows = null,
    ),
    "ask-start-sized" to ClientMessage.AskStart(
        requestId = "r-1",
        projectPath = "/Users/joris/Development/switchboard",
        prompt = "Bump the release notes",
        cols = 48,
        rows = 30,
    ),
    "list-projects" to ClientMessage.ListProjects,
    "archive" to ClientMessage.Archive(sessionId = "s-1"),
    "voice-start" to ClientMessage.VoiceStart(voiceId = "v-1"),
    "voice-start-in-session" to ClientMessage.VoiceStart(voiceId = "v-1", sessionId = "s-1"),
    "voice-chunk" to ClientMessage.VoiceChunk(voiceId = "v-1", seq = 0, audio = "AAABAP//"),
    "voice-end" to ClientMessage.VoiceEnd(voiceId = "v-1"),
    "voice-cancel" to ClientMessage.VoiceCancel(voiceId = "v-1"),
    "grill-answer" to ClientMessage.GrillAnswerGiven(
        sessionId = "s-1",
        roundId = "b-41",
        revision = 1,
        place = 0,
        answer = GrillAnswer.Noted(note = "keep it behind a flag"),
    ),
    "grill-answer-cleared" to ClientMessage.GrillAnswerGiven(sessionId = "s-1", roundId = "b-41", revision = 1, place = 2, answer = null),
    "grill-ask" to ClientMessage.GrillAsk(sessionId = "s-1", roundId = "b-41", revision = 1, place = 1, text = "Why not forever?"),
    "grill-ask-wait-what" to ClientMessage.GrillAsk(sessionId = "s-1", roundId = "b-41", revision = 1, place = 1, text = null),
    "grill-send" to ClientMessage.GrillSend(sessionId = "s-1", roundId = "b-41"),
    "grill-queue" to ClientMessage.GrillQueue(sessionId = "s-1", roundId = "b-41"),
    "grill-cancel-queue" to ClientMessage.GrillCancelQueue(sessionId = "s-1", roundId = "b-41"),
    "chat-subscribe" to ClientMessage.ChatSubscribe(sessionId = "s-1"),
    "chat-unsubscribe" to ClientMessage.ChatUnsubscribe(sessionId = "s-1"),
    "land-check" to ClientMessage.LandCheck(sessionId = "s-1"),
    "land" to ClientMessage.Land(sessionId = "s-1"),
    "unland" to ClientMessage.Unland(sessionId = "s-1"),
    "snooze" to ClientMessage.Snooze(sessionId = "s-1", until = 1792764000000),
    "snooze-wake" to ClientMessage.Snooze(sessionId = "s-1", until = null),
) + planClientFixtures

private const val SWITCHBOARD_PATH = "/Users/joris/Development/switchboard"
private val pixel = TerminalOwner.Device(deviceId = "d-7", name = "Pixel 9")

internal val serverFixtures: List<Pair<String, ServerMessage>> = listOf(
    "welcome" to ServerMessage.Welcome(
        protocol = 1,
        macName = "Joris MacBook Pro",
        deviceId = "d-7",
        addresses = listOf("192.168.1.20", "10.8.0.3"),
    ),
    "pairing" to ServerMessage.Pairing(protocol = 1, macName = "Joris MacBook Pro"),
    "pair-pending" to ServerMessage.PairPending,
    "pair-accepted" to ServerMessage.PairAccepted(deviceId = "d-7"),
    "pair-rejected" to ServerMessage.PairRejected(reason = PairRejection.WrongCode),
    "sessions-errands" to ServerMessage.Sessions(
        sessions = listOf(
            PhoneSession(
                id = "s-4",
                name = "Fix checks on #431",
                project = "switchboard",
                projectPath = SWITCHBOARD_PATH,
                remote = null,
                state = SessionState.Busy,
                waiting = null,
                owner = TerminalOwner.Mac,
                changedAt = 1792756980000,
                errand = PhoneErrand(
                    kind = ErrandKind.Fix,
                    number = 431,
                    repository = "jblaak/switchboard",
                    doing = "fixing checks",
                    needsYou = false,
                ),
            ),
            PhoneSession(
                id = "s-5",
                name = "Nudge the reviewer on #398",
                project = "switchboard",
                projectPath = SWITCHBOARD_PATH,
                remote = null,
                state = SessionState.NeedsYou,
                waiting = WaitingReason.Terminal,
                owner = TerminalOwner.Mac,
                changedAt = 1792757040000,
                errand = PhoneErrand(
                    kind = ErrandKind.Nudge,
                    number = 398,
                    repository = "jblaak/switchboard",
                    doing = "stopped",
                    needsYou = true,
                ),
            ),
        ),
    ),
    "update-required" to ServerMessage.UpdateRequired(protocol = 2, macVersion = "2.9.0"),
    "sessions" to ServerMessage.Sessions(
        sessions = listOf(
            PhoneSession(
                id = "s-1",
                name = "Phone access pairing flow",
                project = "switchboard",
                projectPath = SWITCHBOARD_PATH,
                remote = null,
                state = SessionState.NeedsYou,
                waiting = WaitingReason.Questions,
                owner = TerminalOwner.Mac,
                changedAt = 1792756800000,
            ),
            PhoneSession(
                id = "s-2",
                name = "Runner disk cleanup",
                project = "ci-mini",
                projectPath = "/home/ci/runner",
                remote = "ci@ci-mini",
                state = SessionState.Busy,
                waiting = null,
                owner = pixel,
                changedAt = 1792756860000,
            ),
            PhoneSession(
                id = "s-3",
                name = "Grill follow-ups",
                project = "switchboard",
                projectPath = SWITCHBOARD_PATH,
                remote = null,
                state = SessionState.Idle,
                waiting = null,
                owner = TerminalOwner.Mac,
                changedAt = 1792756920000,
            ),
        ),
    ),
    "session-rekeyed" to ServerMessage.SessionRekeyed(from = "s-1", to = "s-9"),
    "attached" to ServerMessage.Attached(sessionId = "s-1", owner = pixel),
    "owner" to ServerMessage.Owner(sessionId = "s-1", owner = TerminalOwner.Mac),
    "exited" to ServerMessage.Exited(sessionId = "s-1", exitCode = 0),
    "questions" to ServerMessage.Questions(
        pending = listOf(
            PendingQuestions(
                sessionId = "s-1",
                toolUseId = "toolu_01",
                source = QuestionsSource.Ask,
                questions = listOf(
                    Question(
                        question = "Which transport?",
                        header = "Transport",
                        options = listOf(
                            QuestionOption(label = "WebSocket (Recommended)", description = "One socket per phone", preview = "ws://"),
                            QuestionOption(label = "HTTP polling", description = "", preview = null),
                        ),
                        multiSelect = false,
                        detail = null,
                    ),
                ),
                askedAt = 1792756800000,
                deadline = 1792757400000,
            ),
            PendingQuestions(
                sessionId = "s-2",
                toolUseId = "grill-3",
                source = QuestionsSource.Grill,
                questions = listOf(
                    Question(
                        question = "Which screens first?",
                        header = "",
                        options = listOf(
                            QuestionOption(label = "Sessions", description = "The list", preview = null),
                            QuestionOption(label = "Terminal", description = "One session", preview = null),
                        ),
                        multiSelect = true,
                        detail = "The rest can wait.",
                    ),
                ),
                askedAt = 1792756900000,
                deadline = null,
            ),
        ),
    ),
    "questions-settled" to ServerMessage.QuestionsSettled(
        sessionId = "s-1",
        toolUseId = "toolu_01",
        outcome = QuestionsOutcome.Answered,
        answeredOn = AnsweredOn.Phone,
    ),
    "questions-settled-withdrawn" to ServerMessage.QuestionsSettled(
        sessionId = "s-1",
        toolUseId = "toolu_01",
        outcome = QuestionsOutcome.Withdrawn,
        answeredOn = null,
    ),
    "answer-result" to ServerMessage.AnswerResult(sessionId = "s-1", toolUseId = "toolu_01", ok = true, error = null),
    "answer-result-error" to ServerMessage.AnswerResult(
        sessionId = "s-1",
        toolUseId = "toolu_01",
        ok = false,
        error = "The questions were already answered",
    ),
    "archive-result" to ServerMessage.ArchiveResult(sessionId = "s-1", ok = true, error = null),
    "archive-result-error" to ServerMessage.ArchiveResult(sessionId = "s-1", ok = false, error = "Could not stop the session"),
    "archived" to ServerMessage.Archived(sessionId = "s-1"),
    "land-result" to ServerMessage.LandResult(
        sessionId = "s-1",
        action = LandAction.Land,
        ok = true,
        text = "Landed #432 · 2nd in switchboard's lane",
    ),
    "land-result-error" to ServerMessage.LandResult(
        sessionId = "s-1",
        action = LandAction.Unland,
        ok = false,
        error = "Could not unland #432: it is not landed",
    ),
    "sessions-land" to ServerMessage.Sessions(
        sessions = listOf(
            PhoneSession(
                id = "s-1",
                name = "Phone landing",
                project = "switchboard",
                projectPath = SWITCHBOARD_PATH,
                remote = null,
                state = SessionState.Idle,
                waiting = null,
                owner = TerminalOwner.Mac,
                changedAt = 1792756980000,
                land = PhoneLand(repository = "jblaak/switchboard", number = 432, offer = LandOffer.Landed, label = "Landed · 2nd in switchboard", dot = PrDot.Green),
            ),
        ),
    ),
    "voice-status-ready" to ServerMessage.VoiceStatusChanged(VoiceStatus.Ready),
    "voice-status-no-whisper" to ServerMessage.VoiceStatusChanged(VoiceStatus.NoWhisper),
    "voice-status-preparing" to ServerMessage.VoiceStatusChanged(VoiceStatus.Preparing(progress = 0.43)),
    "voice-status-prepare-failed" to ServerMessage.VoiceStatusChanged(VoiceStatus.PrepareFailed(reason = "The download stopped.")),
    "mac-battery" to ServerMessage.MacBatteryChanged(MacBattery(percent = 37, charging = true)),
    "mac-battery-none" to ServerMessage.MacBatteryChanged(battery = null),
    "voice-result-text" to ServerMessage.VoiceTranscribed(voiceId = "v-1", result = VoiceResult.Text(text = "Fix the failing test in the codec.")),
    "voice-result-empty" to ServerMessage.VoiceTranscribed(voiceId = "v-1", result = VoiceResult.Empty),
    "voice-result-unavailable" to ServerMessage.VoiceTranscribed(voiceId = "v-1", result = VoiceResult.Unavailable(VoiceStatus.Preparing(progress = null))),
    "voice-result-failed" to ServerMessage.VoiceTranscribed(voiceId = "v-1", result = VoiceResult.Failed(reason = "Whisper stopped.")),
    "ask-result-confident" to ServerMessage.AskResult(
        requestId = "r-1",
        result = PhoneAskResult.Confident(sessionId = "s-4", project = "switchboard"),
    ),
    "ask-result-unsure" to ServerMessage.AskResult(
        requestId = "r-1",
        result = PhoneAskResult.Unsure(
            candidates = listOf(
                AskCandidate(path = SWITCHBOARD_PATH, folder = "switchboard", recentTitle = "Release notes for v2.8.1"),
                AskCandidate(path = "/Users/joris/Development/james", folder = "james", recentTitle = null),
            ),
            prompt = "Bump the release notes",
        ),
    ),
    "ask-result-no-match" to ServerMessage.AskResult(
        requestId = "r-1",
        result = PhoneAskResult.NoMatch(reason = "None of your projects mention release notes."),
    ),
    "ask-result-failed" to ServerMessage.AskResult(
        requestId = "r-1",
        result = PhoneAskResult.Failed(reason = "Claude is not signed in."),
    ),
    "ask-result-cancelled" to ServerMessage.AskResult(requestId = "r-1", result = PhoneAskResult.Cancelled),
    "ask-started" to ServerMessage.AskStarted(requestId = "r-1", sessionId = "s-4"),
    "ask-error" to ServerMessage.AskError(requestId = "r-1", error = "Another request is still running."),
    "projects" to ServerMessage.Projects(
        projects = listOf(
            PhoneProject(path = SWITCHBOARD_PATH, folder = "switchboard", running = 2),
            PhoneProject(path = "/Users/joris/Development/james", folder = "james", running = 0),
        ),
    ),
    "revoked" to ServerMessage.Revoked,
    "grill" to ServerMessage.Grill(
        views = listOf(
            GrillView(
                sessionId = "s-1",
                roundId = "b-41",
                revision = 1,
                preamble = "The agents are back.",
                questions = listOf(
                    GrillQuestionView(
                        number = 1,
                        title = "Where the drafts live",
                        reason = "Both the window and the phone edit them.",
                        recommendation = "In the main process, per session.",
                        answer = GrillAnswer.Accepted,
                        setAside = null,
                        mark = null,
                        asked = false,
                        explanation = null,
                    ),
                    GrillQuestionView(
                        number = 2,
                        title = "How long to keep a draft",
                        reason = "Drafts cost little.",
                        recommendation = "(b) Until the round closes: nothing outlives it.",
                        choices = Choices(
                            lead = "Drafts cost little.",
                            list = listOf(Choice("a", "Forever"), Choice("b", "Until the round closes")),
                            after = "",
                        ),
                        recommendedChoice = "b",
                        answer = GrillAnswer.Overridden(text = "(a) Forever"),
                        setAside = GrillAnswer.Noted(note = "keep it small"),
                        mark = GrillMark.Changed,
                        asked = true,
                        explanation = "Because a closed round has nothing to come back to.",
                    ),
                    GrillQuestionView(
                        number = 3,
                        title = "Syncing to the phone",
                        reason = "The phone may be offline.",
                        recommendation = "Send the whole list on every change.",
                        answer = null,
                        setAside = null,
                        mark = GrillMark.New,
                        asked = false,
                        explanation = null,
                    ),
                ),
                dropped = 1,
                agentsRunning = 2,
                send = GrillSendState.Queued,
                asking = 2,
            ),
        ),
    ),
    "grill-none" to ServerMessage.Grill(views = emptyList()),
    "grill-error" to ServerMessage.GrillError(sessionId = "s-1", roundId = "b-41", error = "Claude is busy; send once it stops"),
    "welcome-features" to ServerMessage.Welcome(
        protocol = 1,
        macName = "Joris MacBook Pro",
        deviceId = "d-7",
        addresses = listOf("192.168.1.20"),
        features = listOf("chat"),
    ),
    "chat" to ServerMessage.Chat(
        sessionId = "s-1",
        available = true,
        messages = listOf(
            ChatMessage(id = "u1:0", role = ChatRole.User, text = "Fix the login"),
            ChatMessage(id = "a1:0", role = ChatRole.Tool, text = "Ran: git status"),
            ChatMessage(id = "a2:0", role = ChatRole.Assistant, text = "Fixed it."),
        ),
    ),
    "chat-unavailable" to ServerMessage.Chat(sessionId = "s-1", available = false, messages = emptyList()),
    "chat-append" to ServerMessage.ChatAppend(
        sessionId = "s-1",
        messages = listOf(ChatMessage(id = "a3:0", role = ChatRole.Assistant, text = "Pushed.")),
    ),
) + planServerFixtures
