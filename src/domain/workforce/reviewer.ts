/**
 * Patricia · Reviewer (#575): the pure half of what she picks up.
 *
 * - **Picks up** the user's own open PRs once they are ready (`notReady`),
 *   and open PRs where their review is requested. A PR is one source,
 *   `review:owner/name#N`, at its head commit, so a push makes it due again.
 * - A **stack** is one note, for its bottom PR (`stackBottoms`). A PR whose
 *   head is a long-lived branch (develop into main) is not a step of one.
 * - **Trust** (`PreparationFacts.trusted`): only code by the user or a member
 *   of `TRUSTED_ORGANISATION` is ever read or run. Anyone else's PR gets a
 *   note that says so, and no run.
 * - Every note's words come from `storyNoteInput`.
 *
 * What a run is asked is in `review-prompts.ts`, the runs themselves in
 * `StoryRuns`. The review types at the end are what is posted.
 */
import {IDLE_MS} from './review-ready';
import {isStoryNote, storyBrief, storyCounts} from './review-story';
import type {HuddleLine} from './huddle';
import type {OwnPullRequestFacts} from './review-ready';
import type {NotPrepared, StoryNote} from './review-story';
import type {Note, NoteInput, SourceRef} from './notes';

/** The search for PRs waiting on the user's own review. Draft PRs come along, for staleness, but are not prepared. */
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
    readonly headRef: string;
    readonly baseRef: string;
    /** Its head is in a fork, so its branch name says nothing about a stack. */
    readonly crossRepository: boolean;
    /** When anything last happened on it, epoch ms. */
    readonly updatedAt: number;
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

/** The source of a PR's note: `review:owner/name#12` at its head commit. */
export function reviewSource(pr: {
    readonly repository: string;
    readonly number: number;
    readonly headSha: string;
}): SourceRef {
    return {key: reviewKey(pr.repository, pr.number), version: pr.headSha};
}

const KEY_PREFIX = 'review:';

/** Lower-cased, as GitHub names are case-insensitive. */
export function reviewKey(repository: string, number: number): string {
    return `${KEY_PREFIX}${repository.toLowerCase()}#${number}`;
}

/** Whether a note is about a PR, not a connector or her memory. */
export function isReviewNote(note: Pick<Note, 'source'>): boolean {
    return note.source?.key.startsWith(KEY_PREFIX) === true;
}

export function verdictLabel(verdict: ReviewVerdict): string {
    return verdict === 'REQUEST_CHANGES' ? 'Request changes' : 'Comment';
}

// ── What GitHub says of a PR before she prepares it ──

/** Whose code may be read and run: members of this organisation, besides the user. */
export const TRUSTED_ORGANISATION = 'MoveLab-Studio';

/** The first line of a review Claude posted for the user: such a PR's bugs were looked for already. */
export const AUTOMATED_REVIEW = '> 🤖 **Claude Code** · automated review';

/** At most this many PRs' facts are read per look, in one request of under ten points. */
export const FACTS_PER_LOOK = 15;

export interface PullRequestId {
    readonly repository: string;
    readonly number: number;
}

export interface ChangedFile {
    readonly path: string;
    readonly lines: number;
}

/** What decides whether, and how, a PR is prepared. */
export interface PreparationFacts extends PullRequestId {
    readonly title: string;
    readonly url: string;
    readonly state: 'OPEN' | 'MERGED' | 'CLOSED';
    readonly isDraft: boolean;
    readonly author: string | null;
    /** The user wrote it. */
    readonly own: boolean;
    /** The user or a member of `TRUSTED_ORGANISATION` wrote it; false when GitHub does not say. */
    readonly trusted: boolean;
    readonly headSha: string;
    readonly baseSha: string | null;
    readonly mergeable: OwnPullRequestFacts['mergeable'];
    readonly checks: OwnPullRequestFacts['checks'];
    readonly openThreads: number;
    readonly changesRequested: boolean;
    /** Epoch ms. */
    readonly lastCommitAt: number;
    /** It has a review that opens with `AUTOMATED_REVIEW`. */
    readonly automatedReview: boolean;
    readonly changedFiles: number;
    /** Its first 100 files. */
    readonly files: readonly ChangedFile[];
}

// ── Stacks ──

export interface StackedPullRequest extends PullRequestId {
    readonly headRef: string;
    readonly baseRef: string;
    readonly crossRepository: boolean;
}

/**
 * Branches work is merged into, by their usual names. A PR from one (develop
 * into main) is not what the PRs into that branch are stacked on. Told by name,
 * as nothing already read says how long a branch lives.
 */
const LONG_LIVED =
    /^((main|master|trunk|develop|development|dev|next|staging|stage|acceptance|testing|beta|production|prod|release)|releases?[/-].+)$/i;

/** The PRs that are not on top of another of these, each with how many are above it. */
export function stackBottoms<T extends StackedPullRequest>(
    prs: readonly T[],
): {readonly pr: T; readonly above: number}[] {
    const on = (pr: T, below: T): boolean =>
        pr !== below &&
        !below.crossRepository &&
        !LONG_LIVED.test(below.headRef) &&
        pr.repository.toLowerCase() === below.repository.toLowerCase() &&
        pr.baseRef === below.headRef;
    return prs
        .filter((pr) => !prs.some((below) => on(pr, below)))
        .map((pr) => {
            const stack = new Set<T>([pr]);
            // A Set's iteration also visits what is added during it.
            for (const below of stack) for (const next of prs) if (on(next, below)) stack.add(next);
            return {pr, above: stack.size - 1};
        });
}

// ── How deep ──

const LARGE_LINES = 1_000;
const LARGE_FILES = 40;

/** Written by a tool: says nothing about how much there is to review. */
const GENERATED =
    /(^|\/)(package-lock\.json|composer\.lock|yarn\.lock|pnpm-lock\.yaml|Podfile\.lock|Package\.resolved)$|(^|\/)(dist|build|__snapshots__|vendor|node_modules)\//;
/** Text and tests of a risky part are not the risky part. */
const HARMLESS = /\.(md|txt|png|svg)$|(^|\/)([Tt]ests?|androidTest|__tests__)\/|(\.(test|spec)|Tests?)\.[a-z]+$/;
const RISKY_WORDS = new Set([
    ...['auth', 'authentication', 'authorization', 'oauth', 'login', 'signin', 'password', 'passkey', 'sso'],
    ...['payment', 'payments', 'billing', 'checkout', 'stripe', 'mollie', 'subscription', 'subscriptions'],
    ...['migration', 'migrations'],
    ...['bluetooth', 'ble', 'gatt'],
]);

/** Whether a PR is large or touches sign-in, payments, data migrations or Bluetooth: she reviews it in full. */
export function needsDeepReview(pr: Pick<PreparationFacts, 'files' | 'changedFiles'>): boolean {
    const written = pr.files.filter((file) => !GENERATED.test(file.path));
    // Past the files that were read, count the rest as written.
    if (written.length + (pr.changedFiles - pr.files.length) > LARGE_FILES) return true;
    if (written.reduce((sum, file) => sum + file.lines, 0) > LARGE_LINES) return true;
    return written.some((file) => !HARMLESS.test(file.path) && isRiskyPath(file.path));
}

function isRiskyPath(path: string): boolean {
    const words = path
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/);
    return words.some((word, i) => RISKY_WORDS.has(word) || (word === 'sign' && words[i + 1] === 'in'));
}

// ── Notes ──

export function storyTitle(note: Pick<StoryNote, 'number' | 'prTitle'>): string {
    return [`#${note.number}`, note.prTitle.trim()].filter(Boolean).join(' · ');
}

/** The note she puts up for a PR, from what it carries and what was said for it. */
export function storyNoteInput(
    note: StoryNote,
    sessionId: string | null,
    huddle: readonly HuddleLine[] | null = null,
): NoteInput {
    const counts = storyCounts(note);
    return {
        worker: 'reviewer',
        kind: 'prepared',
        title: storyTitle(note),
        detail: [storyBrief(note), counts].filter(Boolean).join(' · '),
        draft: note,
        source: reviewSource(note),
        sessionId,
        afterStale: true,
        ...(huddle ? {huddle} : {}),
    };
}

/**
 * Whether nothing is left to prepare of a PR at this head: its note was
 * answered, or it has a story, or her runs gave up on it, or it is not hers to
 * read. A note that only waits (idle, out of share) leaves it open, and so
 * does one that went stale: a PR that is back was never answered.
 */
export function isSettled(note: Note | undefined, headSha: string): boolean {
    if (!note || note.source?.version !== headSha) return false;
    if (note.state === 'done') return note.outcome !== 'stale';
    if (!isStoryNote(note.draft)) return false;
    const why = note.draft.notPrepared?.why;
    return note.draft.story !== null || why === 'failed' || why === 'external';
}

/** Whether the note already says there is no story at this head, and why. */
export function saysNotPrepared(note: Note | undefined, headSha: string, why: NotPrepared | null): boolean {
    return (
        note?.state === 'for-you' &&
        note.source?.version === headSha &&
        isStoryNote(note.draft) &&
        note.draft.story === null &&
        (note.draft.notPrepared?.why ?? null) === why
    );
}

/** A review request nothing happened on for a week. */
export function isIdleRequest(request: Pick<ReviewRequest, 'updatedAt'>, now: number): boolean {
    return now - request.updatedAt > IDLE_MS;
}

/**
 * Whether a colleague's PR stopped asking for the user's review: merged,
 * closed, the request removed, or reviewed. Only a full search made after
 * the note can say so. A push is not stale: she reads the new commits.
 */
export function requestGone(note: Note, search: (ReviewRequests & {readonly readAt: number}) | null): boolean {
    if (!search || !search.complete || search.readAt < note.createdAt) return false;
    return !search.requests.some((request) => reviewKey(request.repository, request.number) === note.source?.key);
}

// ── Trying again ──

/**
 * How long a head rests after each run on it that did not finish (a usage
 * limit, its time limit, a process that failed). Together longer than a
 * five-hour usage limit; the run after the last one is the last.
 */
export const RETRY_AFTER_MS: readonly number[] = [60 * 60_000, 6 * 60 * 60_000];

// ── A colleague's question ──

/** A colleague's question about pull requests, answered as `rules` say (`colleagueLines`); hers and the question are data. */
export function reviewsPrompt(rules: readonly string[]): string {
    return [
        "You are the user's Reviewer. The data block holds the pull requests waiting on the user's review, the ones you",
        'prepared that wait on the user, and a question a colleague working on something for the user asks you.',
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
        '--- Prepared for the user ---',
        ...notes.map((note) => `- ${note.title} · ${note.detail}`),
    ].join('\n');
}

// ── What is posted ──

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
