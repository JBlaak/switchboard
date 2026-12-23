/**
 * What the review page says and what a key does on it. Pure, so it is tested
 * in node; `ui/review` draws it.
 *
 * The whiteboard is the queue: J/K go through its stories, in its order.
 * Landing, sending and posting are **acts**: each is refused here while it
 * cannot be done (`actProblem`), asks once when something is still open
 * (`actQuestion`), and then waits under an Undo.
 */
import {openDecisions, openQuestion} from './review-page';
import {isStoryNote, storyWhere} from './review-story';
import type {Note} from './notes';
import type {Raise, ReviewPageView, ReviewState, ReviewVerdictChoice} from './review-page';
import type {Anchor, Decision, Finding, Proof, Severity, StoryNote, StoryQuestion} from './review-story';

export const QUESTION_WORDS: Record<StoryQuestion, string> = {
    why: 'Why?',
    what: 'What changes?',
    how: 'How does it work?',
    fit: 'How does it fit?',
    risk: 'What can go wrong?',
    right: 'Is it right?',
    ruled: 'What was ruled out?',
    'before-after': 'Before and after',
};

export const PROOF_WORDS: Record<Proof, string> = {
    tested: 'Tested',
    partly: 'Partly tested',
    'not-tested': 'Not tested',
};

export const SEVERITY_WORDS: Record<Severity, string> = {
    bug: 'Bug',
    security: 'Security',
    spec: 'Not as asked',
    performance: 'Slow',
    minor: 'Minor',
};

/** `value` first, as the choices are drawn. None is ever chosen for the user. */
export const VERDICTS: readonly {readonly value: ReviewVerdictChoice; readonly label: string}[] = [
    {value: 'COMMENT', label: 'Comment'},
    {value: 'REQUEST_CHANGES', label: 'Request changes'},
    {value: 'APPROVE', label: 'Approve'},
];

export function shortSha(sha: string): string {
    return sha.slice(0, 7);
}

/** Whether Prepare it is offered: there is no story, and the author is one she may prepare for. */
export function canPrepare(note: Pick<StoryNote, 'story' | 'notPrepared'>): boolean {
    return note.story === null && note.notPrepared?.why !== 'external';
}

// ── The queue ──

/** The stories waiting on the whiteboard, in its order. */
export function storyQueue(forYou: readonly Note[]): string[] {
    return forYou.filter((note) => isStoryNote(note.draft)).map((note) => note.id);
}

/** The story J or K goes to: null at the ends. From one no longer waiting, the first. */
export function nextStory(queue: readonly string[], current: string, step: 1 | -1): string | null {
    const at = queue.indexOf(current);
    if (at === -1) return queue[0] ?? null;
    return queue[at + step] ?? null;
}

// ── Raises ──

/** The raise made of a decision or finding on this head. */
export function raiseAbout(state: ReviewState, headSha: string, id: string): Raise | null {
    return state.raises.find((raise) => raise.about === id && raise.headSha === headSha) ?? null;
}

/** What Raise it starts from; the user edits it before it is kept. */
export function raiseDraft(item: Decision | Finding): string {
    if ('claim' in item) return [item.claim, item.fix].filter(Boolean).join('\n\n');
    return item.question;
}

/** A decision or finding agreed, or not any more. */
export function withAgreed(state: ReviewState, headSha: string, id: string, agreed: boolean): ReviewState {
    const key = `${headSha}:${id}`;
    const others = state.agreed.filter((entry) => entry !== key);
    return {...state, agreed: agreed ? [...others, key] : others};
}

/** The raise added, or in the place of the one with its id. */
export function withRaise(state: ReviewState, raise: Raise): ReviewState {
    const known = state.raises.some((entry) => entry.id === raise.id);
    return {
        ...state,
        raises: known ? state.raises.map((entry) => (entry.id === raise.id ? raise : entry)) : [...state.raises, raise],
    };
}

export function withoutRaise(state: ReviewState, raiseId: string): ReviewState {
    return {...state, raises: state.raises.filter((raise) => raise.id !== raiseId)};
}

/** What the user is told when an act would leave a comment they are writing behind. */
export const UNRAISED = 'You are still writing something. Raise it or cancel it first.';

/** A comment being written that the page does not show in its own place. */
export interface StrayRaise {
    readonly raise: Raise;
    /** Where it can go on: its lines in the panel, or the box of Send and Post. Null when what it is about is gone. */
    readonly place: 'lines' | 'box' | null;
}

/**
 * The comments being written (`review-slice`) that need a place of their own:
 * on lines that are not picked now, or about something this story does not
 * have. One is never shown under another question, other lines or a newer
 * commit, which would make it say something the user did not mean.
 */
export function strayRaises(
    writing: readonly Raise[],
    at: {
        readonly note: StoryNote;
        readonly state: ReviewState;
        readonly picked: Anchor | null;
        readonly box: boolean;
    },
): StrayRaise[] {
    const {headSha, story} = at.note;
    const items = new Set([...(story?.decisions ?? []), ...(story?.findings ?? [])].map((item) => item.id));
    return writing.flatMap((raise): StrayRaise[] => {
        const current = raise.headSha === headSha;
        if (current && raise.about !== null && items.has(raise.about)) return [];
        if (at.state.raises.some((entry) => entry.id === raise.id)) return at.box ? [] : [{raise, place: 'box'}];
        if (!current || raise.about !== null || !raise.anchor) return [{raise, place: null}];
        return sameLines(raise.anchor, at.picked) ? [] : [{raise, place: 'lines'}];
    });
}

export function sameLines(a: Anchor | null, b: Anchor | null): boolean {
    return !!a && !!b && a.path === b.path && a.startLine === b.startLine && a.endLine === b.endLine;
}

/** What Explain asks of her: the item it is about, and the user's own words when there are any. */
export function explainQuestion(about: string, typed: string): string {
    return `About "${about}": ${typed.trim() || 'explain this.'}`;
}

// ── Acts ──

export type ReviewAct =
    | {readonly kind: 'land'}
    | {readonly kind: 'send'; readonly extra: string}
    | {readonly kind: 'post'; readonly verdict: ReviewVerdictChoice; readonly body: string};

/** Why it cannot be done now, in words; null when it can. */
export function actProblem(act: ReviewAct, view: ReviewPageView): string | null {
    const raises = view.state.raises.length;
    if (act.kind === 'land') {
        return view.newerHead ? 'There are newer commits. You can land it once she has read them.' : null;
    }
    if (act.kind === 'send')
        return raises === 0 && !act.extra.trim() ? 'Raise something or write it down first.' : null;
    if (view.state.unconfirmedPost) return 'Say first whether your last review arrived.';
    if (view.newerHead) return 'There are newer commits. You can post once she has read them.';
    if (act.verdict === 'COMMENT' && raises === 0 && !act.body.trim())
        return 'Raise something or write a comment first.';
    if (act.verdict === 'REQUEST_CHANGES' && raises === 0 && !act.body.trim()) return 'Say what should change first.';
    return null;
}

/** What is asked once before it is done; null when nothing is open. */
export function actQuestion(act: ReviewAct, view: Pick<ReviewPageView, 'note' | 'state'>): string | null {
    const verb = {land: 'Land', send: 'Send', post: 'Post'}[act.kind] as 'Land' | 'Send' | 'Post';
    return openQuestion(openDecisions(view.note, view.state).length, verb);
}

/** The question before an act, with the act and the story it was asked about. */
export interface AskedAct {
    readonly act: ReviewAct;
    readonly story: string;
    readonly text: string;
}

/** Tells one story from another, also from one told again at the same head. */
export function storyVersion({headSha, story}: StoryNote): string {
    return [headSha, ...(story?.decisions ?? []), ...(story?.findings ?? [])]
        .map((entry) => (typeof entry === 'string' ? entry : entry.id))
        .join(' ');
}

/** Whether a yes still means what was asked: the same story, the same words, and nothing typed or chosen since. */
export function stillAsked(asked: AskedAct, typed: ReviewAct | null, view: ReviewPageView | null): boolean {
    if (!view || asked.story !== storyVersion(view.note) || asked.text !== actQuestion(asked.act, view)) return false;
    return asked.act.kind === 'land' || JSON.stringify(asked.act) === JSON.stringify(typed);
}

/** The Undo toast's line while the act waits. */
export function actWaiting(act: ReviewAct, note: StoryNote): string {
    const where = prName(note);
    if (act.kind === 'land') return `Landing ${where}`;
    if (act.kind === 'send') return `Sending your changes to ${where}'s session`;
    return `${postLabel(act.verdict)} ${where}`;
}

/** What it says once it went through. */
export function actDone(kind: ReviewAct['kind'], where: string): string {
    if (kind === 'land') return `${where} is with the Merge manager`;
    if (kind === 'send') return `Sent to ${where}'s session`;
    return `Review posted on ${where}`;
}

const NOT_DONE = {land: 'not landed', send: 'not sent', post: 'not posted'} as const;

/** "Planner #191 was not posted: GitHub said no." */
export function actFailed(kind: ReviewAct['kind'], where: string, why: string): string {
    return `${where} was ${NOT_DONE[kind]}: ${why}`;
}

/** What Fix it says once its session runs, or why there is none. */
export function fixEnded(where: string, error: string | null): string {
    return error === null
        ? `A new session is fixing ${where}. It is in the sidebar.`
        : `No session was started for ${where}: ${error}`;
}

function postLabel(verdict: ReviewVerdictChoice): string {
    if (verdict === 'APPROVE') return 'Approving';
    return verdict === 'COMMENT' ? 'Commenting on' : 'Requesting changes on';
}

/** "Planner #191". */
export function prName(note: Pick<StoryNote, 'repository' | 'number'>): string {
    return storyWhere({...note, owner: 'colleague', author: null});
}

/** "Send to the session (2)". */
export function counted(label: string, count: number): string {
    return count > 0 ? `${label} (${count})` : label;
}

// ── Keys ──

/** What is open on the page, for what Esc puts away. */
export interface ReviewKeyPlace {
    readonly inField: boolean;
    /** The question before an act, or the box Send and Post open. */
    readonly asking: boolean;
    readonly panel: boolean;
}

export type ReviewKeyAction =
    | {readonly kind: 'step'; readonly step: 1 | -1}
    | {readonly kind: 'leave-field' | 'close-asking' | 'close-panel' | 'back'};

/**
 * A key without modifiers: J/K the next and previous waiting PR, never in a
 * field. Esc leaves a field, then puts away the question or box, then the
 * code panel, and then goes back to the whiteboard.
 */
export function reviewKeyAction(key: string, place: ReviewKeyPlace): ReviewKeyAction | null {
    if (key === 'Escape') {
        if (place.inField) return {kind: 'leave-field'};
        if (place.asking) return {kind: 'close-asking'};
        return {kind: place.panel ? 'close-panel' : 'back'};
    }
    if (place.inField) return null;
    if (key === 'j' || key === 'J') return {kind: 'step', step: 1};
    if (key === 'k' || key === 'K') return {kind: 'step', step: -1};
    return null;
}

/** A piece of code to show beside the story: some lines, or a whole changed file. */
export interface CodeTarget {
    readonly path: string;
    readonly anchor: Anchor | null;
}
