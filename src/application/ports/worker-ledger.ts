/**
 * Where the workforce's ledger is kept (#569): one entry per step a worker
 * ran, with its list-price cost. Switchboard's own state; entries are never
 * changed once written.
 */
import type {LedgerEntry} from '../../domain/workforce/ledger';

export interface WorkerLedger {
    /** Write an entry; an entry with the same id is replaced. */
    record(entry: LedgerEntry): void;
    /** Every entry that ended at or after `since` (epoch ms), oldest first. */
    since(since: number): LedgerEntry[];
}
