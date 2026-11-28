/**
 * The renderer's half of the polls' pace (`poll-pace`).
 *
 * Follows main's power source, which the renderer's own GitHub polls pace by
 * (`watched-interval`), and tells main what the main area shows each time it
 * changes — a screen opened, a session switched to — so main refreshes the
 * polls behind it, and knows what to refresh when the window gets focus.
 */
import {dispatch, onEvent, store} from '../../state/app-store';
import {sameScreen} from '../../../domain/power/poll-pace';
import {setOnBattery} from '../../lib/power';
import {onScreenOf} from '../../state/on-screen';

export function installPollPace(): void {
    onEvent('powerChanged', ({onBattery}) => setOnBattery(onBattery));
    void window.api
        .powerOnBattery()
        .then((onBattery) => dispatch({type: 'powerChanged', onBattery}))
        .catch(() => {
            // Main says so on its next switch.
        });

    let shown = onScreenOf(store.getState().mainArea.route);
    window.api.screenShown(shown);
    store.subscribe((state) => {
        const next = onScreenOf(state.mainArea.route);
        if (sameScreen(next, shown)) return;
        shown = next;
        window.api.screenShown(next);
    });
}
