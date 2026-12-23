/**
 * The workforce (#568): its view, a worker's history, answering a note,
 * starting or ending a break (#570) or a vacation, and a note's memory change and a
 * worker's memory files (#571), and a worker's desk (#574): its share, Look
 * now, talking to it and Let go.
 * Settings › Workforce (#579) hires a new job with its hiring answers and
 * sets the workforce cap. Changes are pushed by the service itself
 * (`workforceChanged`).
 */
import {INVOKE} from '../../ipc/channels';
import {hireWorker} from '../../application/services/workforce/hiring';
import {storedShares} from '../../domain/workforce/budget';
import {isJobId, isNewJob, jobSpec} from '../../domain/workforce/catalogue';
import type {Container} from '../composition-root';
import type {IpcRegistrar} from './support/registrar';
import type {JobId, Share} from '../../domain/workforce/catalogue';
import type {DeskActionResult, TalkTurn} from '../../domain/workforce/desk';

export function registerWorkforceHandlers(ipc: IpcRegistrar, app: Container): void {
    ipc.handle(INVOKE.workforceView, () => app.workforce.view());
    ipc.handle(INVOKE.workforceHistory, (worker: unknown) => app.workforce.history(asJob(worker)));
    ipc.handle(INVOKE.workforceYes, (noteId: unknown) => app.workforce.yes(asText(noteId, 'note')));
    ipc.handle(INVOKE.workforceChange, (noteId: unknown, instruction: unknown) =>
        app.workforce.change(asText(noteId, 'note'), typeof instruction === 'string' ? instruction : ''),
    );
    ipc.handle(INVOKE.workforceNo, (noteId: unknown, reason: unknown) =>
        app.workforce.no(asText(noteId, 'note'), typeof reason === 'string' ? reason : ''),
    );
    ipc.handle(INVOKE.workforceTakeOver, (noteId: unknown) => app.workforce.takeOver(asText(noteId, 'note')));
    ipc.handle(INVOKE.workforceDismiss, (noteId: unknown) => app.workforce.dismiss(asText(noteId, 'note')));
    ipc.handle(INVOKE.workforceSnooze, (noteId: unknown, until: unknown) =>
        app.workforce.snooze(asText(noteId, 'note'), asWakeTime(until)),
    );
    ipc.handle(INVOKE.workforceStartBreak, () => {
        app.workforceBreaks.startBreak();
        return app.workforceBreaks.state();
    });
    ipc.handle(INVOKE.workforceStartVacation, () => {
        app.workforceBreaks.startVacation();
        return app.workforceBreaks.state();
    });
    ipc.handle(INVOKE.workforceBackToWork, () => {
        app.workforceBreaks.backToWork();
        return app.workforceBreaks.state();
    });
    // Memory (#571): a note's proposed change, and the desk's files.
    ipc.handle(INVOKE.workforceMemoryKeep, (noteId: unknown) => app.workerMemory.keep(asText(noteId, 'note')));
    ipc.handle(INVOKE.workforceMemoryEdit, (noteId: unknown, diff: unknown) =>
        app.workerMemory.edit(asText(noteId, 'note'), typeof diff === 'string' ? diff : ''),
    );
    ipc.handle(INVOKE.workforceMemoryOnce, (noteId: unknown) => app.workerMemory.once(asText(noteId, 'note')));
    ipc.handle(INVOKE.workforceMemoryFiles, (worker: unknown) => app.workerMemory.files(asJob(worker)));
    ipc.handle(INVOKE.workforceMemoryWrite, (worker: unknown, file: unknown, text: unknown) =>
        app.workerMemory.write(asJob(worker), asText(file, 'file'), typeof text === 'string' ? text : ''),
    );
    // A worker's desk (#574).
    ipc.handle(INVOKE.workforceSetShare, (worker: unknown, share: unknown): DeskActionResult => {
        const job = asJob(worker);
        if (!app.workforce.isHired(job)) return {error: `${jobSpec(job).name} is not hired.`};
        app.workforceBudget.setShare(job, asShare(share));
        return {ok: true};
    });
    ipc.handle(INVOKE.workforceLookNow, async (worker: unknown): Promise<DeskActionResult> => {
        const job = asJob(worker);
        if (!isNewJob(job)) return {error: `${jobSpec(job).name} looks on its own page.`};
        if (!app.workforce.isHired(job)) return {error: `${jobSpec(job).name} is not hired.`};
        const pause = app.workforceBreaks.state();
        if (pause.on) return {error: `The workforce is on ${pause.reason === 'vacation' ? 'vacation' : 'a break'}.`};
        await app.workerLoop.lookNow(job);
        return {ok: true};
    });
    ipc.handle(INVOKE.workforceTalk, (worker: unknown, message: unknown, earlier: unknown) =>
        app.workerMemory.talk(asJob(worker), typeof message === 'string' ? message : '', asTurns(earlier)),
    );
    ipc.handle(INVOKE.workforceLetGo, (worker: unknown): DeskActionResult => {
        const job = asJob(worker);
        if (!isNewJob(job)) return {error: `${jobSpec(job).name} works as long as its switch is on.`};
        app.workforce.letGo(job);
        return {ok: true};
    });
    // Settings › Workforce (#579).
    ipc.handle(INVOKE.workforceHire, (worker: unknown, answers: unknown): DeskActionResult =>
        hireWorker({workforce: app.workforce, memory: app.workerMemory}, asJob(worker), asAnswers(answers)),
    );
    ipc.handle(INVOKE.workforceCap, () => app.workforceBudget.cap());
    ipc.handle(INVOKE.workforceSetCap, (cap: unknown): DeskActionResult => {
        if (cap !== null && (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0 || cap > 100)) {
            return {error: 'The cap is more than 0% and at most 100% of the week.'};
        }
        app.workforceBudget.setCap(cap === null ? null : Math.round(cap));
        return {ok: true};
    });
}

function asAnswers(value: unknown): (string | null)[] {
    if (!Array.isArray(value)) return [];
    return value.slice(0, 3).map((answer: unknown) => (typeof answer === 'string' ? answer : null));
}

function asShare(value: unknown): Share {
    // The stored shares' own check, on one entry.
    const share = storedShares({reviewer: value}).reviewer;
    if (!share) throw new Error('a share is a percent, no-limit or today');
    return share;
}

function asTurns(value: unknown): TalkTurn[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((turn: unknown): TalkTurn[] => {
        const t = turn as {from?: unknown; text?: unknown} | null;
        if (!t || (t.from !== 'you' && t.from !== 'worker') || typeof t.text !== 'string') return [];
        return [{from: t.from, text: t.text}];
    });
}

/** When a snoozed note wakes, as an ISO time; null wakes it now. */
function asWakeTime(value: unknown): string | null {
    if (value === null) return null;
    const at = typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(at)) throw new Error('a snooze is until a time, or null');
    return new Date(at).toISOString();
}

function asText(value: unknown, what: string): string {
    if (typeof value !== 'string' || !value) throw new Error(`a ${what} is a non-empty string`);
    return value;
}

function asJob(value: unknown): JobId {
    if (!isJobId(value)) throw new Error('a worker is a job id');
    return value;
}
