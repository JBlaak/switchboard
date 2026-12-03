/**
 * The ports of the Touch ID panel (`domain/onepassword/touch-id.ts`): the
 * process table it reads, the finder of 1Password's dialog, and the panel it
 * draws on. Behind interfaces so the watch can be tested without `ps`,
 * AppKit or Electron.
 */
import type {Process, Rect, TouchIdRow} from '../../domain/onepassword/touch-id';

export interface ProcessTable {
    /** Every running process this user may see. Rejects when the Mac can't say. */
    list(): Promise<Process[]>;
}

export interface OnePasswordDialogFinder {
    /**
     * Start looking at the on-screen window list for 1Password's approval
     * dialog. `changed` gets its bounds once they hold still, again when they
     * move, and null when it goes. Starting again while looking does nothing.
     */
    start(changed: (dialog: Rect | null) => void): void;
    stop(): void;
}

export interface TouchIdPanel {
    /**
     * Show these rows, newest first, beside the dialog (or at the top of the
     * screen without one). An empty list hides the panel.
     */
    show(rows: TouchIdRow[], dialog: Rect | null): void;
}
