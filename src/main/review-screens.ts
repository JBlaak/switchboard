/**
 * Before and after pictures for a review story, put together. Free of
 * Electron, so the whole of it can be driven from node against a real
 * project.
 */
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {systemClock} from '../application/ports/clock';
import type {Logger} from '../application/ports/logger';
import {ReviewScreens} from '../application/services/workforce/review-screens';
import {NodeFileSystem} from '../infrastructure/fs/node-file-system';
import {NodeScreenTools} from '../infrastructure/screens/node-screen-tools';
import {systemTimers} from '../infrastructure/system/timers';

export function createReviewScreens(deps: {
    /** `review-screens.json` in the data dir; it need not exist. */
    readonly settingsFile: string;
    /** `review-screenshots` in the data dir, where the review page reads them. */
    readonly picturesDir: string;
    /** The built `workers/compare-pictures.js`. */
    readonly compareWorker: string;
    readonly loginEnv: () => Promise<Record<string, string | undefined>>;
    readonly log: Logger;
}): ReviewScreens {
    // One for each data dir, so a dev instance leaves the real app's run alone.
    const id = createHash('sha256').update(deps.picturesDir).digest('hex').slice(0, 8);
    const workDir = path.join(os.tmpdir(), `switchboard-screens-${id}`);
    return new ReviewScreens({
        files: new NodeFileSystem(),
        tools: new NodeScreenTools(deps.loginEnv, workDir, os.homedir(), deps.compareWorker),
        clock: systemClock,
        timers: systemTimers,
        log: deps.log,
        settingsFile: deps.settingsFile,
        picturesDir: deps.picturesDir,
        workDir,
        cacheDir: `${workDir}-packages`,
    });
}
