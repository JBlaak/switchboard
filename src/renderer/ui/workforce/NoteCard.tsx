/**
 * The open note on the board (#573), at the full width beside the list: who
 * made it, the title (which opens the worker's session, when the note has
 * one), the detail, what they made (`NoteOutput`), and at the foot, always in
 * reach, its answers.
 *
 * - Prepared: Yes (as its job says it: Post review, Send reply…), Change
 *   (a small box: what to change), No, because… (a box with the reason),
 *   Take over, Snooze and Dismiss (put away unanswered). An archive suggestion has
 *   no Change: there is nothing to redraft.
 * - Needs you: Open (its session) · Take over · Snooze · Dismiss.
 * - A review story: Open its page, Land it on the user's own PR, Prepare it
 *   when it is not, Snooze, Dismiss (`StoryNoteAnswers`).
 * - A memory tidy-up, or a note answered today whose memory change waits:
 *   only the memory change, answered by Keep, Edit or Only this once.
 */
import {useState} from 'react';
import {canChange, clock, noteActions, noteYesLabel} from '../../../domain/workforce/board';
import {MemoryDiffBlock} from './MemoryDiffBlock';
import {isStoryNote} from '../../../domain/workforce/review-story';
import {StoryNoteAnswers, StoryNoteBody} from './StoryNoteBody';
import {MadeBy} from './BoardList';
import {NoteOutput} from './NoteOutput';
import {SnoozeButton} from './SnoozeButton';
import type {JSX} from 'react';
import type {Note} from '../../../domain/workforce/notes';
import type {MemoryDiffActions} from './MemoryDiffBlock';
import type {StoryNoteActions} from './StoryNoteBody';

export type NoteBox = 'change' | 'no';

export interface NoteCardActions extends MemoryDiffActions, StoryNoteActions {
    yes(noteId: string): void;
    openBox(noteId: string, box: NoteBox | null): void;
    change(noteId: string, instruction: string): void;
    no(noteId: string, reason: string): void;
    takeOver(noteId: string): void;
    dismiss(noteId: string): void;
    open(sessionId: string): void;
}

export interface NoteCardProps {
    note: Note;
    box: NoteBox | null;
    /** What Land it asks first on a review story; null while it does not. */
    question: string | null;
    busy: boolean;
    actions: NoteCardActions;
}

export function NoteCard({note, box, question, busy, actions}: NoteCardProps): JSX.Element {
    const kind = noteActions(note);
    return (
        <article className="wb-note" data-note-id={note.id} aria-label={note.title} aria-busy={busy || undefined}>
            <div className="wb-read">
                <MadeBy worker={note.worker} when={clock(note.createdAt)}>
                    {kind === 'needs-you' && <span className="wb-pill is-needs-you">Needs you</span>}
                    {note.redrafting && (
                        <span className="wb-pill">{kind === 'story' ? 'Preparing…' : 'Redrafting…'}</span>
                    )}
                </MadeBy>
                {isStoryNote(note.draft) ? (
                    <StoryNoteBody note={note} story={note.draft} actions={actions} />
                ) : note.sessionId ? (
                    <button
                        type="button"
                        className="wb-note-title is-link"
                        onClick={() => actions.open(note.sessionId!)}>
                        {note.title}
                    </button>
                ) : (
                    <h2 className="wb-note-title">{note.title}</h2>
                )}
                {kind !== 'story' && note.detail && <p className="wb-note-detail">{note.detail}</p>}
                {note.state === 'for-you' && <NoteOutput note={note} />}
                {note.memoryDiff && (
                    <MemoryDiffBlock note={note} memoryDiff={note.memoryDiff} busy={busy} actions={actions} />
                )}
            </div>
            {note.state === 'for-you' && kind !== 'memory' && (
                <footer className="wb-answer">
                    {box ? (
                        <AnswerBox
                            key={box}
                            box={box}
                            busy={busy}
                            onSend={(text) =>
                                box === 'change' ? actions.change(note.id, text) : actions.no(note.id, text)
                            }
                            onClose={() => actions.openBox(note.id, null)}
                        />
                    ) : isStoryNote(note.draft) ? (
                        <StoryNoteAnswers
                            note={note}
                            story={note.draft}
                            question={question}
                            busy={busy}
                            actions={actions}
                        />
                    ) : (
                        <NoteAnswers note={note} busy={busy} actions={actions} />
                    )}
                </footer>
            )}
        </article>
    );
}

function NoteAnswers({note, busy, actions}: Pick<NoteCardProps, 'note' | 'busy' | 'actions'>): JSX.Element {
    const kind = noteActions(note);
    const act = (run: () => void) => () => {
        if (!busy) run();
    };
    return (
        <>
            {kind === 'prepared' && (
                <div className="wb-actions">
                    <button
                        type="button"
                        className="sw-btn is-primary"
                        aria-disabled={busy || note.redrafting}
                        onClick={act(() => !note.redrafting && actions.yes(note.id))}>
                        {noteYesLabel(note)}
                    </button>
                    {canChange(note) && (
                        <button
                            type="button"
                            className="sw-btn"
                            aria-disabled={busy}
                            onClick={act(() => actions.openBox(note.id, 'change'))}>
                            Change
                        </button>
                    )}
                    <button
                        type="button"
                        className="sw-btn"
                        aria-disabled={busy}
                        onClick={act(() => actions.openBox(note.id, 'no'))}>
                        No, because…
                    </button>
                    <button
                        type="button"
                        className="sw-btn is-ghost"
                        aria-disabled={busy}
                        onClick={act(() => actions.takeOver(note.id))}>
                        Take over
                    </button>
                    <SnoozeButton note={note} off={busy} actions={actions} />
                    <button
                        type="button"
                        className="sw-btn is-ghost"
                        aria-disabled={busy}
                        onClick={act(() => actions.dismiss(note.id))}>
                        Dismiss
                    </button>
                </div>
            )}
            {kind === 'needs-you' && (
                <div className="wb-actions">
                    {note.sessionId && (
                        <button
                            type="button"
                            className="sw-btn is-primary"
                            onClick={() => actions.open(note.sessionId!)}>
                            Open
                        </button>
                    )}
                    <button
                        type="button"
                        className="sw-btn"
                        aria-disabled={busy}
                        onClick={act(() => actions.takeOver(note.id))}>
                        Take over
                    </button>
                    <SnoozeButton note={note} off={busy} actions={actions} />
                    <button
                        type="button"
                        className="sw-btn is-ghost"
                        aria-disabled={busy}
                        onClick={act(() => actions.dismiss(note.id))}>
                        Dismiss
                    </button>
                </div>
            )}
        </>
    );
}

/** Change's and No, because…'s small box: ⏎ sends, Esc puts it away. */
function AnswerBox({
    box,
    busy,
    onSend,
    onClose,
}: {
    box: NoteBox;
    busy: boolean;
    onSend(text: string): void;
    onClose(): void;
}): JSX.Element {
    const [text, setText] = useState('');
    const label = box === 'change' ? 'What to change' : 'No, because…';
    const send = (): void => {
        if (busy) return;
        if (box === 'change' && !text.trim()) return;
        onSend(text);
    };
    return (
        <div className="wb-box">
            <label>
                <span>{label}</span>
                <input
                    type="text"
                    value={text}
                    autoFocus
                    placeholder={box === 'change' ? 'Shorter, and mention the release date' : 'Why not, so it learns'}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            send();
                        } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            onClose();
                        }
                    }}
                />
            </label>
            <div className="wb-actions">
                <button type="button" className="sw-btn is-primary" aria-disabled={busy} onClick={send}>
                    {box === 'change' ? 'Send the change' : 'Drop it'}
                </button>
                <button type="button" className="sw-btn is-ghost" onClick={onClose}>
                    Cancel
                </button>
            </div>
        </div>
    );
}
