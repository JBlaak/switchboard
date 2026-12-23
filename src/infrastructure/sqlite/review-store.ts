/**
 * SQLite behind the ReviewStore port: the `pull_request_reviews` table, one
 * row per PR, kept as JSON and read and written whole. A row that does not
 * read is reported as such rather than skipped, since skipping it would have
 * the next change write over it.
 */
import type Database from 'better-sqlite3';
import {readStoredReview} from '../../domain/workforce/review-actions';
import type {StoredReview} from '../../domain/workforce/review-actions';
import type {ReviewKey, ReviewStore, StoredReviewRead} from '../../application/ports/review-store';

export class SqliteReviewStore implements ReviewStore {
    private readonly one;
    private readonly all;
    private readonly upsert;
    private readonly drop;

    constructor(
        db: Database.Database,
        private readonly now: () => number = Date.now,
    ) {
        this.one = db.prepare<[string, number], {review: string}>(
            'SELECT review FROM pull_request_reviews WHERE repository = ? AND number = ?',
        );
        this.all = db.prepare<[], ReviewKey>('SELECT repository, number FROM pull_request_reviews');
        this.upsert = db.prepare<[{repository: string; number: number; review: string; updated_at: number}]>(`
      INSERT INTO pull_request_reviews (repository, number, review, updated_at)
      VALUES (@repository, @number, @review, @updated_at)
      ON CONFLICT (repository, number) DO UPDATE SET review = excluded.review, updated_at = excluded.updated_at
    `);
        this.drop = db.prepare<[string, number]>(
            'DELETE FROM pull_request_reviews WHERE repository = ? AND number = ?',
        );
    }

    public read(key: ReviewKey): StoredReviewRead {
        const row = this.one.get(key.repository.toLowerCase(), key.number);
        if (!row) return {kind: 'none'};
        try {
            const review = readStoredReview(JSON.parse(row.review));
            return review ? {kind: 'found', review} : {kind: 'unreadable'};
        } catch {
            return {kind: 'unreadable'};
        }
    }

    public save(key: ReviewKey, review: StoredReview): void {
        this.upsert.run({
            repository: key.repository.toLowerCase(),
            number: key.number,
            review: JSON.stringify(review),
            updated_at: this.now(),
        });
    }

    public remove(key: ReviewKey): void {
        this.drop.run(key.repository.toLowerCase(), key.number);
    }

    public keys(): ReviewKey[] {
        return this.all.all();
    }
}
