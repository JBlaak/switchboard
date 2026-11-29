/**
 * The phone's Plans tab, as the Mac lays it out: GitHub plans turned into the
 * protocol's shapes (`PhonePlanSection`, `PhonePlan`). The phone only draws
 * what it is sent, so every rule the Mac's Plan tab applies — levels, row
 * order, each issue's state, the current level, the warnings, which issues
 * Start level takes — is applied here, by the same domain functions.
 *
 * Pure: the plans service in main reads GitHub and the running sessions, and
 * hands the answers in.
 */
import {folderName} from '../ask/route';
import {layOutPlan, readyOnLevel} from '../plan/layout';
import {sameIssue, type IssueKey, type Plan, type PlanIssue, type PlanSummary} from '../plan/model';
import {warningText} from '../plan/warning-text';
import type {ExistingBranch} from '../project/branch-worktree';
import type {IssuePlanPin} from '../project/project-list';
import type {
    PhoneExistingBranch,
    PhoneIssueRef,
    PhonePlan,
    PhonePlanBlocker,
    PhonePlanIssue,
    PhonePlanSection,
    PhonePlanSummary,
} from './protocol';

/** What a project section says when its plans could not be read. */
export const PLANS_UNREADABLE = 'Couldn’t read the plans from GitHub.';

/** A project with a running session, and its open plans as GitHub answered; null when the read failed. */
export interface ProjectPlans {
    projectPath: string;
    plans: readonly PlanSummary[] | null;
}

/**
 * The Plans tab's sections: Pinned first (when anything is pinned), then one
 * per project in the order given, without the plans already in Pinned. A
 * pinned plan GitHub did not list (closed, or its read failed) keeps the title
 * it was pinned with and shows no progress.
 */
export function phonePlanSections(
    pins: readonly IssuePlanPin[],
    /** Each pinned plan's summary, when its repository's open plans were read and list it. */
    pinnedSummary: (pin: IssuePlanPin) => PlanSummary | undefined,
    projects: readonly ProjectPlans[],
): PhonePlanSection[] {
    const sections: PhonePlanSection[] = [];
    if (pins.length > 0) {
        sections.push({
            kind: 'pinned',
            title: 'Pinned',
            projectPath: null,
            plans: pins.map((pin) => pinnedPlan(pin, pinnedSummary(pin))),
        });
    }
    for (const {projectPath, plans} of projects) {
        const section = {kind: 'project' as const, title: folderName(projectPath), projectPath};
        if (plans === null) {
            sections.push({...section, plans: [], error: PLANS_UNREADABLE});
            continue;
        }
        sections.push({
            ...section,
            plans: plans
                .filter((plan) => !pins.some((pin) => sameIssue(pin, plan)))
                .map((plan) => phonePlanSummary(plan, projectPath)),
        });
    }
    return sections;
}

/** A plan as the list shows it, read and started in `projectPath`. */
export function phonePlanSummary(summary: PlanSummary, projectPath: string): PhonePlanSummary {
    return {
        repository: summary.repository,
        number: summary.number,
        title: summary.title,
        wayfinder: summary.wayfinder === true,
        projectPath,
        current: summary.current,
        levels: summary.levels,
        done: summary.total - summary.open,
        total: summary.total,
    };
}

/** A pinned plan, from its summary when there is one, else from what was kept when it was pinned. */
function pinnedPlan(pin: IssuePlanPin, summary: PlanSummary | undefined): PhonePlanSummary {
    if (summary) return phonePlanSummary(summary, pin.projectPath);
    return {
        repository: pin.repository,
        number: pin.number,
        title: pin.title,
        wayfinder: false,
        projectPath: pin.projectPath,
        current: null,
        levels: 0,
        done: 0,
        total: 0,
    };
}

/**
 * A plan laid out for the phone: the levels in the Mac's drawing order, each
 * issue's state, blockers (ghosts outside the plan included) and what it
 * unblocks, the warnings in the Mac's words, and what Start level would take.
 * `sessionOf` answers the running session that owns an issue, or null.
 */
export function phonePlan(plan: Plan, projectPath: string, sessionOf: (issue: IssueKey) => string | null): PhonePlan {
    const layout = layOutPlan(plan);
    const wayfinder = plan.wayfinder === true;
    const ordered = layout.levels.flat();
    const issues = ordered
        .map((key) => plan.issues.find((issue) => sameIssue(issue, key)))
        .filter((issue): issue is PlanIssue => issue !== undefined);

    const issue = (subject: PlanIssue): PhonePlanIssue => ({
        repository: subject.repository,
        number: subject.number,
        title: subject.title,
        state: layout.stateOf(subject),
        summary: subject.summary,
        acceptance: subject.acceptance.map(({text, done}) => ({text, done})),
        pullRequests: subject.pullRequests.map(({number, state, draft, additions, deletions}) => ({
            number,
            state,
            draft,
            additions,
            deletions,
        })),
        blockedBy: blockersOf(plan, subject),
        unlocks: layout.unlocks(subject).map(ref),
        ...(wayfinder ? {ticketType: subject.ticketType ?? null} : {}),
        sessionId: sessionOf(subject),
    });

    return {
        repository: plan.repository,
        number: plan.number,
        title: plan.title,
        wayfinder,
        projectPath,
        parent: plan.parent
            ? {repository: plan.parent.repository, number: plan.parent.number, title: plan.parent.title}
            : null,
        current: layout.current,
        levels: layout.levels.map((row, i) => ({level: i + 1, issues: row.map(ref)})),
        issues: issues.map(issue),
        warnings: layout.warnings.map((warning) => {
            const {title, text} = warningText(plan, warning);
            return `${title} ${text}`;
        }),
        // A wayfinder map's tickets are worked with you, not by agents: it has launchers instead.
        levelStart: wayfinder || layout.current === null ? [] : readyOnLevel(layout, layout.current).map(ref),
    };
}

/**
 * The issues `subject` is blocked by, in its "Blocked by" order, once each:
 * plan issues, and issues outside the plan (the Mac's ghosts). A link to
 * anything else, or to itself, is ignored, as the layout ignores it.
 */
function blockersOf(plan: Plan, subject: PlanIssue): PhonePlanBlocker[] {
    const blockers: PhonePlanBlocker[] = [];
    for (const key of subject.blockedBy) {
        if (sameIssue(key, subject) || blockers.some((known) => sameIssue(known, key))) continue;
        const inside = plan.issues.find((candidate) => sameIssue(candidate, key));
        const found = inside ?? plan.outside.find((candidate) => sameIssue(candidate, key));
        if (!found) continue;
        blockers.push({
            repository: found.repository,
            number: found.number,
            title: found.title,
            state: found.state,
            outside: !inside,
        });
    }
    return blockers;
}

/** The branch an issue's session would start on, as the phone asks about it; `sessionId` only when it runs. */
export function phoneExistingBranch(existing: ExistingBranch, sessionId: string | null): PhoneExistingBranch {
    return {
        branch: existing.branch,
        changedFiles: existing.changedFiles,
        ahead: existing.ahead,
        main: existing.main,
        sessionId,
    };
}

function ref(issue: IssueKey): PhoneIssueRef {
    return {repository: issue.repository, number: issue.number};
}
