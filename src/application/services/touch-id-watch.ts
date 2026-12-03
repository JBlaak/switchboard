/**
 * Finds the processes waiting on 1Password's Touch ID and tells the panel
 * which session asks and why (`domain/onepassword/touch-id.ts`). It only
 * informs: it never holds a command, and changes no session.
 *
 * Every 700 ms it reads the process table. A waiting `op` gets a row, a
 * session's or not; a session's `ssh` gets one only once 1Password's dialog
 * has come up within half a minute of the `ssh` starting. The dialog finder
 * runs only while something may be waiting, and a new row waits for the
 * dialog (a few seconds at most) so the panel comes up beside it, not first
 * at the top of the screen.
 */
import {
    DIALOG_WAIT_MS,
    GRACE_READS,
    MOST_ROWS,
    PanelDismissal,
    rowReason,
    runsBelow,
    sessionLabel,
    shownCommand,
    SSH_DIALOG_WINDOW_MS,
    TOUCH_ID_POLL_MS,
    touchIdNeed,
    type Process,
    type Rect,
    type TouchIdNeed,
    type TouchIdRow,
} from '../../domain/onepassword/touch-id';
import type {BashCall} from '../../domain/onepassword/bash-calls';
import type {Clock, TimerHandle, Timers} from '../ports/clock';
import type {Logger} from '../ports/logger';
import type {OnePasswordDialogFinder, ProcessTable, TouchIdPanel} from '../ports/touch-id';

/** A session as the watch sees it: its terminal's process and what names it. */
export interface WatchedSession {
    key: string;
    pid: number | undefined;
    projectPath: string;
    name: string | null;
}

export interface TouchIdWatchDeps {
    processes: ProcessTable;
    dialogs: OnePasswordDialogFinder;
    panel: TouchIdPanel;
    clock: Clock;
    timers: Timers;
    /** The running sessions, as they are now. */
    sessions: () => readonly WatchedSession[];
    /** The Bash call a session has running that probably runs this process. */
    running: (sessionKey: string, processCommand: string) => BashCall | undefined;
    log: Logger;
}

/** A process the table showed, and since when. */
interface Seen {
    need: TouchIdNeed;
    command: string;
    reads: number;
    /** Which was seen first, to put the newest first. */
    order: number;
    firstSeen: number;
    /** When it counted as waiting. */
    waitingSince: number | null;
}

interface Waiting {
    process: Process;
    seen: Seen;
    session: WatchedSession | undefined;
}

export class TouchIdWatch {
    private readonly seen = new Map<number, Seen>();
    private sights = 0;
    private waiting: Waiting[] = [];
    private dialog: Rect | null = null;
    private dialogSince: number | null = null;
    private looking = false;
    private readonly dismissal = new PanelDismissal();
    private shown: TouchIdRow[] = [];
    private shownKey = '[]';
    private timer: TimerHandle | null = null;
    private running = false;

    constructor(private readonly deps: TouchIdWatchDeps) {}

    public start(): void {
        if (this.running) return;
        this.running = true;
        void this.poll();
    }

    public stop(): void {
        this.running = false;
        this.deps.timers.clearTimeout(this.timer);
        this.timer = null;
        this.stopLooking();
        this.waiting = [];
        this.publish();
    }

    /** The close button: hides the rows on show; their requests keep waiting. */
    public close(): void {
        this.deps.log.info(`[touch-id] panel closed for ${this.shown.length} waiting request(s)`);
        this.dismissal.dismiss(this.shown);
        this.publish();
    }

    /** One read of the process table; exposed for tests, which drive it by hand. */
    public async poll(): Promise<void> {
        try {
            const processes = await this.deps.processes.list();
            if (!this.running) return;
            this.read(processes);
            this.publish();
        } catch (error) {
            this.deps.log.warn(`[touch-id] could not read the processes: ${(error as Error).message}`);
        }
        if (!this.running) return;
        this.timer = this.deps.timers.setTimeout(() => void this.poll(), TOUCH_ID_POLL_MS);
    }

    private read(processes: readonly Process[]): void {
        const now = this.deps.clock.now();
        const before = new Map(this.seen);
        this.seen.clear();
        const candidates: Process[] = [];
        for (const process of processes) {
            const need = touchIdNeed(process.command);
            if (!need) continue;
            const was = before.get(process.pid);
            const same = was && was.command === process.command ? was : undefined;
            const reads = (same?.reads ?? 0) + 1;
            this.seen.set(process.pid, {
                need,
                command: process.command,
                reads,
                order: same?.order ?? this.sights++,
                firstSeen: same?.firstSeen ?? now,
                waitingSince: same?.waitingSince ?? (reads >= GRACE_READS ? now : null),
            });
            if (reads >= GRACE_READS) candidates.push(process);
        }
        if (candidates.length === 0) {
            this.waiting = [];
            this.stopLooking();
            return;
        }
        const parents = new Map(processes.map(({pid, parent}) => [pid, parent]));
        const sessions = this.deps.sessions();
        this.waiting = candidates
            .map((process) => ({
                process,
                seen: this.seen.get(process.pid)!,
                session: sessions.find(
                    (session) => session.pid !== undefined && runsBelow(process.pid, session.pid, parents),
                ),
            }))
            // An `ssh` that no session runs is the user's own, and may be connected for hours.
            .filter((entry) => entry.seen.need === 'secret' || entry.session !== undefined)
            .sort((a, b) => b.seen.order - a.seen.order);
        if (this.waiting.some((entry) => this.mayWait(entry, now))) this.startLooking();
        else this.stopLooking();
    }

    /** Whether it may still be waiting on a dialog: any `op`, and an `ssh` young enough or whose dialog is up. */
    private mayWait(entry: Waiting, now: number): boolean {
        if (entry.seen.need === 'secret') return true;
        return now - entry.seen.firstSeen <= SSH_DIALOG_WINDOW_MS || this.dialogIsFor(entry.seen);
    }

    /** An `ssh` waits on the dialog when the dialog came up after it started, within the window. */
    private dialogIsFor(seen: Seen): boolean {
        if (this.dialogSince === null) return false;
        const after = this.dialogSince - seen.firstSeen;
        return after >= -TOUCH_ID_POLL_MS && after <= SSH_DIALOG_WINDOW_MS;
    }

    private startLooking(): void {
        if (this.looking) return;
        this.looking = true;
        this.deps.dialogs.start((dialog) => {
            if (!this.looking) return;
            if (dialog && !this.dialog) this.dialogSince = this.deps.clock.now();
            if (!dialog) this.dialogSince = null;
            this.dialog = dialog;
            this.publish();
        });
    }

    private stopLooking(): void {
        if (!this.looking) return;
        this.looking = false;
        this.deps.dialogs.stop();
        this.dialog = null;
        this.dialogSince = null;
    }

    /** The rows ready to show: an `op` once its dialog is up or it has waited long enough; an `ssh` with its dialog. */
    private rows(): TouchIdRow[] {
        const now = this.deps.clock.now();
        const ready = this.waiting.filter(({seen}) =>
            seen.need === 'ssh'
                ? this.dialogIsFor(seen)
                : this.dialog !== null || now - (seen.waitingSince ?? now) >= DIALOG_WAIT_MS,
        );
        return ready.slice(0, MOST_ROWS).map(({process, seen, session}) => {
            const command = shownCommand(process.command);
            if (!session) return {need: seen.need, session: null, command};
            return {
                need: seen.need,
                session: sessionLabel(session.projectPath, session.name),
                command,
                ...rowReason(this.deps.running(session.key, process.command)),
            };
        });
    }

    private publish(): void {
        const rows = this.dismissal.visible(this.rows());
        const dialog = rows.length > 0 ? this.dialog : null;
        const key = JSON.stringify({rows, dialog});
        if (key === this.shownKey) return;
        if (this.shown.length === 0 && rows.length > 0) {
            this.deps.log.info(
                `[touch-id] ${rows.length} request(s) waiting on 1Password${dialog ? '' : ', no dialog found'}`,
            );
        }
        this.shownKey = key;
        this.shown = rows;
        this.deps.panel.show(rows, dialog);
    }
}
