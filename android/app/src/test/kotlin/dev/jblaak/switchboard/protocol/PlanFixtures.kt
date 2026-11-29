package dev.jblaak.switchboard.protocol

private const val SWITCHBOARD = "/Users/joris/Development/switchboard"
private const val REPO = "jblaak/switchboard"
private val epic = PhoneIssueRef(REPO, 540)
private val map = PhoneIssueRef(REPO, 420)

internal val planClientFixtures: List<Pair<String, ClientMessage>> = listOf(
    "plans-list" to ClientMessage.PlansList,
    "plan-get" to ClientMessage.PlanGet(repository = REPO, number = 540, projectPath = SWITCHBOARD),
    "plan-start-issue" to ClientMessage.PlanStart(
        requestId = "r-1",
        projectPath = SWITCHBOARD,
        plan = epic,
        start = PhonePlanStart.Issue(REPO, 542),
        cols = 48,
        rows = 30,
    ),
    "plan-start-issue-reuse" to ClientMessage.PlanStart(
        requestId = "r-2",
        projectPath = SWITCHBOARD,
        plan = epic,
        start = PhonePlanStart.Issue(REPO, 542, existing = ExistingBranchChoice.Reuse),
        cols = null,
        rows = null,
    ),
    "plan-start-level" to ClientMessage.PlanStart(
        requestId = "r-1",
        projectPath = SWITCHBOARD,
        plan = epic,
        start = PhonePlanStart.Level,
        cols = 48,
        rows = 30,
    ),
    "plan-start-launcher" to ClientMessage.PlanStart(
        requestId = "r-1",
        projectPath = SWITCHBOARD,
        plan = map,
        start = PhonePlanStart.Launcher(MapLauncher.Reconcile),
        cols = null,
        rows = null,
    ),
)

internal val planServerFixtures: List<Pair<String, ServerMessage>> = listOf(
    "plans" to ServerMessage.Plans(
        sections = listOf(
            PhonePlanSection(
                kind = PlanSectionKind.Pinned,
                title = "Pinned",
                projectPath = null,
                plans = listOf(
                    PhonePlanSummary(REPO, 540, "Plans on the Android app", wayfinder = false, SWITCHBOARD, current = 2, levels = 3, done = 3, total = 7),
                ),
            ),
            PhonePlanSection(
                kind = PlanSectionKind.Project,
                title = "switchboard",
                projectPath = SWITCHBOARD,
                plans = listOf(
                    PhonePlanSummary(REPO, 420, "Merge manager", wayfinder = true, SWITCHBOARD, current = null, levels = 0, done = 8, total = 10),
                ),
            ),
            PhonePlanSection(
                kind = PlanSectionKind.Project,
                title = "james",
                projectPath = "/Users/joris/Development/james",
                plans = emptyList(),
                error = "GitHub's rate limit is spent until 14:05",
            ),
        ),
    ),
    "plans-error" to ServerMessage.Plans(sections = emptyList(), error = "gh is not signed in"),
    "plan" to ServerMessage.Plan(
        PhonePlan(
            repository = REPO,
            number = 540,
            title = "Plans on the Android app",
            wayfinder = false,
            projectPath = SWITCHBOARD,
            parent = PhonePlanParent(REPO, 500, "Phone parity"),
            current = 2,
            levels = listOf(
                PhonePlanLevel(1, listOf(PhoneIssueRef(REPO, 541))),
                PhonePlanLevel(2, listOf(PhoneIssueRef(REPO, 542), PhoneIssueRef(REPO, 543))),
            ),
            issues = listOf(
                PhonePlanIssue(
                    repository = REPO,
                    number = 541,
                    title = "Protocol messages",
                    state = NodeState.Merged,
                    summary = "Add the **plans** messages.",
                    acceptance = listOf(PhonePlanAcceptance("Codec round-trips", done = true)),
                    pullRequests = listOf(PhonePlanPullRequest(600, PullRequestState.Merged, draft = false, additions = 159, deletions = 1)),
                    blockedBy = emptyList(),
                    unlocks = listOf(PhoneIssueRef(REPO, 542), PhoneIssueRef(REPO, 543)),
                    sessionId = null,
                ),
                PhonePlanIssue(
                    repository = REPO,
                    number = 542,
                    title = "Plans tab",
                    state = NodeState.Ready,
                    summary = "",
                    acceptance = listOf(PhonePlanAcceptance("Lists pinned plans first", done = false)),
                    pullRequests = emptyList(),
                    blockedBy = listOf(
                        PhonePlanBlocker(REPO, 541, "Protocol messages", IssueState.Closed, outside = false),
                        PhonePlanBlocker("jblaak/patch", 12, "Plan glyphs", IssueState.Open, outside = true),
                    ),
                    unlocks = emptyList(),
                    sessionId = null,
                ),
                PhonePlanIssue(
                    repository = REPO,
                    number = 543,
                    title = "Plan screen",
                    state = NodeState.Draft,
                    summary = "",
                    acceptance = emptyList(),
                    pullRequests = listOf(PhonePlanPullRequest(601, PullRequestState.Open, draft = true, additions = 20, deletions = 4)),
                    blockedBy = emptyList(),
                    unlocks = emptyList(),
                    sessionId = "s-4",
                ),
            ),
            warnings = listOf("#539 was closed without a PR"),
            levelStart = listOf(PhoneIssueRef(REPO, 542)),
        ),
    ),
    "plan-wayfinder" to ServerMessage.Plan(
        PhonePlan(
            repository = REPO,
            number = 420,
            title = "Merge manager",
            wayfinder = true,
            projectPath = SWITCHBOARD,
            parent = null,
            current = null,
            levels = listOf(PhonePlanLevel(1, listOf(PhoneIssueRef(REPO, 421)))),
            issues = listOf(
                PhonePlanIssue(
                    repository = REPO,
                    number = 421,
                    title = "Two lanes or one?",
                    state = NodeState.Closed,
                    summary = "Decide the lanes.",
                    acceptance = emptyList(),
                    pullRequests = emptyList(),
                    blockedBy = emptyList(),
                    unlocks = emptyList(),
                    ticketType = WayfinderTicketType.Grilling,
                    sessionId = null,
                ),
            ),
            warnings = emptyList(),
            levelStart = emptyList(),
        ),
    ),
    "plan-error" to ServerMessage.PlanError(REPO, 540, "Could not read #540: not found"),
    "plan-started" to ServerMessage.PlanStarted(requestId = "r-1", sessionId = "s-9"),
    "plan-started-warning" to ServerMessage.PlanStarted(
        requestId = "r-1",
        sessionId = "s-9",
        warning = "#541 has no PR to stack on; started from main",
    ),
    "plan-start-failed" to ServerMessage.PlanStartFailed(requestId = "r-1", reason = "No Ready issues on level 2"),
    "plan-start-failed-existing" to ServerMessage.PlanStartFailed(
        requestId = "r-1",
        reason = "Branch 542-plans-tab exists",
        existing = PhoneExistingBranch("542-plans-tab", changedFiles = 3, ahead = 2, main = false, sessionId = "s-3"),
    ),
)
