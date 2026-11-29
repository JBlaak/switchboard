package dev.jblaak.switchboard.protocol

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Phone to Mac: one JSON text frame each, discriminated by `type`. */
@Serializable
sealed interface ClientMessage {

    /** First message on every connection. */
    @Serializable
    @SerialName("hello")
    data class Hello(val protocol: Int, val appVersion: String) : ClientMessage

    /** Only on a pairing connection. */
    @Serializable
    @SerialName("pair")
    data class Pair(val code: String, val deviceName: String) : ClientMessage

    /** Start streaming a session: replay, then live output, at this device's size. */
    @Serializable
    @SerialName("attach")
    data class Attach(val sessionId: String, val cols: Int, val rows: Int) : ClientMessage

    @Serializable
    @SerialName("detach")
    data class Detach(val sessionId: String) : ClientMessage

    /** This device's terminal size changed; applied only while it owns the session. */
    @Serializable
    @SerialName("size")
    data class Size(val sessionId: String, val cols: Int, val rows: Int) : ClientMessage

    /** Make this device the active one for the session. */
    @Serializable
    @SerialName("use-here")
    data class UseHere(val sessionId: String) : ClientMessage

    /** Bytes for the PTY; dropped unless this device owns the session. */
    @Serializable
    @SerialName("input")
    data class Input(val sessionId: String, val data: String) : ClientMessage

    /** Answering also makes this device the active one. */
    @Serializable
    @SerialName("answer")
    data class Answer(val sessionId: String, val toolUseId: String, val answers: Answers) : ClientMessage

    /**
     * Ask Patch: route [text] to a project. One request per device at a time. [cols] and [rows] are this
     * phone's terminal size, so a session it starts opens at that size; left out when unknown.
     */
    @Serializable
    @SerialName("ask")
    data class Ask(
        val requestId: String,
        val text: String,
        val cols: Int? = null,
        val rows: Int? = null,
    ) : ClientMessage

    @Serializable
    @SerialName("ask-cancel")
    data class AskCancel(val requestId: String) : ClientMessage

    /**
     * Start the session in a picked project; [prompt] is Patch's (unsure) or the typed text (no match). [cols]
     * and [rows] are as on [Ask].
     */
    @Serializable
    @SerialName("ask-start")
    data class AskStart(
        val requestId: String,
        val projectPath: String,
        val prompt: String,
        val cols: Int? = null,
        val rows: Int? = null,
    ) : ClientMessage

    @Serializable
    @SerialName("list-projects")
    data object ListProjects : ClientMessage

    /** Archive the session, as ⌘E does on the Mac: it is stopped first, and stays listed if that fails. */
    @Serializable
    @SerialName("archive")
    data class Archive(val sessionId: String) : ClientMessage

    /**
     * Snooze the session until [until] (epoch ms), or wake it with null, as the Mac's moon does: nothing is stopped.
     * The next `sessions` says so. Only to a Mac that named [MacFeatures.SNOOZE].
     */
    @Serializable
    @SerialName("snooze")
    data class Snooze(val sessionId: String, val until: Long?) : ClientMessage

    /**
     * Voice input: a recording starts. [sessionId], when the phone is in a session, primes Whisper and the cleanup
     * with that session's project. One recording at a time; a new start drops the previous one.
     */
    @Serializable
    @SerialName("voice-start")
    data class VoiceStart(val voiceId: String, val sessionId: String? = null) : ClientMessage

    /** The next piece of audio: base64 of 16 kHz mono signed 16-bit little-endian PCM. [seq] counts from 0, without gaps. */
    @Serializable
    @SerialName("voice-chunk")
    data class VoiceChunk(val voiceId: String, val seq: Int, val audio: String) : ClientMessage

    /** The user let go: transcribe what arrived. One [ServerMessage.VoiceTranscribed] follows. */
    @Serializable
    @SerialName("voice-end")
    data class VoiceEnd(val voiceId: String) : ClientMessage

    /** The user slid off the mic: drop the recording. Nothing follows. */
    @Serializable
    @SerialName("voice-cancel")
    data class VoiceCancel(val voiceId: String) : ClientMessage

    /**
     * A draft answer to the question at [place] of the round, given against [revision]; null takes it back. The
     * Mac keeps the draft and sends the next `grill` to every device.
     */
    @Serializable
    @SerialName("grill-answer")
    data class GrillAnswerGiven(
        val sessionId: String,
        val roundId: String,
        val revision: Int,
        val place: Int,
        val answer: GrillAnswer?,
    ) : ClientMessage

    /** Ask about the question at [place]: [text] is the question for Claude; null is Wait, what?. The round stays open. */
    @Serializable
    @SerialName("grill-ask")
    data class GrillAsk(
        val sessionId: String,
        val roundId: String,
        val revision: Int,
        val place: Int,
        val text: String?,
    ) : ClientMessage

    /** Type the answers into the session now. */
    @Serializable
    @SerialName("grill-send")
    data class GrillSend(val sessionId: String, val roundId: String) : ClientMessage

    /** Send the answers once the session's research agents are done. */
    @Serializable
    @SerialName("grill-queue")
    data class GrillQueue(val sessionId: String, val roundId: String) : ClientMessage

    @Serializable
    @SerialName("grill-cancel-queue")
    data class GrillCancelQueue(val sessionId: String, val roundId: String) : ClientMessage

    /**
     * Show the session as a chat: a [ServerMessage.Chat] with its messages so far, then [ServerMessage.ChatAppend]s
     * as its transcript grows, until [ChatUnsubscribe] or the connection ends. Only to a Mac that named
     * [MacFeatures.CHAT].
     */
    @Serializable
    @SerialName("chat-subscribe")
    data class ChatSubscribe(val sessionId: String) : ClientMessage

    @Serializable
    @SerialName("chat-unsubscribe")
    data class ChatUnsubscribe(val sessionId: String) : ClientMessage

    /**
     * Read the session's pull requests from GitHub now, so its [PhoneSession.land] knows a draft from a ready PR; the
     * next `sessions` carries it. Sent when the session's screen opens. Only to a Mac that named [MacFeatures.LAND].
     */
    @Serializable
    @SerialName("land-check")
    data class LandCheck(val sessionId: String) : ClientMessage

    /** Land it: hand the session's PR to the Merge manager, which merges it once approved and green. */
    @Serializable
    @SerialName("land")
    data class Land(val sessionId: String) : ClientMessage

    /** Take the session's landed PR back out of its lane. */
    @Serializable
    @SerialName("unland")
    data class Unland(val sessionId: String) : ClientMessage

    /** The Plans tab: answered with [ServerMessage.Plans]. Only to a Mac that named [MacFeatures.PLANS]. */
    @Serializable
    @SerialName("plans-list")
    data object PlansList : ClientMessage

    /** One plan, laid out: answered with [ServerMessage.Plan] or [ServerMessage.PlanError]. Sent again to refresh. */
    @Serializable
    @SerialName("plan-get")
    data class PlanGet(val repository: String, val number: Int, val projectPath: String) : ClientMessage

    /**
     * Start work from [plan] in [projectPath], active on this phone from the start like an Ask Patch session.
     * Answered with [ServerMessage.PlanStarted] or [ServerMessage.PlanStartFailed]. [cols] and [rows] are as on [Ask].
     */
    @Serializable
    @SerialName("plan-start")
    data class PlanStart(
        val requestId: String,
        val projectPath: String,
        val plan: PhoneIssueRef,
        val start: PhonePlanStart,
        val cols: Int? = null,
        val rows: Int? = null,
    ) : ClientMessage
}
