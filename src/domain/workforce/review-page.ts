/**
 * The review page's contract between main and the renderer: what the user
 * did with a story so far, and what they can do. The page shows one PR; the
 * whiteboard is its queue.
 *
 * What the user decided (`ReviewState`) is kept per PR until it closes. An
 * agreed decision and a raise belong to the head they were made on: a push
 * asks every decision again, and a raise keeps the commit it was written for.
 */
import type {IssueKey} from '../plan/model';
import type {Anchor, StoryNote} from './review-story';

/** Something the user wants changed: from a decision, a finding, or lines they chose. */
export interface Raise {
    readonly id: string;
    /** The decision's or finding's id; null for lines the user chose. */
    readonly about: string | null;
    readonly anchor: Anchor | null;
    /** On a colleague's PR, exactly the comment that is posted. */
    readonly body: string;
    readonly headSha: string;
}

export interface ReviewState {
    readonly raises: readonly Raise[];
    /** `<headSha>:<decision or finding id>`. */
    readonly agreed: readonly string[];
    /** The commit last acted on before the story's head, for "Changed since you saw it"; acting on this head keeps the marks. */
    readonly lastSeenSha: string | null;
    /** A review GitHub never answered for: the user says whether it arrived before another is posted. */
    readonly unconfirmedPost: {readonly headSha: string; readonly at: number} | null;
}

export const EMPTY_REVIEW_STATE: ReviewState = {raises: [], agreed: [], lastSeenSha: null, unconfirmedPost: null};

/** One file of the PR's diff. */
export interface ReviewFile {
    readonly path: string;
    readonly previousPath: string | null;
    readonly status: 'added' | 'modified' | 'removed' | 'renamed';
    readonly additions: number;
    readonly deletions: number;
    /** Unified diff hunks; null when GitHub leaves them out (binary, too large). */
    readonly patch: string | null;
    /** The new-side start line of each hunk that changed since `lastSeenSha`. */
    readonly changedSinceSeen: readonly number[];
}

export interface ReviewPageView {
    readonly noteId: string;
    readonly note: StoryNote;
    readonly state: ReviewState;
    /** Null when GitHub could not be read. */
    readonly files: readonly ReviewFile[] | null;
    /** The PR's head now, when it is no longer the story's. */
    readonly newerHead: string | null;
    /** The issues the PR closes, by GitHub's closing references; empty when it closes none or they could not be read. */
    readonly issues: readonly IssueKey[];
}

export type ReviewVerdictChoice = 'COMMENT' | 'REQUEST_CHANGES' | 'APPROVE';

export type ReviewActionResult = {readonly ok: true} | {readonly error: string};

/** `window.api.review…`, one for each of these. */
export interface ReviewPageApi {
    reviewPage(noteId: string): Promise<ReviewPageView | {readonly error: string}>;
    /** A file's text at the story's head, for the whole file in the side panel. */
    reviewFileText(noteId: string, path: string): Promise<string | null>;
    /** A screenshot of the story as a data URL; null when it is gone. */
    reviewScreenshot(noteId: string, name: string): Promise<string | null>;
    reviewAgree(noteId: string, id: string, agreed: boolean): Promise<ReviewActionResult>;
    /** Adds the raise, or replaces the one with its id. */
    reviewRaise(noteId: string, raise: Raise): Promise<ReviewActionResult>;
    reviewUnraise(noteId: string, raiseId: string): Promise<ReviewActionResult>;
    /** A private question to Patricia; nothing reaches GitHub. */
    reviewExplain(noteId: string, question: string, anchor: Anchor | null): Promise<{answer: string} | {error: string}>;
    // Send, Fix, Land and Post each say which head the user read, and are refused when the note is about another.
    /** Own PR: every raise and `extra` as one message to the session that wrote it. */
    reviewSendToSession(noteId: string, headSha: string, extra: string): Promise<ReviewActionResult>;
    /** Any PR: a new session on its branch, told `instructions`. It is the user's own, in the sidebar. */
    reviewFix(noteId: string, headSha: string, instructions: string): Promise<ReviewActionResult>;
    /** Own PR: hand it to the Merge manager; refused when its head on GitHub is not the one read. */
    reviewLand(noteId: string, headSha: string): Promise<ReviewActionResult>;
    /** Colleague's PR: one review on the story's head; refused when the head moved on. */
    reviewPost(
        noteId: string,
        headSha: string,
        verdict: ReviewVerdictChoice,
        body: string,
    ): Promise<ReviewActionResult>;
    /** The user's answer to `unconfirmedPost`. */
    reviewPostArrived(noteId: string, arrived: boolean): Promise<ReviewActionResult>;
    /** Prepare it now, also when idle or when her share is used up. `deep` runs the full review. */
    reviewPrepare(noteId: string, deep: boolean): Promise<ReviewActionResult>;
    /** How the run the user asked for ends; null when none is going. A failed one leaves an earlier story as it was. */
    reviewPrepareEnded(noteId: string): Promise<ReviewActionResult | null>;
}

/** How long Land, Send and Post wait for an Undo, in the page. */
export const REVIEW_UNDO_MS = 5_000;

/** Whether the user agreed to this decision or finding on the story's head. */
export function isAgreed(state: ReviewState, headSha: string, id: string): boolean {
    return state.agreed.includes(`${headSha}:${id}`);
}

/** The decisions neither agreed nor raised on this head: what an action asks about once. */
export function openDecisions(note: StoryNote, state: ReviewState): string[] {
    const raised = new Set(state.raises.filter((r) => r.headSha === note.headSha).map((r) => r.about));
    return (note.story?.decisions ?? [])
        .map((d) => d.id)
        .filter((id) => !raised.has(id) && !isAgreed(state, note.headSha, id));
}

/** "2 decisions still open. Land anyway?"; null when nothing is open. */
export function openQuestion(open: number, act: 'Land' | 'Send' | 'Post'): string | null {
    if (open === 0) return null;
    return `${open} ${open === 1 ? 'decision' : 'decisions'} still open. ${act} anyway?`;
}
