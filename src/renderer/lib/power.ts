/**
 * Whether the Mac draws from its battery, as main last said.
 *
 * Mains until told otherwise: a renderer that never hears (a test page, a
 * main that cannot tell) keeps its polls at today's pace.
 */

export interface PowerFollower {
    onBattery(): boolean;
    /** Hear every switch; answers the unsubscribe. */
    subscribe(listener: () => void): () => void;
}

let onBattery = false;
const listeners = new Set<() => void>();

export const rendererPower: PowerFollower = {
    onBattery: () => onBattery,
    subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    },
};

/** Main said: on battery (true) or on mains power (false). */
export function setOnBattery(value: boolean): void {
    if (value === onBattery) return;
    onBattery = value;
    for (const listener of [...listeners]) listener();
}
