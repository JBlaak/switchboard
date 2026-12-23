/**
 * What the board does (#573): open it (the office's whiteboard, the sidebar
 * Workforce line) and close it back to the office, answer a note through the
 * workforce core (Yes, Change, No because, Take over, Dismiss, Snooze), answer a
 * memory change (Keep, Edit, Only this once), open a note's session, and the
 * break (Give them a break, Send them on vacation, Back to work).
 *
 * Every answer goes to main, which pushes the new view (`workforceChanged`):
 * the card moves when main says so, never optimistically. An answer resolves
 * to main's refusal, or null when it went through.
 */
import {dispatch, getState} from '../../state/app-store';
import {openRow} from '../session-list/actions';
import type {BoardPlace} from '../../state/workforce-slice';
import type {NoteResult} from '../../../domain/workforce/notes';

/** The board, only once the office is shown (ground rule 2: nothing new before a new hire). */
export function openBoard(): void {
    if (!getState().workforce.view.officeShown) return;
    dispatch({type: 'boardOpened'});
}

/** The board's other view, or another item in it. */
export function moveBoard(to: Partial<BoardPlace>): void {
    dispatch({type: 'boardMoved', to});
}

export function closeBoard(): void {
    dispatch({type: 'boardClosed'});
}

async function answered(call: () => Promise<NoteResult>): Promise<string | null> {
    try {
        const result = await call();
        return 'error' in result ? result.error : null;
    } catch (err) {
        return (err as Error).message;
    }
}

export const noteAnswers = {
    yes: (noteId: string) => answered(() => window.api.workforceYes(noteId)),
    change: (noteId: string, instruction: string) => answered(() => window.api.workforceChange(noteId, instruction)),
    no: (noteId: string, reason: string) => answered(() => window.api.workforceNo(noteId, reason)),
    takeOver: (noteId: string) => answered(() => window.api.workforceTakeOver(noteId)),
    dismiss: (noteId: string) => answered(() => window.api.workforceDismiss(noteId)),
    snooze: (noteId: string, until: Date | null) =>
        answered(() => window.api.workforceSnooze(noteId, until?.toISOString() ?? null)),
    keep: (noteId: string) => answered(() => window.api.workforceMemoryKeep(noteId)),
    edit: (noteId: string, diff: string) => answered(() => window.api.workforceMemoryEdit(noteId, diff)),
    once: (noteId: string) => answered(() => window.api.workforceMemoryOnce(noteId)),
};

/** A note's session, through the session list's own open path. */
export function openNoteSession(sessionId: string): void {
    openRow(sessionId, sessionId);
}

export function giveThemABreak(): void {
    void window.api.workforceStartBreak().catch(() => {
        // Main pushes the break when it starts.
    });
}

export function sendOnVacation(): void {
    void window.api.workforceStartVacation().catch(() => {
        // Main pushes the vacation when it starts.
    });
}

/** Back to work, from a break or a vacation. */
export function backToWork(): void {
    void window.api.workforceBackToWork().catch(() => {
        // Main pushes the break when it ends.
    });
}
