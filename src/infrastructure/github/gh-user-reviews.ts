/**
 * The review page's GitHub: the REST answers it reads a PR and its files
 * from, and the request body of the user's review. Kept apart from
 * `gh-cli.ts`, like `gh-reviews.ts`, so the mapping can be tested alone.
 */
import type {PullRequestNow} from '../../application/ports/github-user-reviews';
import type {PullRequestFile, UserReview} from '../../domain/workforce/review-actions';

/** What `--jq` keeps of `GET /repos/{owner}/{name}/pulls/{number}`. */
export const PULL_REQUEST_JQ =
    '{state, merged, head: .head.sha, base: .base.sha, branch: .head.ref, repository: .head.repo.full_name}';

/** What `--jq` keeps of a compare: its files. */
export const COMPARED_FILES_JQ = '[.files[] | {filename, previous_filename, status, additions, deletions, patch}]';

/** The compare of two commits. One commit a page: the files all come with the first. */
export function comparedFilesPath(repository: string, baseSha: string, headSha: string): string {
    return `repos/${repository}/compare/${baseSha}...${headSha}?per_page=1`;
}

export function toPullRequestNow(body: any): PullRequestNow | null {
    if (typeof body?.head !== 'string' || typeof body.base !== 'string' || typeof body.branch !== 'string') return null;
    return {
        state: body.merged === true ? 'merged' : body.state === 'open' ? 'open' : 'closed',
        headSha: body.head,
        baseSha: body.base,
        branch: body.branch,
        headRepository: typeof body.repository === 'string' ? body.repository : null,
    };
}

/** GitHub also says `copied`, `changed` (its mode only) and `unchanged`. */
const STATUSES: Record<string, PullRequestFile['status']> = {
    added: 'added',
    copied: 'added',
    removed: 'removed',
    renamed: 'renamed',
};

export function toComparedFiles(body: any): PullRequestFile[] | null {
    if (!Array.isArray(body)) return null;
    return body
        .filter((file: any) => typeof file?.filename === 'string')
        .map((file: any): PullRequestFile => ({
            path: file.filename,
            previousPath: typeof file.previous_filename === 'string' ? file.previous_filename : null,
            status: STATUSES[file.status] ?? 'modified',
            additions: typeof file.additions === 'number' ? file.additions : 0,
            deletions: typeof file.deletions === 'number' ? file.deletions : 0,
            patch: typeof file.patch === 'string' && file.patch ? file.patch : null,
        }));
}

/** The body of `POST /repos/{owner}/{name}/pulls/{number}/reviews`, on the commit the user judged. */
export function userReviewPayload(review: UserReview): string {
    return JSON.stringify({
        commit_id: review.headSha,
        event: review.verdict,
        ...(review.body ? {body: review.body} : {}),
        comments: review.comments.map((comment) => ({
            path: comment.path,
            line: comment.line,
            side: 'RIGHT',
            ...(comment.startLine === null ? {} : {start_line: comment.startLine, start_side: 'RIGHT'}),
            body: comment.body,
        })),
    });
}
