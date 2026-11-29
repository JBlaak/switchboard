package dev.jblaak.switchboard.protocol

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

/**
 * Who a session's terminal is sized for: one active device per session. Compare [Device.deviceId] with this
 * phone's own to tell "here" from "another phone".
 */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("kind")
sealed interface TerminalOwner {

    @Serializable
    @SerialName("mac")
    data object Mac : TerminalOwner

    @Serializable
    @SerialName("device")
    data class Device(val deviceId: String, val name: String) : TerminalOwner
}

/** A running session as the phone lists it, in the sidebar's order. */
@Serializable
data class PhoneSession(
    /** The session's current id; follows re-keys (see [ServerMessage.SessionRekeyed]). */
    val id: String,
    val name: String,
    /** The project's folder name, e.g. "switchboard". */
    val project: String,
    val projectPath: String,
    /** "user@host" for an SSH session, else null. */
    val remote: String?,
    val state: SessionState,
    /** Why it needs you, when it does. */
    val waiting: WaitingReason?,
    val owner: TerminalOwner,
    /** Epoch ms of the last state change. */
    val changedAt: Long,
    /** Set when Switchboard started the session itself for a pull request; absent for the user's own and from older Macs. */
    val errand: PhoneErrand? = null,
    /** What Land it shows for the session's pull request; absent when there is nothing to show, and from older Macs. */
    val land: PhoneLand? = null,
    /**
     * Epoch ms the session is snoozed until; absent when it isn't, and from older Macs. Hidden from the list by this
     * phone's clock and shown under Snoozed meanwhile.
     */
    val snoozedUntil: Long? = null,
)

/**
 * A session's pull request as Land it offers it, by the Mac's rules: [LandOffer.Land] on your own open PR,
 * [LandOffer.Draft] (disabled, [label] says why) on a draft, [LandOffer.Landed] once it is in its lane ([label] is
 * its stage, "Landed · 2nd in switchboard").
 */
@Serializable
data class PhoneLand(
    /** `owner/repo`. */
    val repository: String,
    val number: Int,
    val offer: LandOffer,
    /** "Land it", the draft's hint, or the landed stage. */
    val label: String,
    /** How the PR is doing, as the Mac's sidebar chip shows it; null until GitHub has said, and from older Macs. */
    val dot: PrDot? = null,
)

/** A pull request's status dot: its checks, or a check mark once merged. */
@Serializable
enum class PrDot {
    @SerialName("merged")
    Merged,

    @SerialName("green")
    Green,

    @SerialName("amber")
    Amber,

    @SerialName("red")
    Red,
}

@Serializable
enum class LandOffer {
    @SerialName("land")
    Land,

    @SerialName("draft")
    Draft,

    @SerialName("landed")
    Landed,
}

/**
 * What an errand session is doing for which pull request: the Merge manager's fix errands and the merge queue's
 * Nudge and Fix. The list keeps errands out of its own sections; a stuck one also stays in Needs you.
 */
@Serializable
data class PhoneErrand(
    val kind: ErrandKind,
    /** The pull request's number. */
    val number: Int,
    /** `owner/repo`. */
    val repository: String,
    /** In a few words: "fixing checks", "rebasing", "nudging the reviewer", "stopped: asks". */
    val doing: String,
    /** Stuck: it stopped without finishing, and only the user can move it on. */
    val needsYou: Boolean,
)

@Serializable
enum class ErrandKind {
    /** Fixes a pull request's checks or conflict: a wrench. */
    @SerialName("fix")
    Fix,

    /** Nudges a reviewer: a paper plane. */
    @SerialName("nudge")
    Nudge,
}

@Serializable
enum class SessionState {
    /** A turn is running. */
    @SerialName("busy")
    Busy,

    /** Waiting for a prompt. */
    @SerialName("idle")
    Idle,

    /** Blocked on the user. */
    @SerialName("needs-you")
    NeedsYou,
}

@Serializable
enum class WaitingReason {
    /** Questions the app can answer. */
    @SerialName("questions")
    Questions,

    /** Something in the terminal. */
    @SerialName("terminal")
    Terminal,
}

/** A local project Ask Patch may start a session in. */
@Serializable
data class PhoneProject(
    val path: String,
    /** The folder name it is listed under. */
    val folder: String,
    /** Sessions running in it right now. */
    val running: Int,
)

/** What came of an Ask Patch request. */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("kind")
sealed interface PhoneAskResult {

    @Serializable
    @SerialName("confident")
    data class Confident(val sessionId: String, val project: String) : PhoneAskResult

    /** Up to three [candidates], best first. */
    @Serializable
    @SerialName("unsure")
    data class Unsure(val candidates: List<AskCandidate>, val prompt: String) : PhoneAskResult

    /** Patch's one line; the phone shows the project list next. */
    @Serializable
    @SerialName("noMatch")
    data class NoMatch(val reason: String) : PhoneAskResult

    @Serializable
    @SerialName("failed")
    data class Failed(val reason: String) : PhoneAskResult

    @Serializable
    @SerialName("cancelled")
    data object Cancelled : PhoneAskResult
}

/** Whether the Mac can turn speech into text right now. Whisper runs on the Mac; its model downloads on first use. */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("kind")
sealed interface VoiceStatus {

    @Serializable
    @SerialName("ready")
    data object Ready : VoiceStatus

    /** `whisper-cli` isn't installed: `brew install whisper-cpp`. */
    @Serializable
    @SerialName("no-whisper")
    data object NoWhisper : VoiceStatus

    /** The model is downloading; [progress] is 0–1, null while the size is unknown. */
    @Serializable
    @SerialName("preparing")
    data class Preparing(val progress: Double?) : VoiceStatus

    /** The download failed; the next recording tries again. */
    @Serializable
    @SerialName("prepare-failed")
    data class PrepareFailed(val reason: String) : VoiceStatus
}

/** What came of one recording. */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("kind")
sealed interface VoiceResult {

    /** Whisper's transcript after Haiku's cleanup, or the raw transcript if the cleanup failed. */
    @Serializable
    @SerialName("text")
    data class Text(val text: String) : VoiceResult

    /** Nothing was heard. */
    @Serializable
    @SerialName("empty")
    data object Empty : VoiceResult

    /** Sent straight after the start when the Mac can't transcribe; never [VoiceStatus.Ready]. */
    @Serializable
    @SerialName("unavailable")
    data class Unavailable(val status: VoiceStatus) : VoiceResult

    @Serializable
    @SerialName("failed")
    data class Failed(val reason: String) : VoiceResult
}

/** A project Patch thinks the request may be about, with its most recent session title. */
@Serializable
data class AskCandidate(
    val path: String,
    val folder: String,
    val recentTitle: String?,
)

/** The Mac's battery, shown next to the Mac's name. */
@Serializable
data class MacBattery(
    /** 0–100. */
    val percent: Int,
    /** Plugged in and filling up; false when full on the charger, or running on the battery. */
    val charging: Boolean,
)

/** Why a pairing attempt was turned away. */
@Serializable
enum class PairRejection {
    @SerialName("expired")
    Expired,

    @SerialName("wrong-code")
    WrongCode,

    @SerialName("locked-out")
    LockedOut,

    @SerialName("declined")
    Declined,

    @SerialName("not-pairing")
    NotPairing,
}

/** One message of a session's chat view, as the Mac read it from the transcript. */
@Serializable
data class ChatMessage(
    /** Stable across reads, for the list's keys. */
    val id: String,
    val role: ChatRole,
    val text: String,
)

@Serializable
enum class ChatRole {
    /** A prompt. */
    @SerialName("user")
    User,

    /** Claude's text. */
    @SerialName("assistant")
    Assistant,

    /** One tool call, as one line, such as "Ran: git status". */
    @SerialName("tool")
    Tool,
}

/** What a Mac can do beyond the protocol version, named in [ServerMessage.Welcome.features]. */
object MacFeatures {
    /** [ClientMessage.ChatSubscribe], answered with [ServerMessage.Chat] and [ServerMessage.ChatAppend]. */
    const val CHAT = "chat"

    /** [ClientMessage.LandCheck], [ClientMessage.Land] and [ClientMessage.Unland], with [PhoneSession.land]. */
    const val LAND = "land"

    /** [ClientMessage.Snooze], with [PhoneSession.snoozedUntil]. */
    const val SNOOZE = "snooze"

    /** [ClientMessage.PlansList], [ClientMessage.PlanGet] and [ClientMessage.PlanStart], for the Plans tab. */
    const val PLANS = "plans"
}
