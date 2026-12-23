/**
 * Snooze on the open note: the session list's own menu, with the same times,
 * and Wake once the note is snoozed. The board's S presses it (`pressSnooze`).
 */
import {useCallback, useRef, useState} from 'react';
import {isSnoozed} from '../../../domain/session/snooze';
import {SnoozeMenu, snoozeTime} from '../session-list/SnoozeMenu';
import type {JSX} from 'react';
import type {Note} from '../../../domain/workforce/notes';

export interface SnoozeActions {
    /** Snooze until a time, or wake (null). */
    snooze(noteId: string, until: Date | null): void;
}

/** "Snoozed until Wed 08:00", or null for a note that is not. */
export function snoozedLabel(note: Note): string | null {
    if (!isSnoozed(note.snoozedUntil, Date.now())) return null;
    return `Snoozed until ${snoozeTime(new Date(note.snoozedUntil!), new Date())}`;
}

export function SnoozeButton({note, off, actions}: {note: Note; off: boolean; actions: SnoozeActions}): JSX.Element {
    const button = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    // Back to the button, so the board's keys go on working.
    const close = useCallback(() => {
        setOpen(false);
        button.current?.focus({preventScroll: true});
    }, []);
    const label = snoozedLabel(note);
    return (
        <>
            <button
                ref={button}
                type="button"
                className="sw-btn is-ghost"
                data-snooze-note={note.id}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-disabled={off}
                onClick={() => {
                    if (!off) setOpen(!open);
                }}>
                {label ?? 'Snooze'}
            </button>
            {open && button.current && (
                <SnoozeMenu
                    anchor={button.current}
                    snoozedUntil={label ? note.snoozedUntil! : null}
                    onClose={close}
                    onPick={(until) => {
                        close();
                        actions.snooze(note.id, until);
                    }}
                />
            )}
        </>
    );
}

/** S on the board: press the open note's Snooze, when it shows. */
export function pressSnooze(board: HTMLElement | null, noteId: string): void {
    board?.querySelector<HTMLButtonElement>(`[data-snooze-note="${CSS.escape(noteId)}"]`)?.click();
}
