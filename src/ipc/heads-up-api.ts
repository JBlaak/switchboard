/**
 * The contract between main and the Touch ID panel
 * (`domain/onepassword/touch-id.ts`).
 *
 * A window of its own with its own preload, like Quick Ask's, so it gets its
 * own global, `window.headsUp`, and can reach nothing else.
 */
import type {Unsubscribe} from './api';
import type {TouchIdRow} from '../domain/onepassword/touch-id';

export type {TouchIdRow};

/** What the panel is told each time its rows change. */
export interface HeadsUpShown {
    /** Newest first; never empty (an empty list hides the window instead). */
    rows: TouchIdRow[];
    /** The system's Reduce motion setting, read as it shows. */
    reduceMotion: boolean;
}

export interface HeadsUpApi {
    /** The page has loaded and listens; main re-sends what is on screen. */
    ready(): void;
    /** The panel's content measured this tall, in points, for main to size and place the window. */
    size(height: number): void;
    /** The pointer is over the close button (true) or left it: only then does the window take clicks. */
    clickable(clickable: boolean): void;
    /** The close button: hide the panel; the requests keep waiting. */
    close(): void;
    onShown(listener: (shown: HeadsUpShown) => void): Unsubscribe;
}
