/**
 * A worker's cheap model call (#569): one-off, no session, the job's own
 * tools only, never a prompt. Memory (#571) proposes its diffs through it and
 * desks (#574) answer questions with it; the runs child (#569) fills it in
 * with HeadlessRun's look mode and records its cost against the worker.
 *
 * `data` is outside text (a thread, a PR, a memory file): the adapter puts it
 * inside a data block, never into the instructions.
 */
import type {JobId} from '../../domain/workforce/catalogue';

export interface WorkerLookRequest {
    readonly worker: JobId;
    readonly prompt: string;
    readonly data?: string;
    /** Defaults to the worker's look model (Haiku). */
    readonly model?: string;
    /**
     * Narrower tools for this run than the job's `allowedTools`: a send run
     * names the one send tool it needs (`JobSpec.sendTools`). Anything that is
     * neither the job's tool nor its send tool is dropped. Absent: the job's
     * `allowedTools`, never its send tools.
     */
    readonly tools?: readonly string[];
    /** Also give the run the user's task list, read only; left out when none is set up. */
    readonly taskList?: boolean;
}

export type WorkerLookResult =
    {readonly ok: true; readonly text: string; readonly costUsd: number | null} | {readonly error: string};

export interface WorkerLook {
    look(request: WorkerLookRequest): Promise<WorkerLookResult>;
}
