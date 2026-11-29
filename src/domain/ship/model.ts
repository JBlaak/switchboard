/**
 * Ship status: every piece of a project's work on one ladder, from an idea to
 * running in production.
 *
 * The ladder's rungs before Merged come from GitHub issues, plans, sessions
 * and pull requests (CI and review included). The rungs after it come from
 * the repository: one per deployment environment (GitHub Deployments), else
 * one "Released" rung for a project that tags its releases, else none, and
 * Merged is then the top.
 *
 * A feature is a plan, a wayfinder map, a loose issue or a pull request that
 * closes no issue. Its pieces are its issues (or, for a loose PR, the PR).
 * A feature stands on the rung of its slowest unfinished piece.
 *
 * This file is the contract between the domain rules (`ladder`, `pieces`,
 * `features`, `environments`, `rows`), the service in main that gathers the
 * reads, and the page in the renderer.
 */
import type {IssueKey, Plan} from '../plan/model';
import type {RepositoryIssue, RepositoryPullRequest} from '../project/overview';

// ── The ladder ──

export type RungKind = 'idea' | 'planned' | 'building' | 'pr' | 'checks' | 'approved' | 'merged' | 'environment';

/** One rung. The first seven are fixed; environment rungs follow Merged. */
export interface Rung {
    readonly kind: RungKind;
    /** What the column heading says: "Idea", "Checks", "Staging", "Released". */
    readonly label: string;
    /** On an environment rung: the environment's name on GitHub, or `release` for the tag rung. */
    readonly environment?: string;
}

/** Where the rungs after Merged come from. */
export type LadderSource = 'deployments' | 'tags' | 'none';

// ── What the service hands the rules ──

/** A pull request merged lately, with what deploy matching needs. */
export interface MergedPullRequest {
    readonly repository: string;
    readonly number: number;
    readonly title: string;
    readonly mergedAt: string;
    /** The commit it merged as; null when GitHub did not say. */
    readonly mergeCommit: string | null;
    /** The issues it closes, by GitHub's closing references. */
    readonly closes: readonly IssueKey[];
}

/**
 * One rung after Merged, with which merged PRs it already holds. For a
 * deployments ladder, one per environment shown, in ladder order; for a tags
 * ladder, one named `release`.
 */
export interface EnvironmentReach {
    /** The environment's name on GitHub, or `release`. */
    readonly name: string;
    /** Its rung's label. */
    readonly label: string;
    /** When its newest successful deployment (or newest tag) was made; null when it has none. */
    readonly latestSuccessAt: string | null;
    /** Its newest deployment failed (or errored) after the last good one: when. Null otherwise. */
    readonly failedAt: string | null;
    /** The numbers of the merged PRs its newest successful deployment (or newest tag) contains. */
    readonly reached: readonly number[];
    /**
     * When each reached PR got there, by number, where that is known: for a
     * tags ladder, the first tag made after it merged. A PR left out is dated
     * by `latestSuccessAt`.
     */
    readonly reachedAt?: Readonly<Record<number, string>>;
}

/** Everything the rules need about one repository, read by the service. */
export interface ShipInput {
    readonly repository: string;
    /** Epoch ms. */
    readonly now: number;
    readonly source: LadderSource;
    /** Open plans and maps, read whole (their issues, closed ones included, and their PRs). */
    readonly plans: readonly Plan[];
    /** Open issues in no plan, plan issues themselves left out. */
    readonly looseIssues: readonly RepositoryIssue[];
    /** Open pull requests, drafts included. */
    readonly openPullRequests: readonly RepositoryPullRequest[];
    /** Pull requests merged in the last `SHIPPED_WINDOW_DAYS` days. */
    readonly mergedPullRequests: readonly MergedPullRequest[];
    /** Issues a session is running on or owns (Building). */
    readonly building: readonly IssueKey[];
    /** The rungs after Merged, in ladder order. Empty for a `none` source. */
    readonly environments: readonly EnvironmentReach[];
}

/** How far back merged work is read and shown. */
export const SHIPPED_WINDOW_DAYS = 30;

// ── What the rules answer ──

/** One rung's mark on a piece's track. */
export type MarkState = 'done' | 'now' | 'stopped' | 'todo';

/** Why a piece cannot go on by itself. */
export type StopReason = 'blocked' | 'conflict' | 'checks-failed' | 'changes-requested' | 'deploy-failed';

/** One issue, or one PR that closes no issue, on the ladder. */
export interface ShipPiece {
    /** `owner/repo#n`. */
    readonly key: string;
    readonly kind: 'issue' | 'pull-request';
    readonly repository: string;
    readonly number: number;
    readonly title: string;
    /** The PR whose state an issue carries (its newest open or merged one); the PR's own number for a PR. */
    readonly pullRequest: number | null;
    /** One mark per rung of the ladder, in ladder order. */
    readonly marks: readonly MarkState[];
    /** The rung its dot sits on: its `now` or `stopped` mark, or the top rung when done. */
    readonly at: number;
    readonly state: 'moving' | 'stopped' | 'done';
    readonly stop: StopReason | null;
    /** The Now column: "Checks running · 4 of 11", "On staging, not production", "Live since 25 Nov". */
    readonly now: string;
    /** When it reached the top rung, when it has and that is known. */
    readonly shippedAt: string | null;
}

/** A plan, a map, a loose issue or a loose PR, with its pieces. */
export interface ShipFeature {
    /** `owner/repo#n`. */
    readonly key: string;
    readonly kind: 'plan' | 'map' | 'issue' | 'pull-request';
    readonly repository: string;
    readonly number: number;
    readonly title: string;
    readonly pieces: readonly ShipPiece[];
    /** Its slowest unfinished piece's `at`; the top rung when every piece is done. */
    readonly at: number;
    readonly state: 'moving' | 'stopped' | 'done';
    /** The Now column for the feature: what holds it back, or when it shipped. */
    readonly now: string;
    /** When its last piece reached the top rung, when all have. */
    readonly shippedAt: string | null;
}

/** A project's ship status, as the page draws it. */
export interface ShipStatus {
    readonly repository: string;
    readonly source: LadderSource;
    readonly ladder: readonly Rung[];
    /** Slowest first: stopped features, then by `at` ascending, then newest number first. */
    readonly features: readonly ShipFeature[];
}

/** The page's answer over IPC. */
export type ShipStatusAnswer =
    | {
          readonly ok: true;
          readonly status: ShipStatus;
          /** Epoch ms of the reads this answer is made of. */
          readonly fetchedAt: number;
          /** The last refresh failed: this is the answer before it. */
          readonly stale: boolean;
      }
    | {readonly ok: false; readonly reason: 'no-repository' | 'remote' | 'no-gh' | 'signed-out' | 'unreachable'};

/** The page's switch: what its rows are. */
export type ShipMode = 'features' | 'issues' | 'pull-requests';
