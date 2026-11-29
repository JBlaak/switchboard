/**
 * One piece of work on the ship ladder: an issue, or a pull request that
 * closes no issue. Its marks say, rung by rung, done, now, stopped or to do.
 *
 * Where an issue stands:
 * - Closed as not planned: it is not on the ladder at all.
 * - Closed with a merged PR (its newest one): Merged, then on up the rungs
 *   after Merged its deployments have reached. Closed without one: done at
 *   the top, as of when it closed.
 * - Open with an open, non-draft PR (its newest one): past PR. Checks and
 *   Approved are each marked from the PR, so both can be waiting or stopped
 *   at once; a PR that conflicts with its base is stopped at PR. When checks
 *   and review are both through, it waits at Merged.
 * - Open with a draft PR, a session on it, or (on a map) claimed: Building.
 * - Open in a plan or map, or labelled `ready-for-agent`: Planned, or stopped
 *   there when an unfinished issue blocks it.
 * - Any other open issue: Idea.
 *
 * After Merged, a rung is done once its newest deployment (or newest tag)
 * holds the PR; the rung above the highest one that does is where it is now,
 * or stopped when that environment's last deployment failed after the merge.
 * A PR merged before the window the service reads counts as all the way up.
 *
 * The Now sentence says the same in a few plain words, and a done piece says
 * when it got to the top: "Live since 25 Nov", "Released 25 Nov", "Merged 25
 * Nov".
 */
import type {RepositoryPullRequest} from '../project/overview';
import {isProduction} from './environments';
import {APPROVED, BUILDING, CHECKS, FIRST_ENVIRONMENT, MERGED, PLANNED, PR, RELEASE_ENVIRONMENT} from './ladder';
import type {EnvironmentReach, MarkState, ShipPiece, StopReason} from './model';

/** Where a piece stands before its marks are drawn. */
export type PieceStage =
    | {readonly kind: 'idea'}
    | {readonly kind: 'planned'; readonly blockedBy: number | null; readonly locked: boolean}
    | {
          readonly kind: 'building';
          /** Its draft PR, when it has one. */
          readonly draft: number | null;
          /** A session runs on it or owns it. */
          readonly session: boolean;
      }
    | {readonly kind: 'review'; readonly pullRequest: RepositoryPullRequest}
    | {
          readonly kind: 'merged';
          readonly pullRequest: number;
          /** Null when it merged before the window the service reads: it is taken as all the way up. */
          readonly mergedAt: string | null;
          /** When to date it by when `mergedAt` is unknown: the issue's last update. */
          readonly fallbackAt: string;
      }
    | {readonly kind: 'completed'; readonly at: string};

export interface PieceSubject {
    readonly kind: ShipPiece['kind'];
    readonly repository: string;
    readonly number: number;
    readonly title: string;
    readonly stage: PieceStage;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "25 Nov", as en-GB's "d MMM", in UTC so it reads the same everywhere. */
export function shortDate(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.getUTCDate() + ' ' + MONTHS[date.getUTCMonth()];
}

/** "lint, e2e", "lint, e2e +3": cancelled runs left out unless they are all there is. */
function failedNames(pullRequest: RepositoryPullRequest): string {
    const failed = pullRequest.wait.failedChecks;
    const real = failed.filter((name) => !pullRequest.wait.cancelledChecks.includes(name));
    const names = real.length > 0 ? real : failed;
    if (names.length === 0) return '';
    const shown = names.slice(0, 2).join(', ');
    return names.length > 2 ? shown + ' +' + (names.length - 2) : shown;
}

/** What a done piece says, by the top rung. */
function doneSentence(top: EnvironmentReach | null, date: string): string {
    const when = shortDate(date);
    const say = (words: string) => (when ? words + ' ' + when : words);
    if (top === null) return say('Merged');
    if (top.name === RELEASE_ENVIRONMENT) return say('Released');
    if (isProduction(top.name)) return say('Live since');
    return say('On ' + top.label + ' since');
}

function later(a: string, b: string): boolean {
    const x = Date.parse(a);
    const y = Date.parse(b);
    return !Number.isNaN(x) && !Number.isNaN(y) && x > y;
}

interface Track {
    marks: MarkState[];
    stop: StopReason | null;
    now: string;
    shippedAt: string | null;
}

function trackOf(stage: PieceStage, environments: readonly EnvironmentReach[]): Track {
    const marks: MarkState[] = Array.from({length: FIRST_ENVIRONMENT + environments.length}, () => 'todo');
    const doneThrough = (last: number) => {
        for (let i = 0; i <= last; i++) marks[i] = 'done';
    };
    const top = environments.length > 0 ? environments[environments.length - 1] : null;

    switch (stage.kind) {
        case 'idea':
            marks[0] = 'now';
            return {marks, stop: null, now: 'No plan yet', shippedAt: null};
        case 'planned':
            doneThrough(PLANNED - 1);
            if (stage.locked) {
                marks[PLANNED] = 'stopped';
                const now = stage.blockedBy === null ? 'Blocked' : 'Blocked by #' + stage.blockedBy;
                return {marks, stop: 'blocked', now, shippedAt: null};
            }
            marks[PLANNED] = 'now';
            return {marks, stop: null, now: 'Planned', shippedAt: null};
        case 'building': {
            doneThrough(BUILDING - 1);
            marks[BUILDING] = 'now';
            const now =
                stage.draft !== null ? 'Draft PR #' + stage.draft : stage.session ? 'Session running' : 'Claimed';
            return {marks, stop: null, now, shippedAt: null};
        }
        case 'review': {
            const pr = stage.pullRequest;
            doneThrough(BUILDING);
            const conflict = pr.wait.mergeable === 'conflicting';
            marks[PR] = conflict ? 'stopped' : 'done';
            const checks = pr.checks.state;
            marks[CHECKS] = checks === 'failing' ? 'stopped' : checks === 'running' ? 'now' : 'done';
            const review = pr.review;
            marks[APPROVED] =
                review === 'changes_requested' ? 'stopped' : review === 'review_required' ? 'now' : 'done';
            if (marks[PR] === 'done' && marks[CHECKS] === 'done' && marks[APPROVED] === 'done') {
                marks[MERGED] = 'now';
            }
            if (conflict) {
                return {
                    marks,
                    stop: 'conflict',
                    now: 'Conflicts with ' + (pr.queue?.baseRef || 'main'),
                    shippedAt: null,
                };
            }
            if (checks === 'failing') {
                const names = failedNames(pr);
                return {
                    marks,
                    stop: 'checks-failed',
                    now: names ? 'Checks failed: ' + names : 'Checks failed',
                    shippedAt: null,
                };
            }
            if (review === 'changes_requested') {
                return {marks, stop: 'changes-requested', now: 'Changes requested', shippedAt: null};
            }
            if (checks === 'running') return {marks, stop: null, now: 'Checks running', shippedAt: null};
            if (review === 'review_required') return {marks, stop: null, now: 'Waiting for review', shippedAt: null};
            return {marks, stop: null, now: 'Approved and green, ready to merge', shippedAt: null};
        }
        case 'completed':
            doneThrough(marks.length - 1);
            return {marks, stop: null, now: 'Done ' + shortDate(stage.at), shippedAt: stage.at};
        case 'merged': {
            doneThrough(MERGED);
            const mergedAt = stage.mergedAt;
            if (mergedAt === null) {
                doneThrough(marks.length - 1);
                const at = top?.latestSuccessAt ?? stage.fallbackAt;
                return {marks, stop: null, now: doneSentence(top, at), shippedAt: at};
            }
            let highest = -1;
            environments.forEach((environment, i) => {
                if (environment.reached.includes(stage.pullRequest)) highest = i;
            });
            for (let i = 0; i <= highest; i++) marks[FIRST_ENVIRONMENT + i] = 'done';
            const next = highest + 1;
            if (next >= environments.length) {
                const at = top?.reachedAt?.[stage.pullRequest] ?? top?.latestSuccessAt ?? mergedAt;
                return {marks, stop: null, now: doneSentence(top, at), shippedAt: at};
            }
            const environment = environments[next];
            const release = environment.name === RELEASE_ENVIRONMENT;
            if (environment.failedAt !== null && later(environment.failedAt, mergedAt)) {
                marks[FIRST_ENVIRONMENT + next] = 'stopped';
                const now = release ? 'Release failed' : environment.label + ' deploy failed';
                return {marks, stop: 'deploy-failed', now, shippedAt: null};
            }
            marks[FIRST_ENVIRONMENT + next] = 'now';
            const now =
                next > 0
                    ? 'On ' + environments[next - 1].label + ', not ' + environment.label
                    : release
                      ? 'Merged, not released yet'
                      : 'Merged, not on ' + environment.label + ' yet';
            return {marks, stop: null, now, shippedAt: null};
        }
    }
}

/** The piece's PR, by its stage. */
function pullRequestOf(stage: PieceStage): number | null {
    switch (stage.kind) {
        case 'building':
            return stage.draft;
        case 'review':
            return stage.pullRequest.number;
        case 'merged':
            return stage.pullRequest;
        default:
            return null;
    }
}

/**
 * The piece, marked rung by rung. `environments` are the rungs after Merged,
 * in ladder order: empty for a ladder that stops at Merged.
 */
export function pieceOf(subject: PieceSubject, environments: readonly EnvironmentReach[]): ShipPiece {
    const track = trackOf(subject.stage, environments);
    const firstOpen = track.marks.findIndex((mark) => mark === 'now' || mark === 'stopped');
    const state = track.marks.includes('stopped')
        ? 'stopped'
        : track.marks.every((mark) => mark === 'done')
          ? 'done'
          : 'moving';
    return {
        key: subject.repository + '#' + subject.number,
        kind: subject.kind,
        repository: subject.repository,
        number: subject.number,
        title: subject.title,
        pullRequest: subject.kind === 'pull-request' ? subject.number : pullRequestOf(subject.stage),
        marks: track.marks,
        at: firstOpen === -1 ? track.marks.length - 1 : firstOpen,
        state,
        stop: track.stop,
        now: track.now,
        shippedAt: state === 'done' ? track.shippedAt : null,
    };
}

/** What decides an issue's stage, gathered by `features`. */
export interface IssueFacts {
    readonly state: 'open' | 'closed';
    readonly closedAs: 'completed' | 'not_planned' | null;
    readonly updatedAt: string;
    /** In a plan or a map, or labelled `ready-for-agent`. */
    readonly planned: boolean;
    /** Its plan's layout says it is locked. */
    readonly locked: boolean;
    /** The first unfinished issue that blocks it, when locked. */
    readonly blockedBy: number | null;
    /** A session runs on it or owns it. */
    readonly session: boolean;
    /** On a map: someone is assigned. */
    readonly claimed: boolean;
    /** Its open PRs, drafts included. */
    readonly openPullRequests: readonly RepositoryPullRequest[];
    /** Its merged PRs; `mergedAt` null for one merged before the window. */
    readonly mergedPullRequests: readonly {number: number; mergedAt: string | null}[];
}

/** The newest of an issue's merged PRs: latest merge, else highest number. */
function newestMerged(merged: IssueFacts['mergedPullRequests']): {number: number; mergedAt: string | null} | null {
    const time = (at: string | null) => (at === null ? -Infinity : Date.parse(at) || -Infinity);
    const sorted = [...merged].sort((a, b) => time(b.mergedAt) - time(a.mergedAt) || b.number - a.number);
    return sorted[0] ?? null;
}

/** An issue's stage; null for one closed as not planned, which is left off the ladder. */
export function issueStage(facts: IssueFacts): PieceStage | null {
    if (facts.state === 'closed') {
        if (facts.closedAs === 'not_planned') return null;
        const merged = newestMerged(facts.mergedPullRequests);
        if (merged === null) return {kind: 'completed', at: facts.updatedAt};
        return {kind: 'merged', pullRequest: merged.number, mergedAt: merged.mergedAt, fallbackAt: facts.updatedAt};
    }
    const open = facts.openPullRequests.filter((pr) => pr.state === 'open').sort((a, b) => b.number - a.number);
    const ready = open.find((pr) => !pr.draft);
    if (ready) return {kind: 'review', pullRequest: ready};
    const draft = open.find((pr) => pr.draft);
    if (draft || facts.session || facts.claimed) {
        return {kind: 'building', draft: draft ? draft.number : null, session: facts.session};
    }
    if (facts.planned) return {kind: 'planned', locked: facts.locked, blockedBy: facts.blockedBy};
    return {kind: 'idea'};
}

/** A loose PR's stage: Idea and Planned are taken as done. */
export function pullRequestStage(pullRequest: RepositoryPullRequest): PieceStage {
    if (pullRequest.draft) return {kind: 'building', draft: pullRequest.number, session: false};
    return {kind: 'review', pullRequest};
}
