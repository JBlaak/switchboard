/**
 * The review page's rules (`review-page.ts` is its contract): what is kept
 * per PR, which hunks changed since the user looked, what a posted review
 * holds, and the words sent to a session or asked of Patricia. Pure.
 *
 * - **Changed since you saw it** compares the PR's own diff then and now by
 *   its runs of added and removed lines, not by line numbers or context, so a
 *   rebase that only moved them marks nothing.
 * - **A comment outside the diff** goes into the review's body under its
 *   `path:line`: GitHub refuses a whole review for one such comment.
 */
import {dataBlock} from '../project/queue-errands';
import {parseUnifiedDiff} from '../session-work/diff';
import type {DiffHunk} from '../session-work/model';
import {EMPTY_REVIEW_STATE} from './review-page';
import type {Raise, ReviewFile, ReviewState, ReviewVerdictChoice} from './review-page';
import type {Anchor, StoryNote} from './review-story';

// ── What is kept per PR ──

/** A commit and what it was compared against, enough to read that diff again. */
export interface ActedOn {
    readonly headSha: string;
    readonly baseSha: string | null;
}

/** One PR's row: the state the page shows, and what only main needs. */
export interface StoredReview {
    /** Its `lastSeenSha` is `before`'s, as the page shows it. */
    readonly state: ReviewState;
    /** The commit last acted on. */
    readonly acted: ActedOn | null;
    /** The one acted on before that: what `acted`'s changed hunks are marked against. */
    readonly before: ActedOn | null;
    /** The raises in the unconfirmed post, to clear when it did arrive. */
    readonly posting: readonly Raise[];
}

export const EMPTY_STORED_REVIEW: StoredReview = {
    state: EMPTY_REVIEW_STATE,
    acted: null,
    before: null,
    posting: [],
};

/** A stored row read back; null when any of it does not read, so it is never written over. */
export function readStoredReview(value: unknown): StoredReview | null {
    const raw = record(value);
    const state = record(raw?.state);
    if (!raw || !state) return null;
    const raises = readAll(state.raises, readRaise);
    const posting = readAll(raw.posting, readRaise);
    const agreed = readAll(state.agreed, (entry) => (typeof entry === 'string' ? entry : null));
    const acted = readActed(raw.acted);
    const before = readActed(raw.before);
    if (!raises || !posting || !agreed || acted === undefined || before === undefined) return null;
    let unconfirmedPost: ReviewState['unconfirmedPost'] = null;
    if (state.unconfirmedPost !== null) {
        const post = record(state.unconfirmedPost);
        if (typeof post?.headSha !== 'string' || typeof post.at !== 'number') return null;
        unconfirmedPost = {headSha: post.headSha, at: post.at};
    }
    return {
        state: {raises, agreed, lastSeenSha: before?.headSha ?? null, unconfirmedPost},
        acted,
        before,
        posting,
    };
}

/** A raise as the page sends it or the store holds it; null when it is not one. */
export function readRaise(value: unknown): Raise | null {
    const raw = record(value);
    if (!raw || typeof raw.id !== 'string' || !raw.id || typeof raw.body !== 'string' || !raw.body.trim()) return null;
    if (typeof raw.headSha !== 'string' || !raw.headSha) return null;
    if (raw.about !== null && typeof raw.about !== 'string') return null;
    const anchor = raw.anchor === null ? null : readAnchor(raw.anchor);
    if (raw.anchor !== null && !anchor) return null;
    return {id: raw.id, about: raw.about, anchor, body: raw.body, headSha: raw.headSha};
}

export function readAnchor(value: unknown): Anchor | null {
    const raw = record(value);
    if (!raw || !isRepositoryPath(raw.path)) return null;
    const {startLine, endLine} = raw;
    if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)) return null;
    if ((startLine as number) < 1 || (endLine as number) < (startLine as number)) return null;
    return {path: raw.path, startLine: startLine as number, endLine: endLine as number};
}

/** A file inside a repository, as git names it: relative, and never climbing out. */
export function isRepositoryPath(path: unknown): path is string {
    return (
        typeof path === 'string' &&
        path.length > 0 &&
        // eslint-disable-next-line no-control-regex -- control characters are what it refuses
        !/[\x00-\x1f]/.test(path) &&
        path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
    );
}

function record(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

/** Every entry read, or null when one does not read or it is not a list. */
function readAll<T>(value: unknown, read: (entry: unknown) => T | null): T[] | null {
    if (!Array.isArray(value)) return null;
    const all = value.map(read);
    return all.some((entry) => entry === null) ? null : (all as T[]);
}

function readActed(value: unknown): ActedOn | null | undefined {
    if (value === null) return null;
    const raw = record(value);
    if (typeof raw?.headSha !== 'string') return undefined;
    if (raw.baseSha !== null && typeof raw.baseSha !== 'string') return undefined;
    return {headSha: raw.headSha, baseSha: raw.baseSha};
}

/** The user acted on this head: the one acted on before it becomes what its changes are marked against. */
export function actedOn(review: StoredReview, now: ActedOn): StoredReview {
    if (review.acted?.headSha === now.headSha) return review;
    const before = review.acted;
    return {...review, acted: now, before, state: {...review.state, lastSeenSha: before?.headSha ?? null}};
}

/** The commit this head's changes are marked against: the last one acted on that is not this head. */
export function seenBefore(review: StoredReview, headSha: string): ActedOn | null {
    return review.acted && review.acted.headSha !== headSha ? review.acted : review.before;
}

export function withAgreed(state: ReviewState, headSha: string, id: string, agreed: boolean): ReviewState {
    const key = `${headSha}:${id}`;
    const others = state.agreed.filter((entry) => entry !== key);
    return {...state, agreed: agreed ? [...others, key] : others};
}

/** Added, or in place of the one with its id. Raising something takes back agreeing to it. */
export function withRaise(state: ReviewState, raise: Raise): ReviewState {
    const known = state.raises.some((entry) => entry.id === raise.id);
    const raises = known
        ? state.raises.map((entry) => (entry.id === raise.id ? raise : entry))
        : [...state.raises, raise];
    const next = {...state, raises};
    return raise.about === null ? next : withAgreed(next, raise.headSha, raise.about, false);
}

/** Without the raises that went out; one edited since it did stays. */
export function withoutSent(state: ReviewState, sent: readonly Raise[]): ReviewState {
    const gone = (raise: Raise): boolean => sent.some((s) => s.id === raise.id && s.body === raise.body);
    return {...state, raises: state.raises.filter((raise) => !gone(raise))};
}

// ── The diff ──

/** One file of a comparison, before it is compared with what the user saw. */
export type PullRequestFile = Omit<ReviewFile, 'changedSinceSeen'>;

function hunksOf(patch: string | null): readonly DiffHunk[] {
    if (!patch) return [];
    // GitHub's patch starts at its first hunk; the parser wants a file above it.
    return parseUnifiedDiff(`--- a/file\n+++ b/file\n${patch}`)[0]?.hunks ?? [];
}

/** A hunk's runs of removed and added lines, each as one text. */
function changesOf(hunk: DiffHunk): string[] {
    const runs: string[] = [];
    let run: string[] = [];
    for (const line of [...hunk.lines, null]) {
        if (line && line.kind !== 'context') {
            run.push((line.kind === 'add' ? '+' : '-') + line.text);
        } else if (run.length > 0) {
            runs.push(run.join('\n'));
            run = [];
        }
    }
    return runs;
}

/** The files, each with the hunks that hold a change the earlier diff did not. `then` null marks nothing. */
export function markChanged(
    now: readonly PullRequestFile[],
    then: readonly PullRequestFile[] | null,
): readonly ReviewFile[] {
    const earlier = new Map((then ?? []).map((file) => [file.path, file]));
    return now.map((file) => {
        if (!then) return {...file, changedSinceSeen: []};
        const left = new Map<string, number>();
        for (const change of hunksOf(earlier.get(file.path)?.patch ?? null).flatMap(changesOf)) {
            left.set(change, (left.get(change) ?? 0) + 1);
        }
        const changedSinceSeen = hunksOf(file.patch)
            .filter((hunk) => {
                // Every run is counted off, so a second copy of one is new.
                const fresh = changesOf(hunk).filter((change) => {
                    const count = left.get(change) ?? 0;
                    left.set(change, count - 1);
                    return count <= 0;
                });
                return fresh.length > 0;
            })
            .map((hunk) => hunk.newStart);
        return {...file, changedSinceSeen};
    });
}

// ── Posting ──

export interface UserReviewComment {
    readonly path: string;
    /** The last line of the comment, on the new side. */
    readonly line: number;
    /** The first one, when it covers more than one. */
    readonly startLine: number | null;
    readonly body: string;
}

/** A review the user posts from the page. The one kind that may approve; no worker's run or draft makes one. */
export interface UserReview {
    readonly headSha: string;
    readonly verdict: ReviewVerdictChoice;
    readonly body: string;
    readonly comments: readonly UserReviewComment[];
}

/** "src/a.ts:4", "src/a.ts:4-9". */
export function anchorLabel(anchor: Anchor): string {
    const lines = anchor.endLine > anchor.startLine ? `${anchor.startLine}-${anchor.endLine}` : `${anchor.startLine}`;
    return `${anchor.path}:${lines}`;
}

/** The review as GitHub takes it: comments inside one hunk go on their lines, the others into the body. */
export function userReview(
    headSha: string,
    verdict: ReviewVerdictChoice,
    body: string,
    raises: readonly Raise[],
    files: readonly PullRequestFile[],
): UserReview {
    const patches = new Map(files.map((file) => [file.path, file.patch]));
    const inDiff = (anchor: Anchor): boolean =>
        hunksOf(patches.get(anchor.path) ?? null).some(
            (hunk) => anchor.startLine >= hunk.newStart && anchor.endLine < hunk.newStart + hunk.newLines,
        );
    const parts = body.trim() ? [body.trim()] : [];
    const comments: UserReviewComment[] = [];
    for (const {anchor, body: text} of raises) {
        if (anchor && inDiff(anchor)) {
            const startLine = anchor.endLine > anchor.startLine ? anchor.startLine : null;
            comments.push({path: anchor.path, line: anchor.endLine, startLine, body: text.trim()});
        } else {
            parts.push(anchor ? `\`${anchorLabel(anchor)}\`\n\n${text.trim()}` : text.trim());
        }
    }
    return {headSha, verdict, body: parts.join('\n\n'), comments};
}

// ── The session that wrote it ──

/** Every raise and the extra text as one message, in the user's words. */
export function sessionMessage(
    note: Pick<StoryNote, 'number' | 'headSha'>,
    raises: readonly Raise[],
    extra: string,
): string {
    const parts: string[] = [];
    if (raises.length > 0) {
        parts.push(
            `I read pull request #${note.number} at ${short(note.headSha)}. Please change this and push:`,
            ...raises.map((raise, i) => {
                const older = raise.headSha === note.headSha ? '' : ` (at ${short(raise.headSha)})`;
                const where = raise.anchor ? `${anchorLabel(raise.anchor)}${older}\n   ` : '';
                return `${i + 1}. ${where}${raise.body.trim().split('\n').join('\n   ')}`;
            }),
        );
    } else {
        parts.push(`About pull request #${note.number}:`);
    }
    if (extra.trim()) parts.push(extra.trim());
    return parts.join('\n\n');
}

/** What a session started for it is told first: it has the branch, but none of what was said before. */
export function newSessionMessage(
    pr: {readonly repository: string; readonly number: number; readonly branch: string},
    message: string,
): string {
    return [
        `You are on ${pr.branch}, the branch of my pull request #${pr.number} in ${pr.repository}.`,
        `First bring it up to date with origin/${pr.branch}, and read the pull request (gh pr view ${pr.number}).`,
        '',
        message,
    ].join('\n');
}

/**
 * What a Fix session starts on: the pull request, and what the user wants
 * changed in their own words. The PR's title is left out: a stranger may have
 * written it. The first line is the session's title in the sidebar, so it must
 * not begin as a review's does (`isReviewTitle`).
 */
export function fixInstruction(
    pr: Pick<StoryNote, 'repository' | 'number' | 'url' | 'headSha' | 'owner'> & {readonly branch: string},
    instructions: string,
): string {
    const whose = pr.owner === 'own' ? 'my pull request' : "a colleague's pull request";
    return [
        `Fix pull request #${pr.number} of ${pr.repository}`,
        '',
        `You are on ${pr.branch}, the branch of ${whose}: ${pr.url}`,
        `First bring it up to date with origin/${pr.branch}, and read the pull request (gh pr view ${pr.number}). I read it at ${short(pr.headSha)}.`,
        '',
        'Change this:',
        '',
        instructions.trim(),
        '',
        `When it is done and checked, commit it and push to the same pull request (git push origin HEAD:${pr.branch}). Do not open another one, and do not merge it.`,
    ].join('\n');
}

function short(sha: string): string {
    return sha.slice(0, 7);
}

// ── Explain ──

/** All an answer may use: it reads the checkout and nothing else. */
export const EXPLAIN_TOOLS: readonly string[] = ['Read', 'Grep', 'Glob'];

/** The user's private question about the story. The path comes from the PR, so it is data. */
export function explainInstruction(question: string, anchor: Anchor | null): string {
    return [
        'The user is reading your review story and asks you this, privately:',
        question.trim(),
        ...(anchor ? ['It is about these lines at the head you read:', dataBlock('LINES', anchorLabel(anchor))] : []),
        'Read the code again where that helps. Answer in a few plain sentences, naming files and lines.',
        'Answer in words, not with the story JSON.',
    ].join('\n\n');
}

// ── Screenshots ──

/** A PR's screenshot folder under the data dir's `review-screenshots`: `acme-web-12/<head>`. */
export function screenshotFolder(note: Pick<StoryNote, 'repository' | 'number' | 'headSha'>): string {
    const safe = (text: string): string => text.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    return `${safe(note.repository)}-${note.number}/${safe(note.headSha)}`;
}

/** The media type of a screenshot this story names; null for any other name. */
export function screenshotType(note: Pick<StoryNote, 'screenshots'>, name: string): string | null {
    if (!note.screenshots.some((shot) => shot.before === name || shot.after === name)) return null;
    const ending = /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.(png|jpe?g|webp)$/.exec(name)?.[1];
    if (!ending) return null;
    return ending === 'jpg' ? 'image/jpeg' : `image/${ending}`;
}
