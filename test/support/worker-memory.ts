/** Fakes for workers' memory (#571): files in a map, and a look that answers what it is told and records what it got. */
import type {WorkerLook, WorkerLookRequest, WorkerLookResult} from '../../src/application/ports/worker-look';
import type {WorkerMemoryFiles} from '../../src/application/ports/worker-memory-files';
import type {JobId} from '../../src/domain/workforce/catalogue';

export class MemoryFiles implements WorkerMemoryFiles {
    /** `<worker>/<file>` → text. */
    public readonly texts = new Map<string, string>();

    public list(worker: JobId): string[] {
        return [...this.texts.keys()]
            .filter((key) => key.startsWith(`${worker}/`))
            .map((key) => key.slice(worker.length + 1))
            .sort();
    }

    public read(worker: JobId, file: string): string | null {
        return this.texts.get(`${worker}/${file}`) ?? null;
    }

    public write(worker: JobId, file: string, text: string): void {
        this.texts.set(`${worker}/${file}`, text);
    }
}

/** A look that answers `answers` in turn (the last one again after), and records each request. */
export class ScriptedLook implements WorkerLook {
    public readonly requests: WorkerLookRequest[] = [];

    constructor(public answers: WorkerLookResult[] = []) {}

    public look(request: WorkerLookRequest): Promise<WorkerLookResult> {
        this.requests.push(request);
        const answer = this.answers.length > 1 ? this.answers.shift()! : this.answers[0];
        return Promise.resolve(answer ?? {error: 'no answer scripted'});
    }
}

/** A look answer with `text`. */
export function looked(text: string): WorkerLookResult {
    return {ok: true, text, costUsd: 0.001};
}
