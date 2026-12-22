/**
 * What a worker's desk does (#574): open it (a desk in the office, a row of
 * the board's Doing now) and close it back to where it came from, and the
 * desk's own calls to main: its share, Look now, its memory files, talking to
 * it, its history and Let go.
 *
 * Main pushes every change to the workforce (`workforceChanged`); a call
 * here resolves to main's refusal in words, or null when it went through.
 */
import {dispatch, getState} from '../../state/app-store';
import {openManagerPage, openMergeManagerPage} from '../inbox/actions';
import {openScheduleManager} from '../schedule-manager/actions';
import type {JobId, Share} from '../../../domain/workforce/catalogue';
import type {DeskActionResult, TalkResult, TalkTurn} from '../../../domain/workforce/desk';
import type {MemoryFile} from '../../../domain/workforce/memory';
import type {Note} from '../../../domain/workforce/notes';

/** A hired worker's desk, only once the office is shown (ground rule 2: nothing new before a new hire). */
export function openDesk(worker: JobId, from: 'office' | 'board'): void {
    const {view} = getState().workforce;
    if (!view.officeShown || !view.workers.some((entry) => entry.job === worker)) return;
    dispatch({type: 'deskOpened', worker, from});
}

export function closeDesk(): void {
    dispatch({type: 'deskClosed'});
}

/** A manager's own page, from its desk. */
export function openManagerOwnPage(worker: JobId): void {
    if (worker === 'bug' || worker === 'issue') openManagerPage(worker);
    else if (worker === 'merge') openMergeManagerPage();
    else if (worker === 'schedule') openScheduleManager();
}

async function refusal(call: () => Promise<DeskActionResult | {readonly ok: true} | {readonly error: string}>) {
    try {
        const result = await call();
        return 'error' in result ? result.error : null;
    } catch (err) {
        return (err as Error).message || 'That did not go through.';
    }
}

export const deskCalls = {
    setShare: (worker: JobId, share: Share) => refusal(() => window.api.workforceSetShare(worker, share)),
    lookNow: (worker: JobId) => refusal(() => window.api.workforceLookNow(worker)),
    letGo: (worker: JobId) => refusal(() => window.api.workforceLetGo(worker)),
    writeMemory: (worker: JobId, file: string, text: string) =>
        refusal(() => window.api.workforceMemoryWrite(worker, file, text)),

    async talk(worker: JobId, message: string, earlier: readonly TalkTurn[]): Promise<TalkResult> {
        try {
            return await window.api.workforceTalk(worker, message, [...earlier]);
        } catch (err) {
            return {error: (err as Error).message || 'No answer came back.'};
        }
    },

    async memoryFiles(worker: JobId): Promise<MemoryFile[]> {
        try {
            return (await window.api.workforceMemoryFiles(worker)) ?? [];
        } catch {
            return [];
        }
    },

    async history(worker: JobId): Promise<Note[]> {
        try {
            return (await window.api.workforceHistory(worker)) ?? [];
        } catch {
            return [];
        }
    },
};
