package dev.jblaak.switchboard.ui.plans

import dev.jblaak.switchboard.protocol.NodeState
import dev.jblaak.switchboard.protocol.PhoneIssueRef
import dev.jblaak.switchboard.protocol.PhonePlan
import dev.jblaak.switchboard.protocol.PhonePlanIssue
import dev.jblaak.switchboard.protocol.PhonePlanStart
import dev.jblaak.switchboard.protocol.PhonePlanSummary

/** What an issue's detail offers. */
sealed interface IssueAction {
    /** A running session owns the issue: open it. */
    data class OpenSession(val sessionId: String) : IssueAction

    /** Start a session on it; [stacked] on a locked issue, which starts on its blocker's PR; [ticket] on a wayfinder map. */
    data class Start(val stacked: Boolean, val ticket: Boolean) : IssueAction

    /** Done, in review, or claimed elsewhere: nothing to start. */
    data object None : IssueAction
}

fun issueActionOf(issue: PhonePlanIssue, wayfinder: Boolean): IssueAction {
    issue.sessionId?.let { return IssueAction.OpenSession(it) }
    return when (issue.state) {
        NodeState.Ready -> IssueAction.Start(stacked = false, ticket = wayfinder)
        NodeState.Locked -> IssueAction.Start(stacked = true, ticket = wayfinder)
        else -> IssueAction.None
    }
}

/** What the top of a plan's screen offers. */
sealed interface PlanAction {
    /** Start level [level]: one session with an agent per Ready issue in [issues]. */
    data class StartLevel(val level: Int, val issues: List<PhoneIssueRef>) : PlanAction

    /** A wayfinder map's Next ticket and Reconcile. */
    data object MapLaunchers : PlanAction

    data object None : PlanAction
}

fun planActionOf(plan: PhonePlan): PlanAction {
    if (plan.wayfinder) return PlanAction.MapLaunchers
    val current = plan.current ?: return PlanAction.None
    if (plan.levelStart.isEmpty()) return PlanAction.None
    return PlanAction.StartLevel(current, plan.levelStart)
}

enum class LevelStatus { Cleared, Current, Ahead }

/** Every level before the current one is cleared, and every level once the plan is ([current] null). */
fun levelStatusOf(level: Int, current: Int?): LevelStatus {
    return when {
        current == null || level < current -> LevelStatus.Cleared
        level == current -> LevelStatus.Current
        else -> LevelStatus.Ahead
    }
}

/** Closed one way or another: merged, closed, done or not planned. */
val NodeState.isClosed: Boolean
    get() = this == NodeState.Merged || this == NodeState.Closed || this == NodeState.Done || this == NodeState.NotPlanned

/** Whether [problem] belongs by the button for [start]; an issue's start matches whatever was chosen for its branch. */
fun StartProblem.isFor(start: PhonePlanStart): Boolean = this.start.withoutChoice() == start.withoutChoice()

/** Whether the spinner belongs on the button for [start]. */
fun PhonePlanStart?.isStarting(start: PhonePlanStart): Boolean = this != null && withoutChoice() == start.withoutChoice()

private fun PhonePlanStart.withoutChoice(): PhonePlanStart = if (this is PhonePlanStart.Issue) copy(existing = null) else this

/** How far a listed plan has got, as its row says it. */
sealed interface PlanProgress {
    /** An epic on [level] of [levels], [done] of [total] issues closed. */
    data class OnLevel(val level: Int, val levels: Int, val done: Int, val total: Int) : PlanProgress

    /** An epic with every issue closed, or one the Mac has not laid out yet. */
    data class Counted(val done: Int, val total: Int) : PlanProgress

    /** A wayfinder map: its open tickets. */
    data class Tickets(val open: Int) : PlanProgress
}

fun progressOf(plan: PhonePlanSummary): PlanProgress {
    if (plan.wayfinder) return PlanProgress.Tickets(open = (plan.total - plan.done).coerceAtLeast(0))
    val current = plan.current ?: return PlanProgress.Counted(plan.done, plan.total)
    return PlanProgress.OnLevel(current, plan.levels, plan.done, plan.total)
}
