/**
 * What the review page and a story's note do: open and close the page, read
 * it, agree, raise, explain, prepare, and the acts under their Undo.
 *
 * A call resolves to main's refusal, or null when it went through; the page
 * shows a change only once main took it.
 *
 * An act is started here, waits under its toast (`ReviewToasts` counts the
 * time and calls `sendAct`), and is written to localStorage while it waits:
 * see `review-slice` for why leaving the page lets it finish and closing the
 * window cancels it.
 */
import {dispatch, getState} from '../../state/app-store';
import {STORAGE_KEYS, readStored, writeStored} from '../../state/storage';
import {actFor, type StartedAct} from '../../state/review-slice';
import {
    actQuestion,
    actWaiting,
    prName,
    withAgreed,
    withRaise,
    withoutRaise,
    type ReviewAct,
} from '../../../domain/workforce/review-view';
import {EMPTY_REVIEW_STATE} from '../../../domain/workforce/review-page';
import {isStoryNote, type Anchor, type StoryNote} from '../../../domain/workforce/review-story';
import {launchRocket} from '../../lib/motion/rocket';
import {reviewApi} from './review-api';
import type {Raise, ReviewActionResult, ReviewPageView, ReviewState} from '../../../domain/workforce/review-page';

export function openReview(noteId: string): void {
    dispatch({type: 'reviewOpened', noteId});
}

export function closeReview(): void {
    dispatch({type: 'reviewClosed'});
}

// ── Reading ──

/** The newest read of each note: an older one answering late is dropped. */
const newestRead = new Map<string, number>();
let reads = 0;

export async function loadReview(noteId: string): Promise<string | null> {
    const read = ++reads;
    newestRead.set(noteId, read);
    let answer: ReviewPageView | {readonly error: string};
    try {
        answer = await reviewApi().reviewPage(noteId);
    } catch (err) {
        answer = {error: (err as Error).message};
    }
    if (newestRead.get(noteId) !== read) return null;
    if ('error' in answer) return answer.error;
    dispatch({type: 'reviewLoaded', view: answer});
    return null;
}

// ── Agree and raise ──

/** Saves still under way, per note: an act waits for them, so it goes with what the user sees. */
const saving = new Map<string, Set<Promise<string | null>>>();

async function change(
    noteId: string,
    call: () => Promise<ReviewActionResult>,
    apply: (state: ReviewState) => ReviewState,
): Promise<string | null> {
    const run = (async () => {
        const refused = await answered(call);
        const view = getState().review.views[noteId];
        if (refused === null && view) dispatch({type: 'reviewStateChanged', noteId, state: apply(view.state)});
        return refused;
    })();
    const mine = saving.get(noteId) ?? new Set();
    saving.set(noteId, mine.add(run));
    void run.finally(() => mine.delete(run));
    return run;
}

export function agree(noteId: string, headSha: string, id: string, agreed: boolean): Promise<string | null> {
    return change(
        noteId,
        () => reviewApi().reviewAgree(noteId, id, agreed),
        (state) => withAgreed(state, headSha, id, agreed),
    );
}

export function saveRaise(noteId: string, raise: Raise): Promise<string | null> {
    return change(
        noteId,
        () => reviewApi().reviewRaise(noteId, raise),
        (state) => withRaise(state, raise),
    );
}

export function removeRaise(noteId: string, raiseId: string): Promise<string | null> {
    return change(
        noteId,
        () => reviewApi().reviewUnraise(noteId, raiseId),
        (state) => withoutRaise(state, raiseId),
    );
}

export function explain(
    noteId: string,
    question: string,
    anchor: Anchor | null,
): Promise<{answer: string} | {error: string}> {
    return reviewApi()
        .reviewExplain(noteId, question, anchor)
        .catch((err: Error) => ({error: err.message}));
}

export function prepare(noteId: string, deep = false): Promise<string | null> {
    return answered(() => reviewApi().reviewPrepare(noteId, deep));
}

export async function postArrived(noteId: string, arrived: boolean): Promise<string | null> {
    return change(
        noteId,
        () => reviewApi().reviewPostArrived(noteId, arrived),
        (state) => ({...state, unconfirmedPost: null}),
    );
}

// ── Acts ──

/** Start Land it, Send or Post under its Undo. Answers why not, or null once it waits. */
export async function startAct(noteId: string, note: StoryNote, act: ReviewAct): Promise<string | null> {
    if (actFor(getState().review, noteId)) return null;
    const refused = (await Promise.all(saving.get(noteId) ?? [])).find((why) => why !== null);
    if (refused) return refused;
    const started: StartedAct = {
        id: crypto.randomUUID(),
        noteId,
        where: prName(note),
        headSha: note.headSha,
        act,
        text: actWaiting(act, note),
    };
    dispatch({type: 'reviewActStarted', act: started});
    storeWaiting();
    return null;
}

export function undoAct(id: string): void {
    dispatch({type: 'reviewActUndone', id});
    storeWaiting();
}

/** ⌘Z: the act started last, when one still waits. */
export function undoLastReviewAct(): boolean {
    const last = getState()
        .review.acts.filter((act) => act.phase === 'waiting')
        .at(-1);
    if (!last) return false;
    undoAct(last.id);
    return true;
}

/** Its Undo time is over: do it. `from` is the toast, for a landed PR's rocket. */
export async function sendAct(id: string, from: Element | null): Promise<void> {
    const pending = getState().review.acts.find((act) => act.id === id);
    if (pending?.phase !== 'waiting') return;
    const {noteId, act} = pending;
    dispatch({type: 'reviewActSending', id});
    // From here main does it, whatever happens to this window.
    storeWaiting();
    const rect = from?.getBoundingClientRect();
    const error = movedOn(pending)
        ? 'new commits came in. Look at it again.'
        : await answered(() => {
              const api = reviewApi();
              if (act.kind === 'land') return api.reviewLand(noteId);
              if (act.kind === 'send') return api.reviewSendToSession(noteId, act.extra);
              return api.reviewPost(noteId, act.verdict, act.body);
          });
    dispatch({type: 'reviewActFinished', id, error});
    if (error !== null) return;
    if (act.kind === 'land' && rect) launchRocket(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const {route} = getState().mainArea;
    if (route.kind === 'review' && route.noteId === noteId) closeReview();
}

/** Whether the note is about another head than the one the user looked at. */
function movedOn(act: StartedAct): boolean {
    const draft = getState().workforce.view.forYou.find((note) => note.id === act.noteId)?.draft;
    return isStoryNote(draft) && draft.headSha !== act.headSha;
}

function storeWaiting(): void {
    const waiting = getState().review.acts.filter((act) => act.phase === 'waiting');
    writeStored('localStorage', STORAGE_KEYS.reviewActs, waiting.length > 0 ? JSON.stringify(waiting) : null);
}

/** At start: the acts the last window closed on. None is done now; the user is told and has the text back. */
export function tellLostActs(): void {
    const stored = readStored('localStorage', STORAGE_KEYS.reviewActs);
    if (!stored) return;
    writeStored('localStorage', STORAGE_KEYS.reviewActs, null);
    try {
        const acts = JSON.parse(stored) as StartedAct[];
        if (Array.isArray(acts) && acts.length > 0) dispatch({type: 'reviewActsLost', acts});
    } catch {
        // Not ours to read; nothing was done either way.
    }
}

export function closeNotice(id: string): void {
    dispatch({type: 'reviewNoticeClosed', id});
}

async function answered(call: () => Promise<ReviewActionResult>): Promise<string | null> {
    try {
        const result = await call();
        return 'error' in result ? result.error : null;
    } catch (err) {
        return (err as Error).message;
    }
}

/**
 * What Land it asks first on the whiteboard; null when nothing is open. What
 * the user agreed to is main's to say, so a story with decisions is read
 * first; when it cannot be, every decision counts as open.
 */
export async function landQuestion(noteId: string, note: StoryNote): Promise<string | null> {
    if (!note.story?.decisions.length) return null;
    const known = (): ReviewPageView | null => {
        const view = getState().review.views[noteId];
        return view?.note.headSha === note.headSha ? view : null;
    };
    if (!known()) await loadReview(noteId);
    return actQuestion({kind: 'land'}, known() ?? {note, state: EMPTY_REVIEW_STATE, newerHead: null});
}
