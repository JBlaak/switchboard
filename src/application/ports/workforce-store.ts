/**
 * Where the workforce keeps its notes and which sessions are workers' (#568).
 * Switchboard's own state, never written anywhere else. Notes are never
 * deleted here: Done today clears by time, and the desks read the history.
 */
import type {JobId} from '../../domain/workforce/catalogue';
import type {Note} from '../../domain/workforce/notes';

export interface WorkforceStore {
    /** The notes still for you, and the done ones answered at or after `since` (epoch ms). */
    current(since: number): Note[];
    /** A worker's notes, newest first, at most `limit`: its desk's history. */
    history(worker: JobId, limit: number): Note[];
    /** A worker's newest note about a source, of any version and however long ago; null when it never had one. */
    latestAbout(worker: JobId, sourceKey: string): Note | null;
    /** Write a note, replacing the one with its id. */
    save(note: Note): void;
    /** Every session a worker runs, by session id. */
    workerSessions(): Map<string, JobId>;
    /** Mark a session as `worker`'s, so it stays out of the session list. */
    tagSession(sessionId: string, worker: JobId): void;
    /** The session is the user's again (Take over). */
    untagSession(sessionId: string): void;
}
