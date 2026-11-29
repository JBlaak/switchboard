package dev.jblaak.switchboard.ui.plans

import dev.jblaak.switchboard.link.LinkState
import dev.jblaak.switchboard.protocol.MacFeatures
import dev.jblaak.switchboard.protocol.NodeState
import dev.jblaak.switchboard.protocol.PhoneIssueRef
import dev.jblaak.switchboard.protocol.PhonePlan
import dev.jblaak.switchboard.protocol.PhonePlanIssue
import dev.jblaak.switchboard.protocol.PhonePlanLevel
import dev.jblaak.switchboard.protocol.PhonePlanSection
import dev.jblaak.switchboard.protocol.PhonePlanSummary
import dev.jblaak.switchboard.protocol.PlanSectionKind
import dev.jblaak.switchboard.ui.connected.DEVICE_ID
import dev.jblaak.switchboard.ui.connected.FakePhoneLink

const val REPO = "jblaak/switchboard"
const val SWITCHBOARD = "/Users/joris/Development/JBlaak/switchboard"

val EPIC_REF = PlanRef(REPO, 540, SWITCHBOARD, "Plans on the Android app")

/** Connected to a Mac that names the Plans tab, or, with [plans] false, to one that predates it. */
fun FakePhoneLink.connectedToMac(plans: Boolean = true) {
    state.value = LinkState.Connected(DEVICE_ID, "joris-mbp.local", if (plans) setOf(MacFeatures.PLANS) else emptySet())
}

fun planIssue(number: Int, state: NodeState = NodeState.Ready, sessionId: String? = null): PhonePlanIssue {
    return PhonePlanIssue(
        repository = REPO,
        number = number,
        title = "Issue $number",
        state = state,
        summary = "",
        acceptance = emptyList(),
        pullRequests = emptyList(),
        blockedBy = emptyList(),
        unlocks = emptyList(),
        ticketType = null,
        sessionId = sessionId,
    )
}

fun phonePlan(
    number: Int = 540,
    wayfinder: Boolean = false,
    current: Int? = 2,
    issues: List<PhonePlanIssue> = listOf(planIssue(541, NodeState.Merged), planIssue(542)),
    levelStart: List<PhoneIssueRef> = listOf(PhoneIssueRef(REPO, 542)),
): PhonePlan {
    return PhonePlan(
        repository = REPO,
        number = number,
        title = "Plans on the Android app",
        wayfinder = wayfinder,
        projectPath = SWITCHBOARD,
        parent = null,
        current = current,
        levels = listOf(PhonePlanLevel(1, issues.map { it.ref })),
        issues = issues,
        warnings = emptyList(),
        levelStart = levelStart,
    )
}

fun planSummary(number: Int = 540, wayfinder: Boolean = false, current: Int? = 2, done: Int = 3, total: Int = 7): PhonePlanSummary {
    return PhonePlanSummary(REPO, number, "Plan $number", wayfinder, SWITCHBOARD, current, levels = 3, done = done, total = total)
}

fun pinnedSection(vararg plans: PhonePlanSummary): PhonePlanSection {
    return PhonePlanSection(PlanSectionKind.Pinned, "Pinned", projectPath = null, plans = plans.toList())
}
