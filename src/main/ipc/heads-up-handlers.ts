/**
 * The Touch ID panel's messages: its measured height and the close button's
 * hover go to the window, the close button's click to the watch.
 */
import {SEND} from '../../ipc/channels';
import type {Container} from '../composition-root';
import type {IpcRegistrar} from './support/registrar';

export function registerHeadsUpHandlers(ipc: IpcRegistrar, app: Container): void {
    ipc.on(SEND.headsUpReady, () => app.headsUpWindow()?.resend());
    ipc.on(SEND.headsUpSize, (height: unknown) => {
        if (typeof height === 'number' && Number.isFinite(height)) app.headsUpWindow()?.resize(height);
    });
    ipc.on(SEND.headsUpClickable, (clickable: unknown) => app.headsUpWindow()?.setClickable(clickable === true));
    ipc.on(SEND.headsUpClose, () => app.touchIdWatch.close());
}
