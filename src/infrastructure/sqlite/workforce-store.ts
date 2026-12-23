/**
 * SQLite behind the WorkforceStore port (#568): the `worker_notes` and
 * `worker_sessions` tables.
 *
 * A note is kept as JSON, read and written whole, like a landed PR; its
 * state and times are columns beside it so a launch reads only what is for
 * you and what was answered today. A row that does not parse as a note
 * (another build's, or a damaged one) is skipped rather than failing the
 * launch.
 */
import type Database from 'better-sqlite3';
import {NOTE_SOURCE_KEY} from './schema';
import {isJobId} from '../../domain/workforce/catalogue';
import {asHuddleLines} from '../../domain/workforce/huddle';
import type {WorkforceStore} from '../../application/ports/workforce-store';
import type {JobId} from '../../domain/workforce/catalogue';
import type {MemoryDiff, Note} from '../../domain/workforce/notes';

interface Row {
    id: string;
    note: string;
}

function toNote(row: Row): Note | null {
    try {
        const note = JSON.parse(row.note) as Note;
        if (
            note?.id !== row.id ||
            !isJobId(note.worker) ||
            (note.kind !== 'prepared' && note.kind !== 'needs-you') ||
            (note.state !== 'for-you' && note.state !== 'done') ||
            typeof note.title !== 'string' ||
            typeof note.createdAt !== 'number'
        ) {
            return null;
        }
        return {
            ...note,
            detail: typeof note.detail === 'string' ? note.detail : '',
            draft: note.draft ?? null,
            source: note.source ?? null,
            sessionId: typeof note.sessionId === 'string' ? note.sessionId : null,
            answeredAt: typeof note.answeredAt === 'number' ? note.answeredAt : null,
            outcome: note.outcome ?? null,
            sentLink: typeof note.sentLink === 'string' ? note.sentLink : null,
            reason: typeof note.reason === 'string' ? note.reason : null,
            changes: Array.isArray(note.changes) ? note.changes : [],
            redrafting: note.redrafting === true,
            memoryDiff: toMemoryDiff(note.memoryDiff),
            ...(note.snoozedUntil !== undefined
                ? {snoozedUntil: typeof note.snoozedUntil === 'string' ? note.snoozedUntil : null}
                : {}),
            ...(note.huddle ? {huddle: asHuddleLines(note.huddle)} : {}),
        };
    } catch {
        return null;
    }
}

/** A note's memory change (#571), or null for a row from before it or a damaged one. */
function toMemoryDiff(value: unknown): MemoryDiff | null {
    const diff = value as Partial<MemoryDiff> | null | undefined;
    return typeof diff?.file === 'string' && typeof diff.diff === 'string' ? {file: diff.file, diff: diff.diff} : null;
}

function notes(rows: Row[]): Note[] {
    return rows.map(toNote).filter((note): note is Note => note !== null);
}

export class SqliteWorkforceStore implements WorkforceStore {
    private readonly currentStatement;
    private readonly historyStatement;
    private readonly latestStatement;
    private readonly upsert;
    private readonly sessionsStatement;
    private readonly tag;
    private readonly untag;

    constructor(
        db: Database.Database,
        private readonly now: () => number = Date.now,
    ) {
        this.currentStatement = db.prepare<[number], Row>(
            "SELECT id, note FROM worker_notes WHERE state = 'for-you' OR answered_at >= ? ORDER BY created_at",
        );
        this.historyStatement = db.prepare<[string, number], Row>(
            'SELECT id, note FROM worker_notes WHERE worker = ? ORDER BY created_at DESC LIMIT ?',
        );
        this.latestStatement = db.prepare<[string, string], Row>(
            `SELECT id, note FROM worker_notes WHERE worker = ? AND ${NOTE_SOURCE_KEY} = ? ORDER BY created_at DESC LIMIT 1`,
        );
        this.upsert = db.prepare<
            [
                {
                    id: string;
                    worker: string;
                    state: string;
                    note: string;
                    created_at: number;
                    answered_at: number | null;
                    updated_at: number;
                },
            ]
        >(`
      INSERT INTO worker_notes (id, worker, state, note, created_at, answered_at, updated_at)
      VALUES (@id, @worker, @state, @note, @created_at, @answered_at, @updated_at)
      ON CONFLICT (id) DO UPDATE SET worker = excluded.worker, state = excluded.state, note = excluded.note,
        answered_at = excluded.answered_at, updated_at = excluded.updated_at
    `);
        this.sessionsStatement = db.prepare<[], {session_id: string; worker: string}>(
            'SELECT session_id, worker FROM worker_sessions',
        );
        this.tag = db.prepare<[{session_id: string; worker: string; tagged_at: number}]>(`
      INSERT INTO worker_sessions (session_id, worker, tagged_at) VALUES (@session_id, @worker, @tagged_at)
      ON CONFLICT (session_id) DO UPDATE SET worker = excluded.worker, tagged_at = excluded.tagged_at
    `);
        this.untag = db.prepare<[string]>('DELETE FROM worker_sessions WHERE session_id = ?');
    }

    public current(since: number): Note[] {
        return notes(this.currentStatement.all(since));
    }

    public history(worker: JobId, limit: number): Note[] {
        return notes(this.historyStatement.all(worker, limit));
    }

    public latestAbout(worker: JobId, sourceKey: string): Note | null {
        const row = this.latestStatement.get(worker, sourceKey);
        return row ? toNote(row) : null;
    }

    public save(note: Note): void {
        this.upsert.run({
            id: note.id,
            worker: note.worker,
            state: note.state,
            note: JSON.stringify(note),
            created_at: note.createdAt,
            answered_at: note.answeredAt,
            updated_at: this.now(),
        });
    }

    public workerSessions(): Map<string, JobId> {
        const sessions = new Map<string, JobId>();
        for (const row of this.sessionsStatement.all()) {
            if (isJobId(row.worker)) sessions.set(row.session_id, row.worker);
        }
        return sessions;
    }

    public tagSession(sessionId: string, worker: JobId): void {
        this.tag.run({session_id: sessionId, worker, tagged_at: this.now()});
    }

    public untagSession(sessionId: string): void {
        this.untag.run(sessionId);
    }
}
