/**
 * The Reviewer's GitHub (#575): the search `GhCli` sends for PRs waiting on
 * the user's review, the facts she needs of the few PRs she may prepare, how
 * their answers map onto the domain, and the REST request body of a review to
 * post.
 *
 * The search is one small GraphQL request (about one point), read every ten
 * minutes at most: no reviews, threads or checks, only what a draft and the
 * staleness check need. Kept apart from `gh-cli.ts`, like `gh-inbox.ts`, so
 * the mapping can be tested from recorded responses.
 */
import {unresolvedThreadCount} from '../../domain/project/pull-request-wait';
import {AUTOMATED_REVIEW, REVIEW_REQUESTS_FIRST, TRUSTED_ORGANISATION} from '../../domain/workforce/reviewer';
import type {PreparationFacts, PullRequestId, ReviewRequest, ReviewRequests} from '../../domain/workforce/reviewer';
import {toRollup} from './gh-lanes';
import type {ReviewToPost} from '../../application/ports/github-reviews';

export const REVIEW_REQUESTS_QUERY = `query($search: String!) {
  search(type: ISSUE, query: $search, first: ${REVIEW_REQUESTS_FIRST}) {
    issueCount
    nodes {
      ... on PullRequest {
        number title url isDraft headRefOid headRefName baseRefName isCrossRepository updatedAt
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
            headRef: typeof node.headRefName === 'string' ? node.headRefName : '',
            baseRef: typeof node.baseRefName === 'string' ? node.baseRefName : '',
            crossRepository: node.isCrossRepository === true,
            updatedAt: time(node.updatedAt),
        }));
    const total = typeof search.issueCount === 'number' ? search.issueCount : null;
    return {requests, complete: total !== null && total <= search.nodes.length};
}

/** Epoch ms; 0 when GitHub gave no time. */
function time(value: unknown): number {
    const at = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(at) ? at : 0;
}

// ── The facts of a PR she may prepare ──

/**
 * About half a point a PR: fifty threads, each with its first comment, are
 * nearly all of it. `organization(login:)` on the author answers null unless
 * they are a member, so it needs no list of members.
 */
const PREPARATION_FIELDS = `
  number title url state isDraft headRefOid baseRefOid mergeable reviewDecision changedFiles
  author { login ... on User { organization(login: "${TRUSTED_ORGANISATION}") { login } } }
  commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state } } } }
  reviewThreads(last: 50) { nodes { isResolved comments(first: 1) { totalCount nodes { body } } } }
  reviews(last: 30) { nodes { body } }
  files(first: 100) { nodes { path additions deletions } }`;

const REPOSITORY = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

/** The facts of these PRs in one request; null when none of them can be asked for. */
export function preparationQuery(prs: readonly PullRequestId[]): string | null {
    const fields = prs.flatMap((pr, i) => {
        const repo = REPOSITORY.exec(pr.repository);
        if (!repo || !Number.isSafeInteger(pr.number) || pr.number < 1) return [];
        return [
            `p${i}: repository(owner: "${repo[1]}", name: "${repo[2]}") { nameWithOwner pullRequest(number: ${pr.number}) {${PREPARATION_FIELDS}\n} }`,
        ];
    });
    return fields.length > 0 ? `query {\n  viewer { login }\n  ${fields.join('\n  ')}\n}` : null;
}

/** The facts in `preparationQuery`'s data; a PR GitHub did not answer for is left out. */
export function toPreparationFacts(data: any): PreparationFacts[] {
    const viewer = typeof data?.viewer?.login === 'string' ? data.viewer.login.toLowerCase() : null;
    return Object.entries(data ?? {}).flatMap(([alias, repository]: [string, any]): PreparationFacts[] => {
        const pr = repository?.pullRequest;
        if (!/^p\d+$/.test(alias) || !pr || typeof repository.nameWithOwner !== 'string') return [];
        // The run is told to check this out, so it is nothing but a commit.
        if (typeof pr.number !== 'number' || !isSha(pr.headRefOid)) return [];
        const author = typeof pr.author?.login === 'string' ? pr.author.login : null;
        const own = viewer !== null && author?.toLowerCase() === viewer;
        const member = pr.author?.organization?.login;
        const commit = pr.commits?.nodes?.[0]?.commit;
        const files = nodes(pr.files);
        return [
            {
                repository: repository.nameWithOwner,
                number: pr.number,
                title: typeof pr.title === 'string' ? pr.title : '',
                url:
                    typeof pr.url === 'string'
                        ? pr.url
                        : `https://github.com/${repository.nameWithOwner}/pull/${pr.number}`,
                state: pr.state === 'MERGED' || pr.state === 'CLOSED' ? pr.state : 'OPEN',
                isDraft: pr.isDraft === true,
                author,
                own,
                trusted:
                    own || (typeof member === 'string' && member.toLowerCase() === TRUSTED_ORGANISATION.toLowerCase()),
                headSha: pr.headRefOid,
                baseSha: isSha(pr.baseRefOid) ? pr.baseRefOid : null,
                mergeable: pr.mergeable === 'MERGEABLE' || pr.mergeable === 'CONFLICTING' ? pr.mergeable : 'UNKNOWN',
                checks: toRollup(commit?.statusCheckRollup?.state),
                openThreads: unresolvedThreadCount(
                    nodes(pr.reviewThreads).map((thread) => ({
                        resolved: thread?.isResolved === true,
                        comments: typeof thread?.comments?.totalCount === 'number' ? thread.comments.totalCount : 0,
                        firstComment: body(nodes(thread?.comments)[0]),
                    })),
                ),
                changesRequested: pr.reviewDecision === 'CHANGES_REQUESTED',
                lastCommitAt: time(commit?.committedDate),
                automatedReview: nodes(pr.reviews).some((review) =>
                    body(review).trimStart().startsWith(AUTOMATED_REVIEW),
                ),
                changedFiles: typeof pr.changedFiles === 'number' ? pr.changedFiles : files.length,
                files: files.map((file) => ({
                    path: String(file?.path ?? ''),
                    lines: (Number(file?.additions) || 0) + (Number(file?.deletions) || 0),
                })),
            },
        ];
    });
}

function nodes(connection: any): any[] {
    return Array.isArray(connection?.nodes) ? connection.nodes : [];
}

function body(node: any): string {
    return typeof node?.body === 'string' ? node.body : '';
}

function isSha(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{40,64}$/i.test(value);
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
