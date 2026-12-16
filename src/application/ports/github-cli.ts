/**
 * What GitHub says about a session's PRs and issues, through the user's own `gh`.
 *
 * Reads, plus the kinds of GitHub write Switchboard makes: your own review
 * (C3), because those are your words, the merge queue's own labels on a PR
 * (#315), because you asked to queue or retry it, and cancelling and re-running
 * Actions runs, because you asked to bump a job ahead of them. Switchboard holds no token;
 * `gh` signs every request as the user.
 *
 * `gh` may be missing or signed out (D9), and the network may be down, so no
 * method throws. Each read answers null when it could not ask, and
 * `available()` says why; each write answers whether it went through.
 */
import type {GitHubAvailability, IssueStatus, PendingComment, PullRequestStatus} from '../../domain/session-work/model';
import type {ReviewEvent} from '../../domain/session-work/review';
import type {IssueKey, Plan, PlanSummary} from '../../domain/plan/model';
import type {RepositoryIssue, RepositoryPullRequest} from '../../domain/project/overview';
import type {CiJob, Runner, TimedRun} from '../../domain/project/ci-job-queue';
import type {InboxIssuesAnswer} from '../../domain/inbox/loose-issues';
import type {IssueThread} from '../../domain/inbox/issue-manager';
import type {LaneRead, MergeMethod, WorkflowFile} from '../../domain/merge-manager/model';
import type {OpenPullRequest} from '../../domain/merge-manager/not-landed';
import type {BranchPullRequest} from '../../domain/inbox/stage';
import type {MergedPullRequest} from '../../domain/ship/model';

/** Whether `gh` can be asked anything: installed, and signed in to github.com. */
export type {GitHubAvailability};

/**
 * Pull requests `pullRequestsIn` reads per repository: the 50 most recently
 * updated, unpaged. A repository that answers this many may have more.
 */
export const PULL_REQUESTS_PER_REPOSITORY = 50;

export interface GitHubCli {
    available(): Promise<GitHubAvailability>;

    /**
     * The status of each of these PRs in `repo` (`owner/repo`), in one request.
     *
     * A number GitHub does not know is left out. Null when `gh` could not be
     * asked or the request failed.
     */
    pullRequests(repo: string, numbers: readonly number[]): Promise<PullRequestStatus[] | null>;

    /** The PR's unified diff, for a branch that is not checked out locally (D8). Null when unavailable. */
    pullRequestDiff(repo: string, number: number): Promise<string | null>;

    /**
     * The last `lines` lines of a check run's log, for the Checks panel and the merge queue's fix prompt.
     *
     * Only GitHub Actions keeps logs `gh` can read; any other check answers null.
     */
    checkLogTail(repo: string, checkRunUrl: string, lines: number): Promise<string | null>;

    /**
     * Which of these numbers are issues in `repo`, with their title and state.
     *
     * A number that is a PR, or that does not exist, is left out, which is how a
     * mention of `#88` that meant a PR drops out of the Issues group (D10). Null
     * when unavailable.
     */
    issues(repo: string, numbers: readonly number[]): Promise<IssueStatus[] | null>;

    // ── Plans (the Plan tab, #121): one GraphQL request each ──

    /**
     * Issue `number` in `repo` as a plan: its parent and its direct sub-issues
     * (the first 100), with their "Blocked by" links and closing PRs (P1, P4).
     * Blockers that are not sub-issues are `outside` (P5). Null when `gh` could
     * not be asked or the issue does not exist.
     */
    plan(repo: string, number: number): Promise<Plan | null>;

    /**
     * The plans in `repo`: issues that have sub-issues, and standalone
     * `ready-for-agent` issues. Open ones only, and closed ones too when
     * `closed` is set (W3, F3). The 50 most recently updated, newest first. Null
     * when unavailable.
     */
    plansIn(repo: string, options: {closed: boolean}): Promise<PlanSummary[] | null>;

    /**
     * The plan each of these issues belongs to, once each: its parent, or the
     * issue itself when it is a standalone `ready-for-agent` issue. An issue in
     * neither is left out. Null when unavailable.
     */
    plansOf(issues: readonly IssueKey[]): Promise<IssueKey[] | null>;

    /**
     * The issues each of these PRs in `repo` closes, by GitHub's closing
     * references (S1). A number GitHub does not know is left out. Null when
     * unavailable.
     */
    closingIssues(repo: string, numbers: readonly number[]): Promise<PullRequestCloses[] | null>;

    // ── The project page (#167): one GraphQL request each ──

    /**
     * The issues in `repo`, each with its labels, its parent and how many
     * sub-issues it has. Open ones only, and closed ones too when `closed` is
     * set. The 100 most recently updated, newest first. Null when unavailable.
     */
    issuesIn(repo: string, options: {closed: boolean}): Promise<RepositoryIssue[] | null>;

    /**
     * When `repo`'s newest tag was made (#412), for whether it tags its
     * releases: `{at: null}` when it has no tags. Null when unavailable.
     */
    latestTag(repo: string): Promise<{at: string | null} | null>;

    /**
     * The newest PR opened from `branch` in `repo` (#414): `{pr: null}` when
     * it has none. Null when `gh` could not be asked.
     */
    pullRequestForBranch(repo: string, branch: string): Promise<{pr: BranchPullRequest | null} | null>;

    /** The repository's newest 30 tags with when each was made, newest first (#414). Null when unavailable. */
    recentTags(repo: string): Promise<{name: string; at: string}[] | null>;

    /** Whether `ref` (a tag) contains commit `sha`, by GitHub's compare (#414). Null when unavailable. */
    refContains(repo: string, ref: string, sha: string): Promise<boolean | null>;

    // ── Ship status: what merged lately, and where it is deployed ──

    /**
     * The PRs merged into `repo` since `sinceIso` (a date or a time), newest
     * merge first: at most 50, each with its merge commit and the issues it
     * closes. One GraphQL search. Null when unavailable.
     */
    mergedPullRequests(repo: string, sinceIso: string): Promise<MergedPullRequest[] | null>;

    /**
     * The deployment environments of `repo` (GitHub Deployments, REST), from
     * its newest 100 deployments: each with its newest deployment's state and
     * its newest successful one. An environment with no deployment in the
     * last 90 days is left out. Empty when it has none; null when unavailable.
     */
    deploymentEnvironments(repo: string): Promise<DeploymentEnvironment[] | null>;

    /**
     * The commits `head` has that `base` lacks, by GitHub's compare, as shas:
     * none when `head` is `base` or behind it. Read up to 300 commits;
     * `complete` when that was all of them. Null when unavailable.
     */
    commitsAhead(repo: string, base: string, head: string): Promise<CommitsAhead | null>;

    /**
     * The open issues in `repo` as the Issue manager reads them (#413): each
     * with its author, assignees, labels, parent, sub-issue count, comments
     * and referencing commits, and the user `gh` signs in as. The 100 most
     * recently updated; `complete` when that was all of them. Null when
     * unavailable.
     */
    inboxIssuesIn(repo: string): Promise<InboxIssuesAnswer | null>;

    /**
     * An issue's body and its newest comments (oldest first), with how many
     * it has in all and the user `gh` signs in as, for the Issue manager's
     * detail and a Start prompt (#415). Null when unavailable.
     */
    issueThread(repo: string, number: number): Promise<IssueThread | null>;

    // ── The Issue manager's writes (#415), each from you pressing something ──

    /** Start and claim: assign the issue to the user `gh` signs in as. */
    assignSelf(repo: string, number: number): Promise<GitHubWrite>;

    /** Stop working on it, when asked: take that user off the issue again. */
    unassignSelf(repo: string, number: number): Promise<GitHubWrite>;

    /** Post a comment on the issue, as it is. */
    commentOnIssue(repo: string, number: number, body: string): Promise<GitHubWrite>;

    /** Close on GitHub: close the issue, posting `comment` on it first when there is one. */
    closeIssue(repo: string, number: number, comment: string | null): Promise<GitHubWrite>;

    /**
     * The pull requests in `repo`, each with its checks taken together, its
     * review decision and the issues it closes, and what the merge queue reads
     * of it (#315: base, labels, `automerge` status, reviewers, check runs).
     * Open ones only, and merged ones too when `merged` is set. The 50 most
     * recently updated, newest first. Null when unavailable.
     */
    pullRequestsIn(repo: string, options: {merged: boolean}): Promise<RepositoryPullRequest[] | null>;

    /**
     * How long the last 20 green runs of `repo`'s CI workflow took, ms, newest
     * first: one CI run in the merge queue's estimates (#315). Empty when it
     * has none; null when unavailable.
     */
    ciRunDurations(repo: string): Promise<number[] | null>;

    // ── The Merge manager (#434): one GraphQL request each ──

    /**
     * Your open PRs, across GitHub, that carry a queue label
     * (`automerge:opt-in`, `automerge:next` or `automerge:failed`), by
     * repository and number. Null when unavailable.
     */
    queuedPullRequests(): Promise<{repository: string; number: number}[] | null>;

    /**
     * Your open PRs, across GitHub and newest first, with what Not landed
     * shows of each: its review, checks and whether it conflicts. Null when
     * unavailable.
     */
    openPullRequests(): Promise<OpenPullRequest[] | null>;

    /**
     * The lane read of these PRs in `repo`: the trunk, its oid and its rules,
     * and each PR with what decides its stage. A number GitHub does not know
     * is left out. Null when unavailable; rejects with `GitHubRateLimited`
     * when GitHub's rate limit refuses it.
     */
    laneRead(repo: string, numbers: readonly number[]): Promise<LaneRead | null>;

    /**
     * The files in `.github/workflows` on `repo`'s default branch, with their
     * text: empty when it has none. Null when unavailable.
     */
    workflowFiles(repo: string): Promise<WorkflowFile[] | null>;

    // ── The Switchboard lane runner's writes (#435), as the user, each pinned to a head SHA ──

    /**
     * Bring PR `pullRequestId` up to date with its base (GraphQL
     * `updatePullRequestBranch`), rebased unless `method` is `merge`, only
     * while its head is still `expectedHeadOid`.
     */
    updateBranch(pullRequestId: string, expectedHeadOid: string, method?: BranchUpdateMethod): Promise<BranchUpdate>;

    /**
     * Whether commit `headOid` is behind branch `base` in `repo` (`base` has
     * commits it does not), by GitHub's compare, asked fresh right before a
     * merge. Null when unavailable.
     */
    headBehind(repo: string, base: string, headOid: string): Promise<boolean | null>;

    /** Merge PR `number` in `repo` with `method`, only while its head is still `sha` (`PUT …/pulls/{n}/merge`). */
    mergePullRequest(repo: string, number: number, sha: string, method: MergeMethod): Promise<MergeAnswer>;

    /** Cancel a workflow run that `cancelRun` did not stop (`…/force-cancel`). */
    forceCancelRun(repo: string, runId: number): Promise<GitHubWrite>;

    // ── The merge queue's labels (#315, #434): `automerge:opt-in` added, the queue's labels and `autorebase:opt-in` removed ──

    /** Add `label` to PR (or issue) `number` in `repo`. */
    addLabel(repo: string, number: number, label: string): Promise<GitHubWrite>;

    /** Remove `label` from PR (or issue) `number` in `repo`. */
    removeLabel(repo: string, number: number, label: string): Promise<GitHubWrite>;

    // ── The CI job queue under the merge queue: its reads, and a Bump's two run writes ──

    /**
     * The self-hosted runners that serve `repo`: its own and its owner's
     * organisation's, each read when the token may (both need admin rights).
     * Null when neither could be read.
     */
    selfHostedRunners(repo: string): Promise<Runner[] | null>;

    /**
     * The running and queued jobs of `repo`'s unfinished Actions runs (among
     * its newest 50), each with the open PR whose branch it runs on. Null when
     * unavailable.
     */
    ciJobs(repo: string): Promise<CiJob[] | null>;

    /** The ids of the newest `count` successful runs of workflow `workflowId`, newest first. Null when unavailable. */
    successfulRuns(repo: string, workflowId: number, count: number): Promise<number[] | null>;

    /** How long each succeeded job of run `runId` ran; null when unavailable or none succeeded. */
    runJobTimes(repo: string, runId: number, workflowId: number): Promise<TimedRun | null>;

    /** Whether run `runId` has stopped (completed, whatever its conclusion); null when unavailable. */
    runCompleted(repo: string, runId: number): Promise<boolean | null>;

    /** Cancel run `runId`, every job in it. */
    cancelRun(repo: string, runId: number): Promise<GitHubWrite>;

    /** Re-run run `runId`'s failed and cancelled jobs. */
    rerunFailedJobs(repo: string, runId: number): Promise<GitHubWrite>;

    // ── Your review (C3): with the queue's labels, the only writes Switchboard makes to GitHub ──

    /** Start a pending review on a PR (by its GraphQL id), answering the review's id. */
    startPendingReview(pullRequestId: string): Promise<GitHubWrite<{reviewId: string}>>;

    /** Add a line comment to a pending review, answering the thread GitHub made for it. */
    addPendingComment(reviewId: string, comment: NewLineComment): Promise<GitHubWrite<{threadId: string}>>;

    /** Delete a pending review and every comment in it. */
    deletePendingReview(reviewId: string): Promise<GitHubWrite>;

    /** Submit a pending review as Request changes or as a comment. */
    submitPendingReview(reviewId: string, event: ReviewEvent): Promise<GitHubWrite>;
}

/** The reads the plan service makes. */
export type PlanReads = 'plan' | 'plansIn' | 'plansOf' | 'closingIssues';

/** The reads the project page makes. */
export type ProjectReads = 'issuesIn' | 'pullRequestsIn' | 'ciRunDurations';

/** What the Issue manager reads and writes (#415). */
export type IssueManagerCalls = 'issueThread' | 'assignSelf' | 'unassignSelf' | 'commentOnIssue' | 'closeIssue';

/** The merge queue's label writes (#315). */
export type QueueLabelWrites = 'addLabel' | 'removeLabel';

/** What the Merge manager reads (#434). */
export type LaneReads = 'queuedPullRequests' | 'laneRead' | 'workflowFiles';

/** What the Switchboard lane runner reads again right before a merge. */
export type LaneMergeChecks = 'headBehind';

/** What the Switchboard lane runner writes (#435). */
export type LaneWrites = 'updateBranch' | 'mergePullRequest' | 'cancelRun' | 'forceCancelRun' | 'rerunFailedJobs';

/** How a PR's branch is brought up to date: its commits replayed on the base, or the base merged into it. */
export type BranchUpdateMethod = 'rebase' | 'merge';

/**
 * An update of a PR's branch: done, or why not. `conflict` when it does not
 * rebase cleanly; `moved` when its head is no longer the expected one;
 * `unavailable` when GitHub could not be asked; `refused` for anything else.
 */
export type BranchUpdate =
    {ok: true} | {ok: false; why: 'conflict' | 'moved' | 'unavailable' | 'refused'; reason: string};

/** A merge: done, or GitHub's HTTP status (null when it gave none) and reason. */
export type MergeAnswer = {ok: true} | {ok: false; status: number | null; reason: string};

/** What the CI job queue reads and a Bump writes. */
export type CiJobQueueCalls =
    | 'selfHostedRunners'
    | 'ciJobs'
    | 'successfulRuns'
    | 'runJobTimes'
    | 'runCompleted'
    | 'cancelRun'
    | 'rerunFailedJobs';

/** What a ship status reads (Ship status page). */
export type ShipReads = 'mergedPullRequests' | 'deploymentEnvironments' | 'commitsAhead' | 'refContains' | 'recentTags';

/** What `commitsAhead` answers: the shas read, and whether they are all of them. */
export interface CommitsAhead {
    shas: string[];
    complete: boolean;
}

/**
 * One deployment environment as `deploymentEnvironments` reads it: its
 * newest deployment and that deployment's state, and its newest successful
 * deployment (which is the newest one when that succeeded).
 */
export interface DeploymentEnvironment {
    /** Its name on GitHub: `production`, `staging`, `github-pages`. */
    name: string;
    latest: {
        sha: string;
        /** The newest status's state: `success`, `failure`, `error`, `in_progress`, `queued`, `pending`, `inactive`; `pending` without one. */
        state: string;
        /** When that status was set; the deployment's creation without one. */
        at: string;
    };
    /** Null when none of the deployments looked at succeeded. */
    latestSuccess: {sha: string; at: string} | null;
}

/** A PR and the issues it closes. */
export interface PullRequestCloses {
    number: number;
    closes: IssueKey[];
}

/** A line comment to add: `line` on `side` of `path`, as GitHub anchors it. */
export type NewLineComment = Omit<PendingComment, 'threadId'>;

/** A write went through (with what GitHub answered), or did not, with GitHub's reason. */
export type GitHubWrite<T extends object = object> = ({ok: true} & T) | {ok: false; reason: string};

/**
 * GitHub refused a read because the user's API rate limit is used up. It is
 * shared by everything signed in as them, so it says nothing about the PR or
 * repository that was asked about.
 */
export class GitHubRateLimited extends Error {
    constructor() {
        super("GitHub's API rate limit is used up");
        this.name = 'GitHubRateLimited';
    }
}
