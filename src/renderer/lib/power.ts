/**
 * Whether the Mac draws from its battery, as main last said.
 *
 * Mains until told otherwise: a renderer that never hears (a test page, a
 * main that cannot tell) keeps its polls at today's pace. Likewise for a
 * workforce break (#570), which the `workforce` view says.
 */

export interface PowerFollower {
    onBattery(): boolean;
    /** The workforce is on a break (#570): the renderer's GitHub polls stop. Absent, never. */
    onBreak?(): boolean;
    /** Hear every switch; answers the unsubscribe. */
    subscribe(listener: () => void): () => void;
}

let onBattery = false;
let onBreak = false;
const listeners = new Set<() => void>();

export const rendererPower: PowerFollower = {
    onBattery: () => onBattery,
    onBreak: () => onBreak,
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

/** The workforce went on a break (true) or came back (false), as its view says. */
export function setOnBreak(value: boolean): void {
    if (value === onBreak) return;
    onBreak = value;
    for (const listener of [...listeners]) listener();
}
