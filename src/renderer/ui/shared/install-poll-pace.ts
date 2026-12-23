/**
 * The renderer's half of the polls' pace (`poll-pace`).
 *
 * Follows main's power source, which the renderer's own GitHub polls pace by
 * (`watched-interval`), and the workforce's break (#570), which stops them;
 * and tells main what the main area shows each time it
 * changes — a screen opened, a session switched to — so main refreshes the
 * polls behind it, and knows what to refresh when the window gets focus.
 */
import {dispatch, onEvent, store} from '../../state/app-store';
import {sameScreen} from '../../../domain/power/poll-pace';
import {setOnBattery, setOnBreak} from '../../lib/power';
import {onScreenOf} from '../../state/on-screen';
import type {RendererState} from '../../state/root';

export function installPollPace(): void {
    onEvent('powerChanged', ({onBattery}) => setOnBattery(onBattery));
    void window.api
        .powerOnBattery()
        .then((onBattery) => dispatch({type: 'powerChanged', onBattery}))
        .catch(() => {
            // Main says so on its next switch.
        });

    // A vacation stops only the hires' polls, which are main's: these are the user's own.
    const pollsStopped = ({workforce}: RendererState): boolean =>
        workforce.view.break.on && workforce.view.break.reason !== 'vacation';
    setOnBreak(pollsStopped(store.getState()));
    store.subscribe((state) => setOnBreak(pollsStopped(state)));

    let shown = onScreenOf(store.getState().mainArea.route);
    window.api.screenShown(shown);
    store.subscribe((state) => {
        const next = onScreenOf(state.mainArea.route);
        if (sameScreen(next, shown)) return;
        shown = next;
        window.api.screenShown(next);
    });
}
