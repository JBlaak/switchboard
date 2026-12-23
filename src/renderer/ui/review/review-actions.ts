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
    UNRAISED,
    actProblem,
    actQuestion,
    actWaiting,
    prName,
    storyVersion,
    withAgreed,
    withRaise,
    withoutRaise,
    type ReviewAct,
} from '../../../domain/workforce/review-view';
import {isStoryNote, type Anchor, type StoryNote} from '../../../domain/workforce/review-story';
import {launchRocket} from '../../lib/motion/rocket';
import {reviewApi} from './review-api';
import {openNotes} from '../../../domain/workforce/view';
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
    const read = await readReview(noteId);
    return read.newest && 'error' in read.answer ? read.answer.error : null;
}

async function readReview(
    noteId: string,
): Promise<{newest: boolean; answer: ReviewPageView | {readonly error: string}}> {
    const read = ++reads;
    newestRead.set(noteId, read);
    const answer = await reviewApi()
        .reviewPage(noteId)
        .catch((err: Error) => ({error: err.message}));
    const newest = newestRead.get(noteId) === read;
    if (newest && !('error' in answer)) dispatch({type: 'reviewLoaded', view: answer});
    return {newest, answer};
}

// ── Agree and raise ──

/** Saves still under way, per note: an act waits for them, so it goes with what the user sees. */
const saving = new Map<string, Set<Promise<string | null>>>();

async function change(
    noteId: string,
    call: () => Promise<ReviewActionResult>,
    apply: (state: ReviewState) => ReviewState,
    /** The raise this settles, and its text when that is what was kept. */
    settles: {readonly id: string; readonly kept: string | null} | null = null,
): Promise<string | null> {
    const run = (async () => {
        const refused = await answered(call);
        const view = getState().review.views[noteId];
        if (refused === null && view) dispatch({type: 'reviewStateChanged', noteId, state: apply(view.state)});
        if (refused === null && settles) dispatch({type: 'reviewRaiseClosed', noteId, ...settles});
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
        {id: raise.id, kept: raise.body},
    );
}

export function removeRaise(noteId: string, raiseId: string): Promise<string | null> {
    return change(
        noteId,
        () => reviewApi().reviewUnraise(noteId, raiseId),
        (state) => withoutRaise(state, raiseId),
        {id: raiseId, kept: null},
    );
}

/** Open a raise to write, or keep what was typed in one. */
export function writeRaise(noteId: string, raise: Raise): void {
    dispatch({type: 'reviewRaiseTyped', noteId, raise});
}

export function cancelRaise(noteId: string, id: string): void {
    dispatch({type: 'reviewRaiseClosed', noteId, id, kept: null});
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

/** Why the run the user asked for failed; null when it did not, or when none is going any more. */
export function prepareEnded(noteId: string): Promise<string | null> {
    return answered(async () => (await reviewApi().reviewPrepareEnded(noteId)) ?? {ok: true});
}

export async function postArrived(noteId: string, arrived: boolean): Promise<string | null> {
    const refused = await change(
        noteId,
        () => reviewApi().reviewPostArrived(noteId, arrived),
        (state) => ({...state, unconfirmedPost: null}),
    );
    // One that arrived took its comments with it.
    void loadReview(noteId);
    return refused;
}

// ── Acts ──

/** Why no act can go now: a change main refused, or a comment still being written. Waits for the changes under way. */
export async function actBlocked(noteId: string): Promise<string | null> {
    const refused = (await Promise.all(saving.get(noteId) ?? [])).find((why) => why !== null);
    if (refused) return refused;
    return getState().review.writing[noteId]?.length ? UNRAISED : null;
}

/** Start Land it, Send or Post under its Undo. Answers why not, or null once it waits. */
export async function startAct(noteId: string, note: StoryNote, act: ReviewAct): Promise<string | null> {
    if (actFor(getState().review, noteId)) return null;
    const blocked = await actBlocked(noteId);
    if (blocked) return blocked;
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

/**
 * Fix it: a new session on the PR's branch, told what was typed. No Undo, as
 * for any session the user starts; how it ends is told in a notice, also when
 * the user went elsewhere meanwhile.
 */
export async function startFix(noteId: string, note: StoryNote, instructions: string): Promise<boolean> {
    if (getState().review.fixing.includes(noteId)) return false;
    dispatch({type: 'reviewFixStarted', noteId});
    const error = await answered(() => reviewApi().reviewFix(noteId, note.headSha, instructions.trim()));
    dispatch({type: 'reviewFixEnded', id: crypto.randomUUID(), noteId, where: prName(note), error});
    return error === null;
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
    const {noteId, headSha, act} = pending;
    dispatch({type: 'reviewActSending', id});
    // From here main does it, whatever happens to this window.
    storeWaiting();
    const rect = from?.getBoundingClientRect();
    const error = movedOn(pending)
        ? 'new commits came in. Look at it again.'
        : await answered(() => {
              const api = reviewApi();
              if (act.kind === 'land') return api.reviewLand(noteId, headSha);
              if (act.kind === 'send') return api.reviewSendToSession(noteId, headSha, act.extra);
              return api.reviewPost(noteId, headSha, act.verdict, act.body);
          });
    dispatch({type: 'reviewActFinished', id, error});
    // What main made of it, also when it failed: a post GitHub never answered is asked about.
    void loadReview(noteId);
    if (error !== null) return;
    if (act.kind === 'land' && rect) launchRocket(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const {route} = getState().mainArea;
    if (route.kind === 'review' && route.noteId === noteId) closeReview();
}

/** Whether the note is about another head than the one the user looked at. */
function movedOn(act: StartedAct): boolean {
    const draft = openNotes(getState().workforce.view).find((note) => note.id === act.noteId)?.draft;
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
 * What Land it asks first on the whiteboard, or why it cannot; both null when
 * nothing is open. What the user agreed to and where the PR's head is now are
 * main's to say, so they are read every time, never taken from an earlier read.
 */
export async function landQuestion(
    noteId: string,
    note: StoryNote,
): Promise<{readonly question: string | null; readonly refused: string | null}> {
    const blocked = await actBlocked(noteId);
    if (blocked) return {question: null, refused: blocked};
    const {answer} = await readReview(noteId);
    if ('error' in answer) return {question: null, refused: answer.error};
    if (storyVersion(answer.note) !== storyVersion(note)) {
        return {question: null, refused: 'The story just changed. Look at it again.'};
    }
    const act = {kind: 'land'} as const;
    return {question: actQuestion(act, answer), refused: actProblem(act, answer)};
}
