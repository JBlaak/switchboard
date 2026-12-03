/**
 * The Touch ID panel's window (`domain/onepassword/touch-id.ts`).
 *
 * A non-activating panel over every Space and full-screen app that never
 * takes focus: it is shown inactive, cannot become key, and lets every click
 * through to what is under it (1Password's dialog first of all), except while
 * the pointer is over its close button. It sits just under 1Password's
 * dialog, or at the top of the screen when the dialog was not found, and is as
 * tall as the page measures its rows.
 */
import {BrowserWindow, screen, systemPreferences} from 'electron';
import path from 'node:path';
import {HEADS_UP_EVENT} from '../../ipc/channels';
import {panelFrame, type Rect, type TouchIdRow} from '../../domain/onepassword/touch-id';
import {containNavigation, hiddenForE2e} from './main-window';
import type {TouchIdPanel} from '../../application/ports/touch-id';
import type {HeadsUpShown} from '../../ipc/heads-up-api';

/** The panel's width; its text wraps within it. */
export const HEADS_UP_WIDTH = 480;

export class HeadsUpWindow implements TouchIdPanel {
    private readonly window: BrowserWindow;
    private rows: TouchIdRow[] = [];
    private dialog: Rect | null = null;
    /** The page's last measured height; null until it measured the rows on show. */
    private height: number | null = null;

    constructor(appDir: string) {
        this.window = new BrowserWindow({
            type: 'panel',
            width: HEADS_UP_WIDTH,
            height: 200,
            frame: false,
            transparent: true,
            backgroundColor: '#00000000',
            hasShadow: false,
            resizable: false,
            movable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            focusable: false,
            acceptFirstMouse: true,
            skipTaskbar: true,
            show: false,
            title: 'Touch ID panel',
            webPreferences: {
                preload: path.join(appDir, 'heads-up-preload.js'),
                nodeIntegration: false,
                contextIsolation: true,
                backgroundThrottling: false,
            },
        });
        this.window.setAlwaysOnTop(true, 'pop-up-menu');
        this.window.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: true});
        this.window.setIgnoreMouseEvents(true, {forward: true});
        containNavigation(this.window);
        void this.window.loadFile(path.join(appDir, 'heads-up', 'index.html'));
    }

    /** What is on screen; for the e2e suite. */
    public get current(): TouchIdRow[] {
        return this.rows;
    }

    public show(rows: TouchIdRow[], dialog: Rect | null): void {
        if (this.window.isDestroyed()) return;
        if (rows.length === 0) {
            this.rows = [];
            this.dialog = null;
            this.height = null;
            this.setClickable(false);
            this.window.hide();
            return;
        }
        this.rows = rows;
        this.dialog = dialog;
        this.resend();
        // Moved at once when it is already up; a first show waits for the page to measure its rows.
        if (this.height !== null) this.place();
    }

    /** The page measured its rows: size and place the window, and bring it up. */
    public resize(height: number): void {
        if (this.rows.length === 0 || this.window.isDestroyed()) return;
        this.height = Math.ceil(height);
        this.place();
    }

    /** Clicks reach the window only while the pointer is over its close button. */
    public setClickable(clickable: boolean): void {
        if (this.window.isDestroyed()) return;
        this.window.setIgnoreMouseEvents(!clickable, {forward: true});
    }

    /** Tell the page what is on screen; again when it says it has (re)loaded. */
    public resend(): void {
        if (this.rows.length === 0 || this.window.isDestroyed()) return;
        const shown: HeadsUpShown = {
            rows: this.rows,
            reduceMotion: systemPreferences.getAnimationSettings().prefersReducedMotion,
        };
        this.whenLoaded(() => this.window.webContents.send(HEADS_UP_EVENT.shown, shown));
    }

    private place(): void {
        if (this.height === null) return;
        const display = this.dialog
            ? screen.getDisplayMatching(this.dialog)
            : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        this.window.setBounds(panelFrame({width: HEADS_UP_WIDTH, height: this.height}, this.dialog, display.workArea));
        if (!this.window.isVisible() && !hiddenForE2e()) this.window.showInactive();
    }

    private whenLoaded(run: () => void): void {
        const contents = this.window.webContents;
        if (contents.isLoading()) contents.once('did-finish-load', run);
        else run();
    }
}
