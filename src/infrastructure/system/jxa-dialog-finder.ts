/**
 * Finds 1Password's approval dialog in the on-screen window list, with a
 * JavaScript for Automation loop under `osascript`: CoreGraphics'
 * `CGWindowListCopyWindowInfo`, reading only each window's owner, layer and
 * bounds. Never a title, so it needs no Screen Recording permission, and no
 * native helper of our own.
 *
 * The loop runs only while the Touch ID watch looks (something may be waiting
 * on 1Password), prints 1Password's floating windows whenever they change,
 * and dies with Switchboard: its next write to a closed pipe ends it.
 */
import {spawn, type ChildProcess} from 'node:child_process';
import {approvalDialog, DialogSettling, type ListedWindow, type Rect} from '../../domain/onepassword/touch-id';
import type {OnePasswordDialogFinder} from '../../application/ports/touch-id';
import type {Logger} from '../../application/ports/logger';

/** How often the loop looks, in seconds. */
const LOOK_SECONDS = 0.08;

const SCRIPT = `
ObjC.import('CoreGraphics');
ObjC.import('Foundation');
const out = $.NSFileHandle.fileHandleWithStandardOutput;
let last = null;
for (;;) {
    const list = ObjC.deepUnwrap(ObjC.castRefToObject(
        $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))) || [];
    const windows = list
        .filter((w) => /^1Password/.test(w.kCGWindowOwnerName || '') && w.kCGWindowLayer > 0)
        .map((w) => ({owner: w.kCGWindowOwnerName, layer: w.kCGWindowLayer,
            bounds: {x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, width: w.kCGWindowBounds.Width, height: w.kCGWindowBounds.Height}}));
    const line = JSON.stringify(windows);
    if (line !== last) {
        out.writeData($(line + '\\n').dataUsingEncoding($.NSUTF8StringEncoding));
        last = line;
    }
    delay(${LOOK_SECONDS});
}
`;

export class JxaDialogFinder implements OnePasswordDialogFinder {
    private child: ChildProcess | null = null;

    constructor(private readonly log: Logger) {}

    public start(changed: (dialog: Rect | null) => void): void {
        if (this.child) return;
        const settling = new DialogSettling();
        let reported: string | null = 'null';
        const report = (dialog: Rect | null): void => {
            const key = JSON.stringify(dialog);
            if (key === reported) return;
            reported = key;
            changed(dialog);
        };
        const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT], {
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        this.child = child;
        let buffered = '';
        // The loop prints only on a change, so settling counts looks on a timer of its own.
        let latest: Rect | null = null;
        const tick = setInterval(() => {
            const still = settling.observe(latest);
            if (latest === null) report(null);
            else if (still) report(still);
        }, LOOK_SECONDS * 1000);
        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', (chunk: string) => {
            buffered += chunk;
            let newline = buffered.indexOf('\n');
            while (newline >= 0) {
                const line = buffered.slice(0, newline);
                buffered = buffered.slice(newline + 1);
                newline = buffered.indexOf('\n');
                try {
                    latest = approvalDialog(JSON.parse(line) as ListedWindow[]);
                } catch {
                    // A line we cannot read changes nothing.
                }
            }
        });
        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (text: string) => this.log.warn(`[touch-id] dialog finder: ${text.trim()}`));
        child.on('exit', () => {
            clearInterval(tick);
            if (this.child === child) {
                this.child = null;
                report(null);
            }
        });
        child.on('error', (error) => this.log.warn(`[touch-id] dialog finder did not start: ${error.message}`));
    }

    public stop(): void {
        const child = this.child;
        this.child = null;
        child?.kill();
    }
}
