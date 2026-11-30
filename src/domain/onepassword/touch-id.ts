/**
 * The Touch ID panel: Patch, floating just under 1Password's own approval
 * dialog, saying which session asks and why, so the user approves the right
 * request and not a stray one.
 *
 * It only informs. Nothing is held or asked first: the command runs, 1Password
 * asks as it always does, and the panel comes up beside it. It never takes
 * focus and lets every click through but one on its close button, which hides
 * it and nothing else.
 *
 * How a wait is found, after Tern (nhaarman/tern, `approval-watch.ts`): the
 * process table is read every 700 ms.
 *
 * - An `op` still running two reads in a row waits on 1Password; one that
 *   finishes at once never shows. Any `op` counts, a session's or not, so a
 *   Touch ID prompt never comes without a source.
 * - An `ssh` (which git, scp and rsync run beneath them) cannot be told from a
 *   connected one, so it counts only from a session, and only while
 *   1Password's dialog is on screen and came up within half a minute of the
 *   `ssh` starting: the user's SSH agent is 1Password's.
 *
 * A waiting process is traced up its parents to a session's terminal process,
 * and the Bash call the session has running (its hooks, `bash-calls.ts`) says
 * why.
 */
import {cut, masked} from './masked';

/** One running process, as `ps` lists it. */
export interface Process {
    pid: number;
    /** Its parent's pid: 1 (launchd) or 0 for one with none above it. */
    parent: number;
    /** Its full command line: the program and its arguments, separated by spaces. */
    command: string;
}

/** What a waiting process asks 1Password for. */
export type TouchIdNeed = 'secret' | 'ssh';

/** A rectangle in screen points, from the top left of the main display, y down: CoreGraphics' and Electron's both. */
export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** One request the panel shows. */
export interface TouchIdRow {
    need: TouchIdNeed;
    /** `project · session name`, or null for an `op` no session runs. */
    session: string | null;
    /** The program and the arguments that hold no `=`, masked and cut short. */
    command: string;
    /**
     * Why the session runs it: the Bash call's description, "No reason given"
     * for a call without one, or "You ran this command yourself" when no Bash
     * call runs. Undefined for an `op` no session runs.
     */
    reason?: string;
    /** Claude's last sentence, for a call that gave no description. */
    sentence?: string;
}

/** How often the process table is read. */
export const TOUCH_ID_POLL_MS = 700;
/** Reads in a row a process must be seen in before it counts as waiting. */
export const GRACE_READS = 2;
/** The most rows the panel shows: the newest waits; the rest wait their turn. */
export const MOST_ROWS = 4;
/** How long after an `ssh` starts its dialog may still come up and be its. */
export const SSH_DIALOG_WINDOW_MS = 30_000;
/** How long a new row waits for 1Password's dialog before the panel shows at the top of the screen. */
export const DIALOG_WAIT_MS = 3_000;

const LONGEST_COMMAND = 100;
const LONGEST_SESSION = 120;
/** About eight lines: a real description shows in full, a runaway one leaves the Session and Runs lines on screen. */
const LONGEST_REASON = 400;
const LONGEST_SENTENCE = 160;
/** How far up its parents a process is traced, which also ends a loop in a table that changed while it was read. */
const LONGEST_CHAIN = 64;

export const RAN_BY_YOU = 'You ran this command yourself';
export const NO_REASON = 'No reason given';

/**
 * What the process is waiting on 1Password for, by its program, or null.
 * Not `op daemon`, the cache `op` leaves running, which asks for nothing.
 */
export function touchIdNeed(command: string): TouchIdNeed | null {
    const [program = '', subcommand] = command.trim().split(/\s+/);
    const name = program.slice(program.lastIndexOf('/') + 1);
    if (name === 'op') return subcommand === 'daemon' ? null : 'secret';
    if (name === 'ssh') return 'ssh';
    return null;
}

/** Whether `pid` runs below `ancestor`, through any number of parents. */
export function runsBelow(pid: number, ancestor: number, parents: ReadonlyMap<number, number>): boolean {
    let at: number | undefined = pid;
    for (let step = 0; at !== undefined && step < LONGEST_CHAIN; step++) {
        if (at === ancestor) return true;
        at = parents.get(at);
    }
    return false;
}

/** The program's name and only the arguments that hold no `=` (which carry values), masked and cut short. */
export function shownCommand(command: string): string {
    const [program = '', ...args] = command.split(/\s+/).filter((part) => part !== '');
    const name = program.slice(program.lastIndexOf('/') + 1);
    return cut(masked([name, ...args.filter((arg) => !arg.includes('='))].join(' ')), LONGEST_COMMAND);
}

/** Why a session runs the process, from the Bash call it has running. */
export function rowReason(
    call: {description: string | undefined; sentence: string | undefined} | undefined,
): Pick<TouchIdRow, 'reason' | 'sentence'> {
    if (!call) return {reason: RAN_BY_YOU};
    if (call.description !== undefined) return {reason: cut(masked(call.description), LONGEST_REASON)};
    return call.sentence === undefined
        ? {reason: NO_REASON}
        : {reason: NO_REASON, sentence: cut(masked(call.sentence), LONGEST_SENTENCE)};
}

/** A session as a row names it: its project's folder, then its name. */
export function sessionLabel(projectPath: string, name: string | null): string {
    const project = projectPath.replace(/\/+$/, '').split('/').pop() || projectPath;
    return cut(masked(name ? `${project} · ${name}` : project), LONGEST_SESSION);
}

// ── What the panel draws ──

/** One labelled line of a row. */
export interface TouchIdLine {
    kind: 'why' | 'warning' | 'sentence' | 'session' | 'note' | 'command';
    label: string;
    text: string;
}

/**
 * A row's lines, top to bottom: why (with Claude's sentence under it), the
 * session and the command. A row without a session is an `op` nothing in
 * Switchboard runs, so it leads with a warning.
 */
export function rowLines(row: TouchIdRow): TouchIdLine[] {
    if (row.session === null) {
        return [
            {kind: 'warning', label: 'Why', text: 'An op that no Switchboard session runs'},
            {
                kind: 'note',
                label: 'Session',
                text: 'None. From a terminal or a background job; cancel it if you don’t expect it.',
            },
            {kind: 'command', label: 'Runs', text: row.command},
        ];
    }
    const lines: TouchIdLine[] = [{kind: 'why', label: 'Why', text: row.reason ?? NO_REASON}];
    if (row.sentence) lines.push({kind: 'sentence', label: 'Claude said', text: row.sentence});
    lines.push({kind: 'session', label: 'Session', text: row.session});
    lines.push({kind: 'command', label: 'Runs', text: row.command});
    return lines;
}

/** Patch's line on top of the panel, for the newest row, and the count of waiting requests when there are several. */
export function panelHeader(rows: readonly TouchIdRow[]): {line: string; count: string | null} {
    const newest = rows[0];
    return {
        line: newest?.need === 'ssh' ? 'This Touch ID is for your SSH key, for' : 'This Touch ID is for',
        count: rows.length > 1 ? `${rows.length} waiting, newest first` : null,
    };
}

// ── Closing the panel ──

/**
 * The rows the user hid with the close button. Closing hides the panel and
 * nothing else: the request keeps waiting for Touch ID. A closed row stays
 * hidden while it keeps coming, that is while its request waits; a row not on
 * show when the panel was closed brings the panel back with only the rows not
 * closed. A closed row is forgotten once it stops coming, so the same command
 * run again shows. Rows carry no id, so a row is known by what it says; each
 * closed row hides one row that says the same.
 */
export class PanelDismissal {
    private dismissed: string[] = [];

    public dismiss(rows: readonly TouchIdRow[]): void {
        this.dismissed.push(...rows.map((row) => JSON.stringify(row)));
    }

    /** The rows to show; forgets the closed rows the list no longer holds. */
    public visible(rows: readonly TouchIdRow[]): TouchIdRow[] {
        const unmatched = [...this.dismissed];
        const stillWaiting: string[] = [];
        const shown = rows.filter((row) => {
            const index = unmatched.indexOf(JSON.stringify(row));
            if (index < 0) return true;
            stillWaiting.push(...unmatched.splice(index, 1));
            return false;
        });
        this.dismissed = stillWaiting;
        return shown;
    }
}

// ── 1Password's dialog ──

/** One window of the on-screen window list: only its owner, layer and bounds, never its title (that needs Screen Recording). */
export interface ListedWindow {
    owner: string;
    layer: number;
    bounds: Rect;
}

/**
 * 1Password's approval dialog: the frontmost floating window (layer above 0)
 * of 1Password, whose main window (layer 0) may be open too. One still
 * growing in from a speck is passed over.
 */
export function approvalDialog(windows: readonly ListedWindow[]): Rect | null {
    return (
        windows.find(
            (window) =>
                /^1Password/.test(window.owner) &&
                window.layer > 0 &&
                window.bounds.width > 40 &&
                window.bounds.height > 40,
        )?.bounds ?? null
    );
}

/** Waits until the dialog holds still: a macOS dialog grows in, so its first bounds are not its last. */
export class DialogSettling {
    private last: Rect | null = null;
    private repeats = 0;

    /** The dialog's bounds once they have been the same a few looks in a row, else null. */
    public observe(bounds: Rect | null): Rect | null {
        this.repeats = bounds !== null && sameRect(bounds, this.last) ? this.repeats + 1 : 0;
        this.last = bounds;
        return this.repeats >= 2 ? bounds : null;
    }
}

function sameRect(a: Rect, b: Rect | null): boolean {
    return b !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** The space between the panel and the dialog it hangs under. */
const PANEL_GAP = 10;
/** The space between the panel and the edge of the work area. */
const PANEL_MARGIN = 12;

/**
 * Where the panel goes, as big as its content: centred just under the dialog;
 * just above it when there is no room under it; centred at the top of the
 * work area without a dialog. Always inside `area`, the work area of the
 * dialog's display.
 */
export function panelFrame(size: {width: number; height: number}, dialog: Rect | null, area: Rect): Rect {
    const width = Math.min(size.width, area.width - 2 * PANEL_MARGIN);
    const height = Math.min(size.height, area.height - 2 * PANEL_MARGIN);
    const lowest = area.y + area.height - PANEL_MARGIN - height;
    const highest = area.y + PANEL_MARGIN;
    if (!dialog) {
        return {x: Math.round(area.x + (area.width - width) / 2), y: highest, width, height};
    }
    const below = dialog.y + dialog.height + PANEL_GAP;
    const above = dialog.y - PANEL_GAP - height;
    const y = below <= lowest ? below : above >= highest ? above : Math.min(Math.max(below, highest), lowest);
    const x = Math.min(
        Math.max(dialog.x + dialog.width / 2 - width / 2, area.x + PANEL_MARGIN),
        area.x + area.width - PANEL_MARGIN - width,
    );
    return {x: Math.round(x), y: Math.round(y), width, height};
}
