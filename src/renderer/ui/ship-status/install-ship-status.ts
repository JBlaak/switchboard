/**
 * The Ship status page's work outside React: its project's ship status asked
 * for as the page comes on screen and every 60 s while it stays there.
 * Nothing is asked while it is not. The panel is the project page's, swapped
 * in by the main area's route (`ui/main-area/install-main-area`).
 */
import {store} from '../../state/app-store';
import {projectShip} from '../../state/main-area-slice';
import {setWatchedInterval} from '../../lib/watched-interval';
import {loadShipStatus} from './actions';

/** How often the open page asks again. */
export const SHIP_POLL_MS = 60_000;

/** Start following the route. Answers a teardown. */
export function installShipStatus(): () => void {
    let polling: string | null = null;
    let stopPoll: (() => void) | null = null;

    const unsubscribe = store.subscribe((state, previous) => {
        if (state.mainArea === previous.mainArea) return;
        const projectPath = projectShip(state.mainArea);
        if (projectPath === polling) return;
        polling = projectPath;
        stopPoll?.();
        stopPoll = null;
        if (!projectPath) return;
        void loadShipStatus(projectPath);
        stopPoll = setWatchedInterval(() => void loadShipStatus(projectPath), SHIP_POLL_MS);
    });

    return () => {
        stopPoll?.();
        unsubscribe();
    };
}
