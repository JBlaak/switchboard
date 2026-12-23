/** Fakes for the workforce (#568): an in-memory store, a job that records what it was handed, a settings map. */
import type {WorkforceStore} from '../../src/application/ports/workforce-store';
import type {LookResult, SendResult, WorkerJob} from '../../src/application/ports/worker-job';
import {Huddles} from '../../src/application/services/workforce/huddles';
import {WorkerJobRegistry} from '../../src/application/services/workforce/worker-job-registry';
import {silentLog} from './fakes';
import type {JobId, NewJob} from '../../src/domain/workforce/catalogue';
import type {ColleagueAnswer, ColleagueAsk} from '../../src/domain/workforce/huddle';
import type {Note} from '../../src/domain/workforce/notes';

export class MemoryWorkforceStore implements WorkforceStore {
    public readonly notes = new Map<string, Note>();
    public readonly sessions = new Map<string, JobId>();

    public current(since: number): Note[] {
        return [...this.notes.values()].filter(
            (note) => note.state === 'for-you' || (note.answeredAt !== null && note.answeredAt >= since),
        );
    }

    public history(worker: JobId, limit: number): Note[] {
        return [...this.notes.values()]
            .filter((note) => note.worker === worker)
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, limit);
    }

    public latestAbout(worker: JobId, sourceKey: string): Note | null {
        const about = this.history(worker, Infinity).filter((note) => note.source?.key === sourceKey);
        return about[0] ?? null;
    }

    public save(note: Note): void {
        this.notes.set(note.id, structuredClone(note));
    }

    public workerSessions(): Map<string, JobId> {
        return new Map(this.sessions);
    }

    public tagSession(sessionId: string, worker: JobId): void {
        this.sessions.set(sessionId, worker);
    }

    public untagSession(sessionId: string): void {
        this.sessions.delete(sessionId);
    }
}

/** A job that records every call and answers `send` with `sendResult`. */
export class RecordingJob implements WorkerJob {
    public readonly sent: Note[] = [];
    public readonly redrafts: Array<{note: Note; instruction: string}> = [];
    public sendResult: SendResult = {ok: true, link: 'https://example.com/sent'};
    public stale = new Set<string>();

    constructor(public readonly job: JobId) {}

    public look(): Promise<LookResult> {
        return Promise.resolve({kind: 'found', candidates: []});
    }

    public draft(): Promise<null> {
        return Promise.resolve(null);
    }

    public send(note: Note): Promise<SendResult> {
        this.sent.push(note);
        return Promise.resolve(this.sendResult);
    }

    public redraft(note: Note, instruction: string): Promise<void> {
        this.redrafts.push({note, instruction});
        return Promise.resolve();
    }

    public isStale(note: Note): Promise<boolean> {
        return Promise.resolve(this.stale.has(note.id));
    }
}

/** The settings service's get/set over a plain map. */
export function memorySettings(initial: Record<string, unknown> = {}): {
    values: Record<string, unknown>;
    get<T>(key: string): T | null;
    set(key: string, value: unknown): void;
} {
    const values = {...initial};
    return {
        values,
        get: <T>(key: string) => (key in values ? (values[key] as T) : null),
        set: (key, value) => {
            values[key] = value;
        },
    };
}

/** Real huddles between the hires given, each answering as its function says; `heard` keeps every question. */
export function huddlesWith(
    colleagues: Partial<Record<NewJob, (ask: ColleagueAsk) => ColleagueAnswer>> = {},
    options: {breakNow?: () => boolean; changed?: () => void} = {},
): {huddles: Huddles; heard: Array<{to: JobId; ask: ColleagueAsk}>} {
    const heard: Array<{to: JobId; ask: ColleagueAsk}> = [];
    const jobs = new WorkerJobRegistry();
    for (const [job, answer] of Object.entries(colleagues) as Array<[NewJob, (ask: ColleagueAsk) => ColleagueAnswer]>) {
        const worker: WorkerJob = new RecordingJob(job);
        worker.answer = async (ask) => {
            heard.push({to: job, ask});
            return answer(ask);
        };
        jobs.register(worker);
    }
    let id = 0;
    const huddles = new Huddles({
        jobs,
        isHired: (job) => job in colleagues,
        breakNow: options.breakNow ?? (() => false),
        changed: options.changed ?? (() => undefined),
        ids: {newId: () => `h${++id}`},
        log: silentLog,
    });
    return {huddles, heard};
}
