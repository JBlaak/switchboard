package dev.jblaak.switchboard.ui.plans

import dev.jblaak.switchboard.protocol.ExistingBranchChoice
import dev.jblaak.switchboard.protocol.NodeState
import dev.jblaak.switchboard.protocol.PhoneIssueRef
import dev.jblaak.switchboard.protocol.PhonePlanStart
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanRulesTest {

    @Test
    fun `an issue a session owns offers to open it`() {
        /* Given */
        val issue = planIssue(542, NodeState.Claimed, sessionId = "s-4")

        /* When */
        val action = issueActionOf(issue, wayfinder = false)

        /* Then */
        assertEquals(IssueAction.OpenSession("s-4"), action)
    }

    @Test
    fun `a ready issue offers a start`() {
        /* Given */
        val issue = planIssue(542, NodeState.Ready)

        /* When */
        val action = issueActionOf(issue, wayfinder = false)

        /* Then */
        assertEquals(IssueAction.Start(stacked = false, ticket = false), action)
    }

    @Test
    fun `a locked issue offers a stacked start`() {
        /* Given */
        val issue = planIssue(542, NodeState.Locked)

        /* When */
        val action = issueActionOf(issue, wayfinder = false)

        /* Then */
        assertEquals(IssueAction.Start(stacked = true, ticket = false), action)
    }

    @Test
    fun `a ticket on a wayfinder map is worked on`() {
        /* Given */
        val issue = planIssue(421, NodeState.Ready)

        /* When */
        val action = issueActionOf(issue, wayfinder = true)

        /* Then */
        assertEquals(IssueAction.Start(stacked = false, ticket = true), action)
    }

    @Test
    fun `a merged issue offers nothing`() {
        /* Given */
        val issue = planIssue(541, NodeState.Merged)

        /* When */
        val action = issueActionOf(issue, wayfinder = false)

        /* Then */
        assertEquals(IssueAction.None, action)
    }

    @Test
    fun `an epic with ready issues offers to start its level`() {
        /* Given */
        val plan = phonePlan(current = 2, levelStart = listOf(PhoneIssueRef(REPO, 542)))

        /* When */
        val action = planActionOf(plan)

        /* Then */
        assertEquals(PlanAction.StartLevel(2, listOf(PhoneIssueRef(REPO, 542))), action)
    }

    @Test
    fun `an epic with nothing ready offers nothing`() {
        /* Given */
        val plan = phonePlan(levelStart = emptyList())

        /* When */
        val action = planActionOf(plan)

        /* Then */
        assertEquals(PlanAction.None, action)
    }

    @Test
    fun `a wayfinder map offers its launchers`() {
        /* Given */
        val plan = phonePlan(wayfinder = true, levelStart = emptyList())

        /* When */
        val action = planActionOf(plan)

        /* Then */
        assertEquals(PlanAction.MapLaunchers, action)
    }

    @Test
    fun `levels before the current one are cleared and after it ahead`() {
        /* Given */
        val current = 2

        /* When */
        val statuses = (1..3).map { levelStatusOf(it, current) }

        /* Then */
        assertEquals(listOf(LevelStatus.Cleared, LevelStatus.Current, LevelStatus.Ahead), statuses)
    }

    @Test
    fun `every level of a cleared plan is cleared`() {
        /* Given */
        val current: Int? = null

        /* When */
        val statuses = (1..2).map { levelStatusOf(it, current) }

        /* Then */
        assertEquals(listOf(LevelStatus.Cleared, LevelStatus.Cleared), statuses)
    }

    @Test
    fun `an epic on a level counts its closed issues`() {
        /* Given */
        val plan = planSummary(current = 2, done = 3, total = 7)

        /* When */
        val progress = progressOf(plan)

        /* Then */
        assertEquals(PlanProgress.OnLevel(level = 2, levels = 3, done = 3, total = 7), progress)
    }

    @Test
    fun `a wayfinder map counts its open tickets`() {
        /* Given */
        val plan = planSummary(wayfinder = true, current = null, done = 8, total = 10)

        /* When */
        val progress = progressOf(plan)

        /* Then */
        assertEquals(PlanProgress.Tickets(open = 2), progress)
    }

    @Test
    fun `a problem with a branch choice belongs by the issue's button`() {
        /* Given */
        val problem = StartProblem(PhonePlanStart.Issue(REPO, 542, ExistingBranchChoice.Reuse), StartFailure.Mac("dirty"))

        /* When */
        val belongs = problem.isFor(PhonePlanStart.Issue(REPO, 542))

        /* Then */
        assertTrue(belongs)
    }
}
