/**
 * What the Reviewer (#575) asks of GitHub, through the user's own `gh`:
 * the PRs waiting on their review, and posting one review as them.
 */
import type {ReviewBody, ReviewRequests} from '../../domain/workforce/reviewer';
import type {GitHubWrite} from './github-cli';

/** A review to post: exactly the note's draft, on the commit it reviewed. */
export interface ReviewToPost extends ReviewBody {
    readonly headSha: string;
}

export interface GitHubReviews {
    /** Open PRs where the user is a requested reviewer; null when GitHub could not be asked. */
    reviewRequests(): Promise<ReviewRequests | null>;
    /** Post the review in one go, as the user; answers its page. */
    postReview(repository: string, number: number, review: ReviewToPost): Promise<GitHubWrite<{url: string | null}>>;
}
