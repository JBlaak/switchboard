/**
 * What the review page asks of GitHub, through the user's own `gh`. Apart
 * from `GitHubReviews` on purpose: `submitUserReview` is the only call that
 * can approve, and no worker job is handed this port.
 */
import type {PullRequestFile, UserReview} from '../../domain/workforce/review-actions';

export interface PullRequestNow {
    readonly state: 'open' | 'closed' | 'merged';
    readonly headSha: string;
    readonly baseSha: string;
    readonly branch: string;
    /** Where its branch lives: another repository for a fork, null when that is gone. */
    readonly headRepository: string | null;
}

/**
 * How posting ended. `refused`: GitHub answered no, or was never asked, so
 * nothing was posted. `unanswered`: it may or may not have arrived.
 */
export type ReviewSubmission =
    | {readonly kind: 'posted'; readonly url: string | null}
    | {readonly kind: 'refused'; readonly reason: string}
    | {readonly kind: 'unanswered'; readonly reason: string};

export interface GitHubUserReviews {
    /** Null when GitHub could not be asked. */
    pullRequestNow(repository: string, number: number): Promise<PullRequestNow | null>;
    /** The files `headSha` changed since it left `baseSha` (GitHub gives at most 300); null when unavailable. */
    comparedFiles(repository: string, baseSha: string, headSha: string): Promise<PullRequestFile[] | null>;
    /** One request, never tried again. */
    submitUserReview(repository: string, number: number, review: UserReview): Promise<ReviewSubmission>;
}
