/**
 * SQLite behind the WorkErrandStore port (#569): the `worker_errands` table,
 * each errand kept as JSON, whole. A row that does not parse is skipped.
 */
import type Database from 'better-sqlite3';
import {isJobId} from '../../domain/workforce/catalogue';
import type {WorkErrandStore} from '../../application/ports/work-errand-store';
import type {WorkErrand} from '../../domain/workforce/finish-work';

interface Row {
    id: string;
    errand: string;
}

function toErrand(row: Row): WorkErrand | null {
    try {
        const errand = JSON.parse(row.errand) as WorkErrand;
        if (errand?.id !== row.id || !isJobId(errand.worker) || typeof errand.sessionId !== 'string') return null;
        return errand;
    } catch {
        return null;
    }
}

export class SqliteWorkErrandStore implements WorkErrandStore {
    private readonly allStatement;
    private readonly upsert;

    constructor(db: Database.Database) {
        this.allStatement = db.prepare<[], Row>('SELECT id, errand FROM worker_errands ORDER BY started_at, id');
        this.upsert = db.prepare<[{id: string; worker: string; errand: string; started_at: number}]>(`
      INSERT INTO worker_errands (id, worker, errand, started_at) VALUES (@id, @worker, @errand, @started_at)
      ON CONFLICT (id) DO UPDATE SET worker = excluded.worker, errand = excluded.errand
    `);
    }

    public all(): WorkErrand[] {
        return this.allStatement
            .all()
            .map(toErrand)
            .filter((errand): errand is WorkErrand => errand !== null);
    }

    public save(errand: WorkErrand): void {
        this.upsert.run({
            id: errand.id,
            worker: errand.worker,
            errand: JSON.stringify(errand),
            started_at: errand.startedAt,
        });
    }
}
