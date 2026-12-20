/**
 * A worker's proposed memory change on a note (#571, #573): "Patricia will
 * remember", why (from your No, because…, a Change, a Take over, or a
 * tidy-up) and in which file, the unified diff, and Keep · Edit · Only this
 * once. Edit turns the diff into a text box; Keep this keeps the edited one.
 */
import {useState} from 'react';
import {diffRows, memoryCause} from '../../../domain/workforce/board';
import {jobSpec} from '../../../domain/workforce/catalogue';
import type {JSX} from 'react';
import type {MemoryDiff, Note} from '../../../domain/workforce/notes';

export interface MemoryDiffActions {
    keep(noteId: string): void;
    edit(noteId: string, diff: string): void;
    once(noteId: string): void;
}

export function MemoryDiffBlock({
    note,
    memoryDiff,
    busy,
    actions,
}: {
    note: Note;
    memoryDiff: MemoryDiff;
    busy: boolean;
    actions: MemoryDiffActions;
}): JSX.Element {
    const [editing, setEditing] = useState<string | null>(null);
    const name = jobSpec(note.worker).name;
    return (
        <section className="wb-memory" aria-label={`${name} will remember`}>
            <div className="wb-memory-head">
                <strong>{name} will remember</strong>
                <span>
                    {memoryCause(note)} · {memoryDiff.file}
                </span>
            </div>
            {editing === null ? (
                <pre className="wb-diff" aria-label="Memory change">
                    {diffRows(memoryDiff.diff).map((row, i) => (
                        <span key={i} className={`wb-diff-line is-${row.tone}`}>
                            {row.text || ' '}
                        </span>
                    ))}
                </pre>
            ) : (
                <textarea
                    className="wb-diff-edit"
                    aria-label="Edit the memory change"
                    value={editing}
                    rows={Math.min(12, Math.max(3, editing.split('\n').length))}
                    spellCheck={false}
                    autoFocus
                    onChange={(e) => setEditing(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditing(null);
                        }
                    }}
                />
            )}
            <div className="wb-actions">
                {editing === null ? (
                    <>
                        <button
                            type="button"
                            className="sw-btn is-primary"
                            aria-disabled={busy}
                            onClick={() => !busy && actions.keep(note.id)}>
                            Keep
                        </button>
                        <button
                            type="button"
                            className="sw-btn"
                            aria-disabled={busy}
                            onClick={() => !busy && setEditing(memoryDiff.diff)}>
                            Edit
                        </button>
                        <button
                            type="button"
                            className="sw-btn"
                            aria-disabled={busy}
                            onClick={() => !busy && actions.once(note.id)}>
                            Only this once
                        </button>
                    </>
                ) : (
                    <>
                        <button
                            type="button"
                            className="sw-btn is-primary"
                            aria-disabled={busy}
                            onClick={() => !busy && actions.edit(note.id, editing)}>
                            Keep this
                        </button>
                        <button type="button" className="sw-btn" onClick={() => setEditing(null)}>
                            Cancel
                        </button>
                    </>
                )}
            </div>
        </section>
    );
}
