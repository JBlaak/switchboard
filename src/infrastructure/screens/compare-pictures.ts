/** Whether two PNG files look different. Slow for a long page, so it runs on a worker (`workers/compare-pictures`). */
import fs from 'node:fs';
import pixelmatch from 'pixelmatch';
import {decodePng} from './support/png';

/** Fewer changed pixels than this is a blinking caret or a tick of a clock, not a change. */
const MIN_CHANGED_PIXELS = 40;

export function picturesDiffer(before: string, after: string): boolean {
    const [a, b] = [before, after].map((file) => fs.readFileSync(file));
    if (a!.equals(b!)) return false;
    const [left, right] = [decodePng(a!), decodePng(b!)];
    if (left.width !== right.width || left.height !== right.height) return true;
    return (
        pixelmatch(left.data, right.data, undefined, left.width, left.height, {threshold: 0.1}) >= MIN_CHANGED_PIXELS
    );
}
