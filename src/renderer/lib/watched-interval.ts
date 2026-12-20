/**
 * The renderer's GitHub polls, paced like main's (`poll-pace`).
 *
 * On mains power a watched interval ticks at its own pace whether or not
 * anybody looks. On battery it keeps that pace while the window is shown and
 * in focus — the same rule the looping animations pause on (`motion/loops`) —
 * and slows to five times it while the window is not; it never stops.
 *
 * Coming back to the window brings it up to date: a tick that is due by the
 * faster pace runs at once, and otherwise a tick runs anyway when the last one
 * is at least `ATTENTION_MIN_GAP_MS` old, so ⌘-tabbing does not spend the
 * GraphQL budget. Each tick is measured from the one before.
 *
 * On a workforce break (#570) it does not tick at all, attention included;
 * when the break ends a tick that is due runs at once.
 */
import {ATTENTION_MIN_GAP_MS, pollInterval} from '../../domain/power/poll-pace';
import {rendererPower} from './power';
import type {PowerFollower} from './power';
import type {LoopDocument, LoopWindow} from './motion/loops';

export type WatchedDocument = Pick<LoopDocument, 'hidden' | 'hasFocus' | 'addEventListener' | 'removeEventListener'>;

/** Whether the window is on screen and in focus. */
export function isWatched(doc: Pick<LoopDocument, 'hidden' | 'hasFocus'> = document): boolean {
    return !doc.hidden && doc.hasFocus();
}

/** Run `tick` every `ms`, paced by power and attention. Answers the stop. */
export function setWatchedInterval(
    tick: () => void,
    ms: number,
    win: LoopWindow = window,
    doc: WatchedDocument = document,
    power: PowerFollower = rendererPower,
): () => void {
    let lastRun = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let watched = isWatched(doc);
    let stopped = false;

    const schedule = (): void => {
        if (timer) clearTimeout(timer);
        timer = null;
        if (stopped || power.onBreak?.()) return;
        const due = lastRun + pollInterval(ms, {onBattery: power.onBattery(), watched}) - Date.now();
        if (due <= 0) {
            run();
            return;
        }
        timer = setTimeout(() => {
            timer = null;
            run();
        }, due);
    };
    // Scheduled before the tick, so a tick that stops the interval stays stopped.
    const run = (): void => {
        lastRun = Date.now();
        schedule();
        tick();
    };
    const changed = (): void => {
        const before = watched;
        watched = isWatched(doc);
        if (watched && !before && !power.onBreak?.() && Date.now() - lastRun >= ATTENTION_MIN_GAP_MS) run();
        else schedule();
    };

    schedule();
    win.addEventListener('focus', changed);
    win.addEventListener('blur', changed);
    doc.addEventListener('visibilitychange', changed);
    const unsubscribe = power.subscribe(changed);
    return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        timer = null;
        win.removeEventListener('focus', changed);
        win.removeEventListener('blur', changed);
        doc.removeEventListener('visibilitychange', changed);
        unsubscribe();
    };
}
