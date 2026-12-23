/**
 * Patricia · Reviewer (#575, decisions #562): the pure half of her job.
 *
 * - **Picks up** open PRs where the user is a requested reviewer, from one
 *   small GitHub search (`REVIEW_REQUESTS_SEARCH`). A PR is one source,
 *   `review:owner/name#N`, at its head commit, so a push makes a new draft.
 * - **Drafts** in a scratch worktree of the PR's local project: it checks out
 *   the PR head, reads the code and may run its tests, uses the user's own
 *   review skills, and answers with one review as JSON (`parseReviewDraft`).
 * - **Never approves**: a draft's verdict is Comment or Request changes; an
 *   Approve the run might still write becomes Comment, and `send` refuses
 *   anything else.
 * - **Stale** once the PR is no longer asking the user (merged, closed, the
 *   request removed, or the user reviewed it, which removes the request), or
 *   its head moved on. Told from the last search, never from a guess: a
 *   search cut short only tells head moves.
 */
import {dataBlock} from '../project/queue-errands';
import type {Note, SourceRef} from './notes';

/** The search for PRs waiting on the user's own review. Draft PRs come along, for staleness, but are not drafted. */
export const REVIEW_REQUESTS_SEARCH = 'is:pr is:open archived:false user-review-requested:@me sort:updated-desc';

/** At most this many review requests are read per look: more than anyone has waiting. */
export const REVIEW_REQUESTS_FIRST = 30;

/** A PR waiting on the user's review, as the search read it. */
export interface ReviewRequest {
    /** `owner/name`. */
    readonly repository: string;
    readonly number: number;
    readonly title: string;
    readonly url: string;
    readonly author: string | null;
    readonly headSha: string;
    readonly isDraft: boolean;
}

/** One look's review requests; `complete` when the search returned all of them. */
export interface ReviewRequests {
    readonly requests: readonly ReviewRequest[];
    readonly complete: boolean;
}

/** How a review reads on GitHub. Never `APPROVE`. */
export type ReviewVerdict = 'COMMENT' | 'REQUEST_CHANGES';

/** One inline comment: a line on one side of the diff, as GitHub anchors it. */
export interface ReviewComment {
    readonly path: string;
    readonly line: number;
    readonly side: 'LEFT' | 'RIGHT';
    readonly body: string;
}

/** What a review run answers, parsed. */
export interface ReviewBody {
    readonly summary: string;
    readonly verdict: ReviewVerdict;
    readonly comments: readonly ReviewComment[];
}

/** A note's draft: the review, and what it is a review of. Yes posts exactly this. */
export interface ReviewDraft extends ReviewBody {
    readonly kind: 'review';
    readonly repository: string;
    readonly number: number;
    readonly url: string;
    readonly author: string | null;
    /** The commit it reviewed; the review is posted on it. */
    readonly headSha: string;
    /** The draft's scratch worktree, for a Change to continue in; null when it ran in the project itself. */
    readonly worktree: string | null;
}

/** The source of a PR's review: `review:owner/name#12` at its head commit. */
export function reviewSource(request: Pick<ReviewRequest, 'repository' | 'number' | 'headSha'>): SourceRef {
    return {key: reviewKey(request.repository, request.number), version: request.headSha};
}

/** Lower-cased, as GitHub names are case-insensitive. */
export function reviewKey(repository: string, number: number): string {
    return `review:${repository.toLowerCase()}#${number}`;
}

/** "Review ready · #12 · Add dark mode". */
export function reviewTitle(request: Pick<ReviewRequest, 'number' | 'title'>): string {
    const title = request.title.trim();
    return title ? `Review ready · #${request.number} · ${title}` : `Review ready · #${request.number}`;
}

/** "acme/web · by jane · Request changes · 3 comments". */
export function reviewDetail(request: Pick<ReviewRequest, 'repository' | 'author'>, review: ReviewBody): string {
    const parts = [request.repository];
    if (request.author) parts.push(`by ${request.author}`);
    parts.push(verdictLabel(review.verdict));
    parts.push(commentCount(review.comments.length));
    return parts.join(' · ');
}

export function verdictLabel(verdict: ReviewVerdict): string {
    return verdict === 'REQUEST_CHANGES' ? 'Request changes' : 'Comment';
}

export function commentCount(count: number): string {
    if (count === 0) return 'no inline comments';
    return count === 1 ? '1 comment' : `${count} comments`;
}

/**
 * The review requests worth a draft now: not draft PRs, only in a repository
 * with a local project to check it out in, and not already answered at this
 * head (a No is not asked again, a Sent one not drafted twice).
 */
export function reviewCandidates(
    found: readonly ReviewRequest[],
    hasProject: (repository: string) => boolean,
    answered: readonly Note[],
): ReviewRequest[] {
    const seen = new Set(answered.filter((note) => note.source).map((note) => sourceId(note.source!)));
    return found.filter(
        (request) => !request.isDraft && hasProject(request.repository) && !seen.has(sourceId(reviewSource(request))),
    );
}

function sourceId(source: SourceRef): string {
    return `${source.key}@${source.version ?? ''}`;
}

/**
 * Whether a review note's PR moved on, from the last search (taken at
 * `readAt`). Unknown is never stale: no search yet, or one older than the
 * note, says nothing about it.
 */
export function reviewStale(note: Note, search: (ReviewRequests & {readonly readAt: number}) | null): boolean {
    if (!search || !note.source || search.readAt < note.createdAt) return false;
    const now = search.requests.find((request) => reviewKey(request.repository, request.number) === note.source!.key);
    if (now) return note.source.version !== null && now.headSha !== note.source.version;
    // Not asked any more: merged, closed, request removed, or reviewed. Only a full search can say so.
    return search.complete;
}

// ── The run ──

/** The draft session's first line: what to review and how to answer. Outside text goes in the data block. */
export function reviewTask(request: ReviewRequest): {task: string; data: string} {
    const task = [
        `Review pull request #${request.number} of ${request.repository} as the user would, for them to post.`,
        '',
        'First check out its head in this worktree:',
        `  git fetch origin pull/${request.number}/head`,
        `  git checkout --detach ${request.headSha}`,
        `Then read the change (gh pr view ${request.number} --repo ${request.repository}, gh pr diff ${request.number} --repo ${request.repository}),`,
        "read the code around it and run its tests when that helps. Use the user's installed review skills",
        'for how to review. Never post, comment, approve or push anything: the user decides what is sent.',
        '',
        REVIEW_ANSWER,
    ].join('\n');
    const data = [`Title: ${request.title}`, `Author: ${request.author ?? 'unknown'}`, `URL: ${request.url}`].join(
        '\n',
    );
    return {task, data};
}

/** How the run answers, in every turn. */
export const REVIEW_ANSWER = [
    'End with your review as one JSON object in a ```json fenced block, and nothing after it:',
    '{"summary": "<the review body, Markdown>", "verdict": "COMMENT" or "REQUEST_CHANGES",',
    ' "comments": [{"path": "<file>", "line": <line in the new file>, "side": "RIGHT", "body": "<comment>"}]}',
    'Use REQUEST_CHANGES only for problems that must be fixed before merging. Never APPROVE.',
    'Comment only on lines that are in the diff.',
].join('\n');

/** The first turn's instruction. */
export const REVIEW_INSTRUCTION = 'Review the pull request as described above and answer with the review JSON.';

/** A Change's turn: the user's instruction, then the whole review again. */
export function redraftInstruction(instruction: string): string {
    return [
        'The user read your review and asks you to change it:',
        dataBlock('CHANGE', instruction),
        'Redraft the whole review with that change. ' + REVIEW_ANSWER,
    ].join('\n\n');
}

/** Her next turn once her colleagues answered: what was said, as data, then the review again. */
export function saidInstruction(help: {readonly prompt: string; readonly data: string | null}): string {
    return [
        help.prompt,
        ...(help.data ? [dataBlock('SAID', help.data)] : []),
        'Otherwise finish the review. ' + REVIEW_ANSWER,
    ].join('\n\n');
}

/** A colleague's question about pull requests, answered as `rules` say (`colleagueLines`); hers and the question are data. */
export function reviewsPrompt(rules: readonly string[]): string {
    return [
        "You are the user's Reviewer. The data block holds the pull requests waiting on the user's review, the reviews you",
        'drafted that wait on the user, and a question a colleague working on something for the user asks you.',
        'Answer it from those alone: whether a change is still in review, and what stands in its way.',
        ...rules,
    ].join('\n');
}

/** What she knows of the reviews, as a question reads it. */
export function reviewsData(
    requests: readonly ReviewRequest[],
    notes: readonly Pick<Note, 'title' | 'detail'>[],
): string {
    return [
        '--- Waiting on the user\u2019s review ---',
        ...requests.map((r) => `- ${r.repository}#${r.number} · ${r.title} · by ${r.author ?? 'unknown'}`),
        '--- Reviews drafted ---',
        ...notes.map((note) => `- ${note.title} · ${note.detail}`),
    ].join('\n');
}

// ── Parsing ──

/**
 * The review in a run's final text: the last ```json block, else the last
 * JSON object in it. Null when there is none, or it has no summary and no
 * comment to post. An APPROVE or unknown verdict becomes COMMENT.
 */
export function parseReviewDraft(text: string | null): ReviewBody | null {
    if (!text) return null;
    for (const candidate of jsonCandidates(text)) {
        const body = toReviewBody(candidate);
        if (body) return body;
    }
    return null;
}

function jsonCandidates(text: string): unknown[] {
    const found: unknown[] = [];
    const fences = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((match) => match[1]);
    for (const block of fences.reverse()) {
        const value = tryJson(block);
        if (value !== undefined) found.push(value);
    }
    const start = text.lastIndexOf('{"summary"');
    const loose = text.indexOf('{');
    for (const at of [start, loose]) {
        if (at < 0) continue;
        const end = text.lastIndexOf('}');
        if (end > at) {
            const value = tryJson(text.slice(at, end + 1));
            if (value !== undefined) found.push(value);
        }
    }
    return found;
}

function tryJson(text: string): unknown {
    try {
        return JSON.parse(text.trim()) as unknown;
    } catch {
        return undefined;
    }
}

function toReviewBody(value: unknown): ReviewBody | null {
    if (typeof value !== 'object' || value === null) return null;
    const raw = value as {summary?: unknown; verdict?: unknown; comments?: unknown};
    const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
    const comments = Array.isArray(raw.comments)
        ? raw.comments.map(toComment).filter((c): c is ReviewComment => c !== null)
        : [];
    if (!summary && comments.length === 0) return null;
    return {summary, verdict: raw.verdict === 'REQUEST_CHANGES' ? 'REQUEST_CHANGES' : 'COMMENT', comments};
}

function toComment(value: unknown): ReviewComment | null {
    if (typeof value !== 'object' || value === null) return null;
    const raw = value as {path?: unknown; line?: unknown; side?: unknown; body?: unknown};
    const path = typeof raw.path === 'string' ? raw.path.trim().replace(/^\/+/, '') : '';
    const line = typeof raw.line === 'number' ? raw.line : Number(raw.line);
    const body = typeof raw.body === 'string' ? raw.body.trim() : '';
    if (!path || !Number.isSafeInteger(line) || line < 1 || !body) return null;
    return {path, line, side: raw.side === 'LEFT' ? 'LEFT' : 'RIGHT', body};
}

/** Whether a note's draft is one of Patricia's reviews, fit to post. */
export function isReviewDraft(draft: unknown): draft is ReviewDraft {
    if (typeof draft !== 'object' || draft === null) return false;
    const d = draft as Partial<ReviewDraft>;
    return (
        d.kind === 'review' &&
        typeof d.repository === 'string' &&
        typeof d.number === 'number' &&
        typeof d.url === 'string' &&
        typeof d.headSha === 'string' &&
        typeof d.summary === 'string' &&
        (d.verdict === 'COMMENT' || d.verdict === 'REQUEST_CHANGES') &&
        Array.isArray(d.comments)
    );
}
