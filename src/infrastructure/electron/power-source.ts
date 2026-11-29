/**
 * Whether the Mac draws from its battery, from Electron's power monitor.
 *
 * Only usable once the app is ready, so it is followed from the app's start
 * rather than built with the container.
 */
import {powerMonitor} from 'electron';

/** Tell `listener` now, and on every switch between battery and mains power. */
export function followPowerSource(listener: (onBattery: boolean) => void): void {
    listener(powerMonitor.isOnBatteryPower());
    powerMonitor.on('on-battery', () => listener(true));
    powerMonitor.on('on-ac', () => listener(false));
}
