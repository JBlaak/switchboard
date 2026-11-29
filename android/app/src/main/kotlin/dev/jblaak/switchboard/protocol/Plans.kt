package dev.jblaak.switchboard.protocol

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

/*
 * The phone's Plans tab: mirrors the "Plans" shapes in `src/domain/phone/protocol.ts`. A plan is a GitHub issue with
 * sub-issues (an epic), a standalone `ready-for-agent` issue, or a wayfinder map (`wayfinder:map`). The Mac does all
 * the reading and laying out; the phone only draws what it is sent. Everything here is only for a Mac that names
 * [MacFeatures.PLANS].
 */

/** An issue, by `owner/repo` and number. */
@Serializable
data class PhoneIssueRef(
    val repository: String,
    val number: Int,
)

/** One plan as the Plans tab lists it. */
@Serializable
data class PhonePlanSummary(
    val repository: String,
    val number: Int,
    val title: String,
    /** Labelled `wayfinder:map`: its tickets are decisions, worked with `/wayfinder`. */
    val wayfinder: Boolean,
    /** The local project it is read and started in; sent back in `plan-get` and `plan-start`. */
    val projectPath: String,
    /** The 1-based level you are on; null once the plan is cleared, or before the Mac has laid it out. */
    val current: Int?,
    val levels: Int,
    /** Closed issues, across every level. */
    val done: Int,
    val total: Int,
)

/**
 * A group of plans on the Plans tab: the plans pinned on the Mac first ([PlanSectionKind.Pinned], no [projectPath]),
 * then one per local project with a running session, newest first.
 */
@Serializable
data class PhonePlanSection(
    val kind: PlanSectionKind,
    /** "Pinned", or the project's folder name. */
    val title: String,
    val projectPath: String?,
    val plans: List<PhonePlanSummary>,
    /** This section could not be read (`gh` failed, rate limited); [plans] is empty then. */
    val error: String? = null,
)

@Serializable
enum class PlanSectionKind {
    @SerialName("pinned")
    Pinned,

    @SerialName("project")
    Project,
}

/** An issue another one is blocked by: in the plan, or [outside] it. */
@Serializable
data class PhonePlanBlocker(
    val repository: String,
    val number: Int,
    val title: String,
    val state: IssueState,
    val outside: Boolean,
)

@Serializable
enum class IssueState {
    @SerialName("open")
    Open,

    @SerialName("closed")
    Closed,
}

/** A PR that closes a plan issue. */
@Serializable
data class PhonePlanPullRequest(
    val number: Int,
    val state: PullRequestState,
    val draft: Boolean,
    val additions: Int,
    val deletions: Int,
)

@Serializable
enum class PullRequestState {
    @SerialName("open")
    Open,

    @SerialName("merged")
    Merged,

    @SerialName("closed")
    Closed,
}

/** One line of an issue's acceptance checklist. */
@Serializable
data class PhonePlanAcceptance(
    val text: String,
    val done: Boolean,
)

/** One issue of a plan, laid out. */
@Serializable
data class PhonePlanIssue(
    val repository: String,
    val number: Int,
    val title: String,
    /** As the Mac's diagram colours it. */
    val state: NodeState,
    /** The first lines of the issue body, as Markdown. */
    val summary: String,
    val acceptance: List<PhonePlanAcceptance>,
    val pullRequests: List<PhonePlanPullRequest>,
    val blockedBy: List<PhonePlanBlocker>,
    /** The plan issues this one unblocks, in level and row order. */
    val unlocks: List<PhoneIssueRef>,
    /** On a wayfinder map: the ticket's kind, when labelled. */
    val ticketType: WayfinderTicketType? = null,
    /** The running session that owns this issue (its branch or PR), when there is one. */
    val sessionId: String?,
) {
    val ref: PhoneIssueRef get() = PhoneIssueRef(repository, number)
}

/** How the Mac's plan diagram colours an issue. */
@Serializable
enum class NodeState {
    @SerialName("merged")
    Merged,

    @SerialName("closed")
    Closed,

    @SerialName("done")
    Done,

    @SerialName("not-planned")
    NotPlanned,

    @SerialName("review")
    Review,

    @SerialName("draft")
    Draft,

    @SerialName("claimed")
    Claimed,

    @SerialName("ready")
    Ready,

    @SerialName("locked")
    Locked,
}

/** A wayfinder ticket's kind. */
@Serializable
enum class WayfinderTicketType {
    @SerialName("research")
    Research,

    @SerialName("prototype")
    Prototype,

    @SerialName("grilling")
    Grilling,

    @SerialName("task")
    Task,
}

/** The issue above a plan, shown as a breadcrumb. */
@Serializable
data class PhonePlanParent(
    val repository: String,
    val number: Int,
    val title: String,
)

/** One level of a plan: its issues in the Mac's drawing order. */
@Serializable
data class PhonePlanLevel(
    val level: Int,
    val issues: List<PhoneIssueRef>,
)

/** A plan, laid out in levels, as the phone draws it. */
@Serializable
data class PhonePlan(
    val repository: String,
    val number: Int,
    val title: String,
    val wayfinder: Boolean,
    val projectPath: String,
    val parent: PhonePlanParent?,
    /** The 1-based level you are on; null once the plan is cleared. */
    val current: Int?,
    /** Level 1 first. */
    val levels: List<PhonePlanLevel>,
    /** Every plan issue once: look them up by repository and number. */
    val issues: List<PhonePlanIssue>,
    /** Problems with the plan, in words. */
    val warnings: List<String>,
    /** What Start level would start on the current level: its Ready issues. Empty on a wayfinder map. */
    val levelStart: List<PhoneIssueRef>,
) {
    val ref: PhoneIssueRef get() = PhoneIssueRef(repository, number)

    fun issueOrNull(ref: PhoneIssueRef): PhonePlanIssue? = issues.firstOrNull { it.repository == ref.repository && it.number == ref.number }
}

/** What a phone asks to start from a plan. */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("kind")
sealed interface PhonePlanStart {

    /**
     * A session on one issue, in a worktree on a branch named after it (or `/wayfinder <map> <ticket>` on a
     * wayfinder ticket). [existing] answers an earlier `plan-start-failed` that named an existing branch.
     */
    @Serializable
    @SerialName("issue")
    data class Issue(
        val repository: String,
        val number: Int,
        val existing: ExistingBranchChoice? = null,
    ) : PhonePlanStart

    /** Start level: one session coordinating an agent per Ready issue of the current level. */
    @Serializable
    @SerialName("level")
    data object Level : PhonePlanStart

    /** A wayfinder map's launcher. */
    @Serializable
    @SerialName("launcher")
    data class Launcher(val launcher: MapLauncher) : PhonePlanStart
}

/** What to do with an issue's branch that exists already. */
@Serializable
enum class ExistingBranchChoice {
    /** Delete it and its changes, and start fresh. */
    @SerialName("replace")
    Replace,

    /** Continue on it. */
    @SerialName("reuse")
    Reuse,
}

@Serializable
enum class MapLauncher {
    /** Next ticket: `/wayfinder`. */
    @SerialName("next")
    Next,

    /** Reconcile: `/reconciling-the-map`. */
    @SerialName("reconcile")
    Reconcile,
}

/** The branch an issue's session would start on exists already. */
@Serializable
data class PhoneExistingBranch(
    val branch: String,
    /** Uncommitted changes in its worktree. */
    val changedFiles: Int,
    /** Commits on it the default branch lacks. */
    val ahead: Int,
    /** It is the main checkout's branch, which Replace may not delete. */
    val main: Boolean,
    /** The session that last worked on it, when it is still running. */
    val sessionId: String?,
)
