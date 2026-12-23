/**
 * A note on the board (#573): the worker's figure, name and job, the title
 * (which opens the worker's session, when the note has one), the detail, and
 * its answers.
 *
 * - Prepared: Yes (as its job says it: Post review, Send reply…), Change
 *   (a small box: what to change), No, because… (a box with the reason),
 *   Take over and Dismiss (put away unanswered). An archive suggestion has
 *   no Change: there is nothing to redraft.
 * - Needs you: Open (its session) · Take over · Dismiss.
 * - A review story: Open its page, Land it on the user's own PR, Prepare it
 *   when it is not, Dismiss (`StoryNoteBody`).
 * - A memory tidy-up: only its memory change, answered by Keep, Edit or Only
 *   this once.
 *
 * A memory change on any note shows under it. A job whose draft says more
 * than its detail line shows it under the detail (`DraftPreview`: Paz's
 * plan); a Correspondent's note shows the reply it sends, and the Reviewer's
 * its review. What the hires said to each other to make it folds open under it.
 */
import {useState} from 'react';
import {canChange, noteActions, noteYesLabel} from '../../../domain/workforce/board';
import {jobSpec} from '../../../domain/workforce/catalogue';
import {huddleMembers, namesOf} from '../../../domain/workforce/huddle';
import {isRunnerProposal} from '../../../domain/workforce/runner';
import {asReplyDraft} from '../../../domain/workforce/correspondent';
import {PatchFigure} from '../office/PatchFigure';
import {MemoryDiffBlock} from './MemoryDiffBlock';
import {ReviewDraftPreview} from './ReviewDraftPreview';
import {isReviewDraft} from '../../../domain/workforce/reviewer';
import {SecretaryDraft} from './SecretaryDraft';
import {isStoryNote} from '../../../domain/workforce/review-story';
import {StoryNoteBody} from './StoryNoteBody';
import type {JSX} from 'react';
import type {NewJob} from '../../../domain/workforce/catalogue';
import type {Note} from '../../../domain/workforce/notes';
import type {MemoryDiffActions} from './MemoryDiffBlock';
import type {StoryNoteActions} from './StoryNoteBody';

export type NoteBox = 'change' | 'no';

export interface NoteCardActions extends MemoryDiffActions, StoryNoteActions {
    select(noteId: string): void;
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
    selected: boolean;
    box: NoteBox | null;
    /** What Land it asks first on a review story; null while it does not. */
    question: string | null;
    busy: boolean;
    actions: NoteCardActions;
}

export function NoteCard({note, selected, box, question, busy, actions}: NoteCardProps): JSX.Element {
    const spec = jobSpec(note.worker);
    const kind = noteActions(note);
    const act = (run: () => void) => () => {
        if (!busy) run();
    };
    return (
        <article
            className={'wb-note' + (selected ? ' is-selected' : '') + (kind === 'needs-you' ? ' is-needs-you' : '')}
            data-note-id={note.id}
            aria-label={note.title}
            aria-current={selected || undefined}
            aria-busy={busy || undefined}
            onMouseDown={() => actions.select(note.id)}>
            <header className="wb-note-who">
                <PatchFigure kind={note.worker} size={34} shadow={false} />
                <span className="wb-note-name">
                    <span>{spec.name}</span>
                    <span>{spec.title}</span>
                </span>
                {kind === 'needs-you' && <span className="wb-pill is-needs-you">Needs you</span>}
                {note.redrafting && <span className="wb-pill">{kind === 'story' ? 'Preparing…' : 'Redrafting…'}</span>}
            </header>
            {isStoryNote(note.draft) ? (
                <StoryNoteBody note={note} story={note.draft} question={question} busy={busy} actions={actions} />
            ) : note.sessionId ? (
                <button type="button" className="wb-note-title is-link" onClick={() => actions.open(note.sessionId!)}>
                    {note.title}
                </button>
            ) : (
                <h3 className="wb-note-title">{note.title}</h3>
            )}
            {kind !== 'story' && note.detail && <p className="wb-note-detail">{note.detail}</p>}
            {kind === 'prepared' && <DraftPreview note={note} />}
            {note.worker === 'correspondent' && <ReplyPreview draft={note.draft} />}
            {note.worker === 'reviewer' && isReviewDraft(note.draft) && <ReviewDraftPreview draft={note.draft} />}
            {note.worker === 'secretary' && <SecretaryDraft draft={note.draft} />}

            {note.huddle && <TalkedThrough note={note} />}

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
                            aria-expanded={box === 'change'}
                            aria-disabled={busy}
                            onClick={act(() => actions.openBox(note.id, box === 'change' ? null : 'change'))}>
                            Change
                        </button>
                    )}
                    <button
                        type="button"
                        className="sw-btn"
                        aria-expanded={box === 'no'}
                        aria-disabled={busy}
                        onClick={act(() => actions.openBox(note.id, box === 'no' ? null : 'no'))}>
                        No, because…
                    </button>
                    <button
                        type="button"
                        className="sw-btn is-ghost"
                        aria-disabled={busy}
                        onClick={act(() => actions.takeOver(note.id))}>
                        Take over
                    </button>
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
                    <button
                        type="button"
                        className="sw-btn is-ghost"
                        aria-disabled={busy}
                        onClick={act(() => actions.dismiss(note.id))}>
                        Dismiss
                    </button>
                </div>
            )}

            {box && (
                <AnswerBox
                    key={box}
                    box={box}
                    busy={busy}
                    onSend={(text) => (box === 'change' ? actions.change(note.id, text) : actions.no(note.id, text))}
                    onClose={() => actions.openBox(note.id, null)}
                />
            )}

            {note.memoryDiff && (
                <MemoryDiffBlock note={note} memoryDiff={note.memoryDiff} busy={busy} actions={actions} />
            )}
        </article>
    );
}

/** A job's draft, when the card shows more of it than the detail line: Paz's plan. */
function DraftPreview({note}: {note: Note}): JSX.Element | null {
    if (note.worker === 'runner' && isRunnerProposal(note.draft) && note.draft.plan.length > 0) {
        return (
            <ol className="wb-note-plan" aria-label="The plan">
                {note.draft.plan.map((step, i) => (
                    <li key={i}>{step}</li>
                ))}
            </ol>
        );
    }
    return null;
}

/** The Correspondent's reply, word for word as Yes sends it (#576). */
function ReplyPreview({draft}: {draft: unknown}): JSX.Element | null {
    const reply = asReplyDraft(draft);
    if (!reply) return null;
    return (
        <blockquote className="wb-note-reply" aria-label="Reply">
            {reply.text}
        </blockquote>
    );
}

/** The talk between hires that led to the note: who was in it, and on a click what they said. */
function TalkedThrough({note}: {note: Note}): JSX.Element {
    const lines = note.huddle ?? [];
    const others = huddleMembers({lead: note.worker as NewJob, lines}).filter((job) => job !== note.worker);
    return (
        <details className="wb-note-talk">
            <summary>Talked it through with {namesOf(others)}</summary>
            <ol>
                {lines.map((line, i) => (
                    <li key={i}>
                        <b>
                            {jobSpec(line.from).name} to {jobSpec(line.to).name}
                        </b>
                        <span>{line.text}</span>
                    </li>
                ))}
            </ol>
        </details>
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
