/**
 * SQLite behind the WorkerLedger port (#569): the `worker_ledger` table, one
 * row per worker step. A row whose worker or step this build does not know
 * is skipped rather than failing a read.
 */
import type Database from 'better-sqlite3';
import {isJobId} from '../../domain/workforce/catalogue';
import type {WorkerLedger} from '../../application/ports/worker-ledger';
import type {LedgerEntry, LedgerStep} from '../../domain/workforce/ledger';

interface Row {
    id: string;
    worker: string;
    step: string;
    model: string | null;
    cost_usd: number;
    started_at: number;
    ended_at: number;
    session_id: string | null;
    week_before: number | null;
    week_after: number | null;
    quiet: number;
}

const STEPS: readonly LedgerStep[] = ['look', 'draft', 'work', 'schedule'];

function toEntry(row: Row): LedgerEntry | null {
    if (!isJobId(row.worker) || !(STEPS as readonly string[]).includes(row.step)) return null;
    return {
        id: row.id,
        worker: row.worker,
        step: row.step as LedgerStep,
        model: row.model,
        costUsd: row.cost_usd,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        sessionId: row.session_id,
        weekBefore: row.week_before,
        weekAfter: row.week_after,
        quiet: row.quiet === 1,
    };
}

export class SqliteWorkerLedger implements WorkerLedger {
    private readonly upsert;
    private readonly sinceStatement;

    constructor(db: Database.Database) {
        this.upsert = db.prepare<[Row]>(`
      INSERT INTO worker_ledger (id, worker, step, model, cost_usd, started_at, ended_at, session_id,
        week_before, week_after, quiet)
      VALUES (@id, @worker, @step, @model, @cost_usd, @started_at, @ended_at, @session_id,
        @week_before, @week_after, @quiet)
      ON CONFLICT (id) DO UPDATE SET worker = excluded.worker, step = excluded.step, model = excluded.model,
        cost_usd = excluded.cost_usd, started_at = excluded.started_at, ended_at = excluded.ended_at,
        session_id = excluded.session_id, week_before = excluded.week_before, week_after = excluded.week_after,
        quiet = excluded.quiet
    `);
        this.sinceStatement = db.prepare<[number], Row>(
            'SELECT * FROM worker_ledger WHERE ended_at >= ? ORDER BY ended_at, id',
        );
    }

    public record(entry: LedgerEntry): void {
        this.upsert.run({
            id: entry.id,
            worker: entry.worker,
            step: entry.step,
            model: entry.model,
            cost_usd: entry.costUsd,
            started_at: entry.startedAt,
            ended_at: entry.endedAt,
            session_id: entry.sessionId,
            week_before: entry.weekBefore,
            week_after: entry.weekAfter,
            quiet: entry.quiet ? 1 : 0,
        });
    }

    public since(since: number): LedgerEntry[] {
        return this.sinceStatement
            .all(since)
            .map(toEntry)
            .filter((entry): entry is LedgerEntry => entry !== null);
    }
}
