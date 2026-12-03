/**
 * `window.headsUp`, set by the Touch ID panel pop-up's own preload. Only
 * the panel's bundle reads it.
 */
import type {HeadsUpApi} from '../../ipc/heads-up-api';

declare global {
    interface Window {
        headsUp: HeadsUpApi;
        switchboardE2E?: true;
    }
}

export {};
