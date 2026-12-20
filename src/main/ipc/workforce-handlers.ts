/**
 * The workforce (#568): its view, a worker's history, answering a note,
 * starting or ending a break (#570), and a note's memory change and a worker's
 * memory files (#571).
 * Hiring has no handler yet: the hire buttons ship last (#579). Changes are
 * pushed by the service itself (`workforceChanged`).
 */
import {INVOKE} from '../../ipc/channels';
import {isJobId} from '../../domain/workforce/catalogue';
import type {Container} from '../composition-root';
import type {IpcRegistrar} from './support/registrar';
import type {JobId} from '../../domain/workforce/catalogue';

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
    ipc.handle(INVOKE.workforceStartBreak, () => {
        app.workforceBreaks.startBreak();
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
}

function asText(value: unknown, what: string): string {
    if (typeof value !== 'string' || !value) throw new Error(`a ${what} is a non-empty string`);
    return value;
}

function asJob(value: unknown): JobId {
    if (!isJobId(value)) throw new Error('a worker is a job id');
    return value;
}
