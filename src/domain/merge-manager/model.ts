/**
 * The Merge manager (#434, for #432): what a landed pull request is, the lane
 * it waits in and the stage it is at, and what a poll reads of it.
 *
 * Open, non-draft PRs are landed: the user's own, and those of others
 * (`Contributor`) in a repository they can merge in. A repository has one
 * lane, of one of two kinds (`GLOSSARY.md`):
 *
 * - a **queue lane**, run by the merge-queue Action, which Switchboard reads
 *   and steers through the queue's labels only;
 * - a **Switchboard lane**, which Switchboard runs itself by the same rule:
 *   only the head is brought up to date, tested and merged.
 *
 * Both lanes map onto one stage model (#423): Waiting · Held · Head (updating,
 * checks, merging) · Fixing · Needs you · Merged. Land order is the time a PR
 * was landed; Fixing and Needs you keep it, so a PR goes back to its old place.
 *
 * Times are epoch ms.
 */
import type {AutomergeStatus, QueueCheckRun} from '../project/merge-queue';
import type {ReviewDecision} from '../project/overview';
import type {MergingHostView} from './merging-host';

export type LaneKind = 'queue' | 'switchboard';

/** Why a landed PR is passed over while it keeps its place. */
export type HeldReason =
    | {readonly kind: 'approval'}
    /** A requested review is outstanding; `team` when it is asked of a team (`org/slug`). */
    | {readonly kind: 'review'; readonly reviewer: string; readonly team: boolean}
    /** Stacked on a branch that has not merged yet. */
    | {readonly kind: 'base'; readonly base: string}
    /** Turned back into a draft after it was landed. */
    | {readonly kind: 'draft'}
    /** Someone else's PR got commits after it was landed, which nobody who can merge approved yet. */
    | {readonly kind: 'new-commits'; readonly author: string};

/** What only the PR's author can settle. */
export type NeedsYouReason =
    | {readonly kind: 'changes-requested'}
    | {readonly kind: 'unresolved-thread'}
    /**
     * A fix errand stopped without pushing a fix or judging the failure flaky;
     * `question` is what it asked when it stopped on a question (an errand on
     * a VM decides for itself, and one that still asks stops, #442).
     */
    | {readonly kind: 'errand-stopped'; readonly question?: string}
    /** GitHub refused the merge, or the queue failed it, for a reason nothing here can fix. */
    | {readonly kind: 'merge-refused'; readonly reason: string}
    /** Someone else's PR conflicts or fails its checks: no errand touches their branch, so they fix it. */
    | {readonly kind: 'author-fix'; readonly author: string; readonly cause: FixingCause}
    /** GitHub holds an outside contributor's workflow runs until someone with write access approves them. */
    | {readonly kind: 'workflow-approval'};

/** What a fix errand works on. */
export type FixingCause = 'conflict' | 'checks';

/** The head's way through: brought up to date, its checks, its merge. */
export type HeadStep = 'updating' | 'checks' | 'merging';

export type LaneStage =
    /** `position` is the queue's own number in a queue lane; null in a Switchboard lane, whose place is its land order. */
    | {readonly kind: 'waiting'; readonly willConflict: boolean; readonly position: number | null}
    | {readonly kind: 'held'; readonly reason: HeldReason}
    | {readonly kind: 'head'; readonly step: HeadStep}
    | {readonly kind: 'fixing'; readonly cause: FixingCause}
    | {readonly kind: 'needsYou'; readonly reason: NeedsYouReason}
    | {readonly kind: 'merged'; readonly at: number};

export type LaneStageKind = LaneStage['kind'];

/**
 * A PR set aside by the lane runner or a fix errand (#435, #437): Fixing
 * while an errand works on a head that failed out, Needs you once one gave
 * up. It holds for the commit it was set on: a new head commit (the errand's
 * push, the author's) clears it, and the PR goes back to its place.
 */
export interface SetAside {
    readonly kind: 'fixing' | 'needsYou';
    readonly cause: FixingCause | null;
    readonly reason: NeedsYouReason | null;
    /** The head commit it was set on. */
    readonly headOid: string;
}

/**
 * Who opened a landed PR that is not the user's own, and what was landed of
 * it. Landing someone's PR vouches for the commit it was at, not for what
 * they push next: only `acceptedOid` merges. It moves on when the lane itself
 * updates the branch, or when someone who can push approves the new head.
 */
export interface Contributor {
    /** Their login; `ghost` for a deleted account. */
    readonly login: string;
    /** Its branch is in another repository (a fork), so its name means nothing in this one. */
    readonly fork: boolean;
    /** The head commit that may merge. */
    readonly acceptedOid: string;
}

/** A landed PR, as the Merge manager keeps it. */
export interface LandedPullRequest {
    /** `owner/repo#n` (`landedKey`). */
    readonly key: string;
    /** `owner/repo`. */
    readonly repository: string;
    readonly number: number;
    readonly title: string;
    readonly url: string;
    readonly headRef: string;
    readonly lane: LaneKind;
    readonly landedAt: number;
    readonly stage: LaneStage;
    readonly setAside: SetAside | null;
    /** The session of the fix errand working on it, or that last did; null without one. */
    readonly errand: string | null;
    /**
     * The last tip seen of the branch it is stacked on, while it was: once that
     * merged, a fix errand rebases with `--onto` past its commits (#437).
     */
    readonly stackBaseTip?: string;
    /** Set on a PR someone else opened; absent on the user's own. */
    readonly contributor?: Contributor;
}

export function landedKey(repository: string, number: number): string {
    return `${repository.toLowerCase()}#${number}`;
}

// ── What a poll reads ──

/** A check on the PR's head commit: a check run, or a commit status other than the queue's own. */
export type LaneCheck = QueueCheckRun;

/** A merge method, as GitHub's REST merge endpoint names it. */
export type MergeMethod = 'squash' | 'merge' | 'rebase';

/**
 * A workflow run on the PR's head commit (`checkSuites.workflowRun`), which
 * the lane runner cancels behind the head and runs again on the head (#435).
 */
export interface LaneRun {
    /** The run's `databaseId`, as the REST Actions endpoints take it. */
    readonly id: number;
    /** `awaiting-approval`: an outside contributor's run GitHub holds until someone with write access approves it. */
    readonly state: 'unfinished' | 'cancelled' | 'finished' | 'awaiting-approval';
}

/** The head commit as an update GitHub made itself (Update branch, as a merge commit), which its signature proves. */
export interface HeadUpdate {
    /** The head commit it updated. */
    readonly from: string;
    /** Who asked for it. */
    readonly by: string;
}

/** One PR as the lane read sees it. */
export interface LanePullRequestRead {
    /** GitHub's node id, which the update mutation takes; empty when the read did not say. */
    readonly id: string;
    readonly repository: string;
    readonly number: number;
    readonly title: string;
    readonly url: string;
    /** The author's login; null for a deleted account. */
    readonly author: string | null;
    readonly state: 'open' | 'closed' | 'merged';
    /** ISO; null while it has not merged. */
    readonly mergedAt: string | null;
    readonly draft: boolean;
    readonly headRef: string;
    readonly headOid: string;
    /** Its branch is in another repository. */
    readonly fork: boolean;
    /** On a fork: its author lets maintainers push to the branch, which updating it needs. */
    readonly maintainerCanModify: boolean;
    /** Set when the head commit is an update GitHub made. */
    readonly headUpdate: HeadUpdate | null;
    readonly baseRef: string;
    /** The base branch's tip; absent when GitHub did not say. */
    readonly baseOid?: string;
    readonly labels: readonly string[];
    /** The queue's `automerge` status on the head commit; null without one. */
    readonly automerge: AutomergeStatus | null;
    readonly review: ReviewDecision;
    /** Logins that approved it. */
    readonly approvedBy: readonly string[];
    /** Those of them who can push to the repository and approved the head commit itself. */
    readonly headApprovedBy: readonly string[];
    /** Users (`login`) and teams (`org/slug`) a review is still requested from. */
    readonly requestedReviewers: readonly string[];
    readonly unresolvedThreads: number;
    /** GitHub's `mergeStateStatus`, lower case: `clean`, `behind`, `dirty`, `blocked`, `unstable`, `unknown`, … */
    readonly mergeState: string;
    readonly checks: readonly LaneCheck[];
    /** The workflow runs on the head commit. */
    readonly runs: readonly LaneRun[];
}

/** What a repository's trunk rules say, as far as the lane needs them. */
export interface TrunkRules {
    /** The contexts every PR needs green to merge, from every active ruleset. */
    readonly requiredChecks: readonly string[];
    /**
     * A push to a PR dismisses its approval, or needs a new one by someone
     * else (`dismissStaleReviewsOnPush`, `requireLastPushApproval`): updating
     * the head loses its approval, so the lane would keep holding it.
     */
    readonly approvalLostOnPush: boolean;
    /** The merge methods every active ruleset allows; null when none says. */
    readonly mergeMethods: readonly MergeMethod[] | null;
    /** A ruleset requires a linear history: no merge commits. */
    readonly linearHistory: boolean;
}

/** One repository's lane read: its trunk, its rules, and the PRs asked for. */
export interface LaneRead {
    readonly repository: string;
    /** The user `gh` signs in as. */
    readonly viewer: string;
    /** The user can push to the repository, so can merge in it and label its PRs. */
    readonly canPush: boolean;
    readonly trunk: string;
    readonly trunkOid: string;
    readonly rules: TrunkRules;
    /** The merge methods the repository's settings allow. */
    readonly mergeMethods: readonly MergeMethod[];
    /** The PRs asked for that GitHub knows. */
    readonly pullRequests: readonly LanePullRequestRead[];
}

/** A file in `.github/workflows` on the default branch. */
export interface WorkflowFile {
    readonly name: string;
    readonly text: string;
}

/**
 * What the Switchboard lane runner did not spend CI on (#435): an update not
 * pushed to a waiting PR when the trunk moved, a run cancelled behind the
 * head, a conflict found by a test rebase rather than a push.
 */
export type LaneSaving = 'update-not-pushed' | 'run-cancelled' | 'conflict-found';

export const LANE_SAVINGS: readonly LaneSaving[] = ['update-not-pushed', 'run-cancelled', 'conflict-found'];

// ── What the renderer is shown ──

/** A check that decides a PR's merge, as the Merge manager's page lists it (#439). */
export interface DecidingCheck {
    readonly name: string;
    /** `missing` for a required check that has not reported on the head commit yet. */
    readonly state: LaneCheck['state'] | 'missing';
    /** When it started, for the head's time left; null while queued or missing, absent from an older VM. */
    readonly startedAt?: number | null;
}

/** What the last read said of a landed PR beyond its stage, for the Merge manager's page (#439). */
export interface LandedFacts {
    /** Logins that approved it. */
    readonly approvedBy: readonly string[];
    /** The checks that decide its merge: the required ones, or every check when the rules name none. */
    readonly checks: readonly DecidingCheck[];
}

/** A landed PR with its place: 1 for the head, then the waiting ones; null for the rest. */
export interface LandedView extends LandedPullRequest {
    readonly place: number | null;
    /** What the last read said of it; absent until this run read it. */
    readonly facts?: LandedFacts;
}

export interface LaneView {
    readonly repository: string;
    readonly kind: LaneKind;
    /** Updating the head loses its approval in this repository (Switchboard lanes only). */
    readonly approvalLostOnPush: boolean;
    /** In land order, merged ones last. */
    readonly pullRequests: readonly LandedView[];
}

/** Every lane with a landed PR, and how many PRs need you. */
export interface MergeManagerState {
    readonly lanes: readonly LaneView[];
    readonly needsYou: number;
    /**
     * Where merging runs (#442): this Mac, or a VM it was handed off to, whose
     * lanes these are then. Absent means this Mac (main adds it as it pushes).
     */
    readonly merging?: MergingHostView;
    /** How fresh the lanes are, for the page's "Updated 3m ago" line; absent until main says. */
    readonly freshness?: LaneFreshness;
}

/**
 * When the lanes were last read from GitHub. The lanes are read per
 * repository, one after another, so `fetchedAt` is the oldest of their
 * latest good reads (and of the queued-PR search): every lane shown is at
 * least that fresh.
 */
export interface LaneFreshness {
    /** The oldest latest good read of a lane shown, or of the queued-PR search; null when none was read yet. */
    readonly fetchedAt: number | null;
    /** A poll is under way. */
    readonly refreshing: boolean;
    /** Something the last poll read could not be read (a lane, its kind, the queued PRs, or the VM that merges). */
    readonly failed: boolean;
}

export const EMPTY_MERGE_MANAGER_STATE: MergeManagerState = {lanes: [], needsYou: 0};
