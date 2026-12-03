/**
 * The Touch ID panel's context-isolation bridge: only its own channels, as
 * Quick Ask's preload does.
 */
import {contextBridge, ipcRenderer} from 'electron';
import {HEADS_UP_EVENT, SEND} from '../ipc/channels';
import type {HeadsUpApi, HeadsUpShown} from '../ipc/heads-up-api';

const headsUp: HeadsUpApi = {
    ready: () => ipcRenderer.send(SEND.headsUpReady),
    size: (height) => ipcRenderer.send(SEND.headsUpSize, height),
    clickable: (clickable) => ipcRenderer.send(SEND.headsUpClickable, clickable),
    close: () => ipcRenderer.send(SEND.headsUpClose),
    onShown: (listener) => {
        const wrapper = (_event: unknown, shown: HeadsUpShown): void => listener(shown);
        ipcRenderer.on(HEADS_UP_EVENT.shown, wrapper);
        return () => {
            ipcRenderer.removeListener(HEADS_UP_EVENT.shown, wrapper);
        };
    },
};

contextBridge.exposeInMainWorld('headsUp', headsUp);
if (process.env.SWITCHBOARD_E2E === '1') contextBridge.exposeInMainWorld('switchboardE2E', true);
