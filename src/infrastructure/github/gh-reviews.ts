/**
 * The Reviewer's GitHub (#575): the search `GhCli` sends for PRs waiting on
 * the user's review, how its answer maps onto review requests, and the REST
 * request body of a review to post.
 *
 * The search is one small GraphQL request (about one point), read every ten
 * minutes at most: no reviews, threads or checks, only what a draft and the
 * staleness check need. Kept apart from `gh-cli.ts`, like `gh-inbox.ts`, so
 * the mapping can be tested from recorded responses.
 */
import {REVIEW_REQUESTS_FIRST} from '../../domain/workforce/reviewer';
import type {ReviewRequest, ReviewRequests} from '../../domain/workforce/reviewer';
import type {ReviewToPost} from '../../application/ports/github-reviews';

export const REVIEW_REQUESTS_QUERY = `query($search: String!) {
  search(type: ISSUE, query: $search, first: ${REVIEW_REQUESTS_FIRST}) {
    issueCount
    nodes {
      ... on PullRequest {
        number title url isDraft headRefOid
        repository { nameWithOwner }
        author { login }
      }
    }
  }
}`;

/** The review requests in `REVIEW_REQUESTS_QUERY`'s data; null when it holds no search. */
export function toReviewRequests(data: any): ReviewRequests | null {
    const search = data?.search;
    if (!search || !Array.isArray(search.nodes)) return null;
    const requests = search.nodes
        .filter(
            (node: any) =>
                node &&
                typeof node.number === 'number' &&
                typeof node.headRefOid === 'string' &&
                typeof node.repository?.nameWithOwner === 'string',
        )
        .map((node: any): ReviewRequest => ({
            repository: node.repository.nameWithOwner,
            number: node.number,
            title: typeof node.title === 'string' ? node.title : '',
            url:
                typeof node.url === 'string'
                    ? node.url
                    : `https://github.com/${node.repository.nameWithOwner}/pull/${node.number}`,
            author: typeof node.author?.login === 'string' ? node.author.login : null,
            headSha: node.headRefOid,
            isDraft: node.isDraft === true,
        }));
    const total = typeof search.issueCount === 'number' ? search.issueCount : null;
    return {requests, complete: total !== null && total <= search.nodes.length};
}

/** `POST /repos/{owner}/{name}/pulls/{number}/reviews`. */
export function reviewPath(repository: string, number: number): string {
    return `repos/${repository}/pulls/${number}/reviews`;
}

/** The review's request body: summary, verdict and every inline comment, on the commit it reviewed. */
export function reviewPayload(review: ReviewToPost): string {
    return JSON.stringify({
        commit_id: review.headSha,
        body: review.summary,
        event: review.verdict === 'REQUEST_CHANGES' ? 'REQUEST_CHANGES' : 'COMMENT',
        comments: review.comments.map((comment) => ({
            path: comment.path,
            line: comment.line,
            side: comment.side,
            body: comment.body,
        })),
    });
}

/** The posted review's page, from the REST answer. */
export function postedReviewUrl(stdout: string): string | null {
    try {
        const url = (JSON.parse(stdout) as {html_url?: unknown})?.html_url;
        return typeof url === 'string' && url ? url : null;
    } catch {
        return null;
    }
}
