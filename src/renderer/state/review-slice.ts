/**
 * The review page's state: each story as main last answered it, what the user
 * typed for it, and the acts (Land it, Send to the session, Post review).
 *
 * An act waits `REVIEW_UNDO_MS` under its toast (`ui/review/ReviewToasts`),
 * then goes to main. It lives here and not in the page, so **leaving the page
 * lets it finish**, with its Undo still on screen wherever the user went.
 * **Closing the window cancels it**: nothing reaches GitHub or a session
 * without its whole Undo time. The waiting acts are kept in localStorage, so
 * the next start says what was not done and has the text back (`reviewActsLost`).
 *
 * A raise being written (`writing`) is here too, with the head, question and
 * lines it was opened on: going elsewhere or a new story never loses it, and
 * never moves it to something else.
 */
import {actDone, actFailed, fixEnded} from '../../domain/workforce/review-view';
import type {ReviewAct} from '../../domain/workforce/review-view';
import type {Raise, ReviewPageView, ReviewVerdictChoice} from '../../domain/workforce/review-page';
import type {StoryNote} from '../../domain/workforce/review-story';
import type {RendererEvent} from './events';

/** What the user typed for a story. The verdict counts only on the head it was chosen on. */
export interface ReviewDraftText {
    readonly body: string;
    readonly extra: string;
    /** What a Fix session is told to change. */
    readonly fix: string;
    readonly verdict: {readonly headSha: string; readonly choice: ReviewVerdictChoice} | null;
}

export const EMPTY_DRAFT: ReviewDraftText = {body: '', extra: '', fix: '', verdict: null};

/** An act the user pressed. */
export interface StartedAct {
    readonly id: string;
    readonly noteId: string;
    /** "Planner #191". */
    readonly where: string;
    /** The head the user looked at: it is not done on another. */
    readonly headSha: string;
    readonly act: ReviewAct;
    /** "Landing Planner #191". */
    readonly text: string;
}

/** `waiting` can be undone; `sending` is with main. */
export type PendingAct = StartedAct & {readonly phase: 'waiting' | 'sending'};

export interface ReviewNotice {
    readonly id: string;
    readonly noteId: string;
    readonly tone: 'done' | 'failed';
    readonly text: string;
}

export interface ReviewSliceState {
    /** By note id. */
    readonly views: Readonly<Record<string, ReviewPageView>>;
    readonly drafts: Readonly<Record<string, ReviewDraftText>>;
    /** Raises being written, or rewritten under the id they have; each until it is raised or cancelled. */
    readonly writing: Readonly<Record<string, readonly Raise[]>>;
    readonly acts: readonly PendingAct[];
    /** The notes whose Fix session is being started. */
    readonly fixing: readonly string[];
    readonly notices: readonly ReviewNotice[];
}

/** Stable, for selectors. */
export const NOT_WRITING: readonly Raise[] = [];

export const initialReviewState: ReviewSliceState = {
    views: {},
    drafts: {},
    writing: {},
    acts: [],
    fixing: [],
    notices: [],
};

export function reviewReducer(state: ReviewSliceState, event: RendererEvent): ReviewSliceState {
    switch (event.type) {
        case 'reviewLoaded':
            return {...state, views: {...state.views, [event.view.noteId]: event.view}};

        case 'reviewStateChanged': {
            const view = state.views[event.noteId];
            if (!view) return state;
            return {...state, views: {...state.views, [event.noteId]: {...view, state: event.state}}};
        }

        case 'reviewDraftChanged':
            return withDraft(state, event.noteId, event.draft);

        case 'reviewRaiseTyped': {
            const writing = state.writing[event.noteId] ?? NOT_WRITING;
            const known = writing.some((raise) => raise.id === event.raise.id);
            const next = known
                ? writing.map((raise) => (raise.id === event.raise.id ? event.raise : raise))
                : [...writing, event.raise];
            return {...state, writing: {...state.writing, [event.noteId]: next}};
        }

        case 'reviewRaiseClosed': {
            const writing = state.writing[event.noteId] ?? NOT_WRITING;
            // Typed on while the earlier text was kept: that is still being written.
            const next = writing.filter(
                (raise) => raise.id !== event.id || (event.kept !== null && raise.body.trim() !== event.kept),
            );
            return next.length === writing.length
                ? state
                : {...state, writing: {...state.writing, [event.noteId]: next}};
        }

        case 'reviewActStarted': {
            // One at a time for a PR; another PR's waits beside it.
            if (state.acts.some((entry) => entry.noteId === event.act.noteId)) return state;
            const notices = state.notices.filter((notice) => notice.noteId !== event.act.noteId);
            return {...state, notices, acts: [...state.acts, {...event.act, phase: 'waiting'}]};
        }

        // Too late once it is with main.
        case 'reviewActUndone': {
            const acts = state.acts.filter((entry) => entry.id !== event.id || entry.phase !== 'waiting');
            return acts.length === state.acts.length ? state : {...state, acts};
        }

        case 'reviewActSending':
            return {
                ...state,
                acts: state.acts.map((entry) => (entry.id === event.id ? {...entry, phase: 'sending'} : entry)),
            };

        case 'reviewActFinished': {
            const act = state.acts.find((entry) => entry.id === event.id);
            if (!act) return state;
            const {kind} = act.act;
            const notice: ReviewNotice = {
                id: act.id,
                noteId: act.noteId,
                tone: event.error === null ? 'done' : 'failed',
                text: event.error === null ? actDone(kind, act.where) : actFailed(kind, act.where, event.error),
            };
            const next = {
                ...state,
                acts: state.acts.filter((entry) => entry !== act),
                notices: [...state.notices, notice],
            };
            // What was typed stays until it went through.
            if (event.error !== null) return next;
            // Instructions for a Fix are not part of it.
            const {fix: _fix, ...sent} = EMPTY_DRAFT;
            return withDraft(next, act.noteId, sent);
        }

        case 'reviewFixStarted':
            return state.fixing.includes(event.noteId) ? state : {...state, fixing: [...state.fixing, event.noteId]};

        case 'reviewFixEnded': {
            const {id, noteId, where, error} = event;
            const notice: ReviewNotice = {
                id,
                noteId,
                tone: error === null ? 'done' : 'failed',
                text: fixEnded(where, error),
            };
            const next = {
                ...state,
                fixing: state.fixing.filter((entry) => entry !== noteId),
                notices: [...state.notices, notice],
            };
            return error === null ? withDraft(next, noteId, {fix: ''}) : next;
        }

        case 'reviewActsLost': {
            let next = state;
            for (const {noteId, act} of event.acts) {
                if (act.kind === 'send') next = withDraft(next, noteId, {extra: act.extra});
                if (act.kind === 'post') next = withDraft(next, noteId, {body: act.body});
            }
            const notices = event.acts.map(({id, noteId, act, where}): ReviewNotice => ({
                id,
                noteId,
                tone: 'failed',
                text: actFailed(act.kind, where, 'the window closed while you could still undo it.'),
            }));
            return {...next, notices: [...next.notices, ...notices]};
        }

        case 'reviewNoticeClosed':
            return {...state, notices: state.notices.filter((notice) => notice.id !== event.id)};

        default:
            return state;
    }
}

function withDraft(state: ReviewSliceState, noteId: string, draft: Partial<ReviewDraftText>): ReviewSliceState {
    const was = state.drafts[noteId] ?? EMPTY_DRAFT;
    return {...state, drafts: {...state.drafts, [noteId]: {...was, ...draft}}};
}

/** The act waiting or under way for this PR. */
export function actFor(state: ReviewSliceState, noteId: string): PendingAct | null {
    return state.acts.find((act) => act.noteId === noteId) ?? null;
}

/** The verdict chosen on this head; null until the user chooses, and again after a push. */
export function chosenVerdict(draft: ReviewDraftText, headSha: string): ReviewVerdictChoice | null {
    return draft.verdict?.headSha === headSha ? draft.verdict.choice : null;
}

/** What the box of Send or Post would do as it stands; null without a verdict. */
export function typedAct(note: StoryNote, draft: ReviewDraftText): ReviewAct | null {
    if (note.owner === 'own') return {kind: 'send', extra: draft.extra.trim()};
    const verdict = chosenVerdict(draft, note.headSha);
    return verdict && {kind: 'post', verdict, body: draft.body.trim()};
}
