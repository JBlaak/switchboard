/**
 * Where what the user did with each PR on the review page is kept, until the
 * PR closes. A row that cannot be read says so, so nobody writes over it.
 */
import type {StoredReview} from '../../domain/workforce/review-actions';

export interface ReviewKey {
    /** `owner/name`, in any case. */
    readonly repository: string;
    readonly number: number;
}

export type StoredReviewRead =
    {readonly kind: 'none'} | {readonly kind: 'found'; readonly review: StoredReview} | {readonly kind: 'unreadable'};

export interface ReviewStore {
    read(key: ReviewKey): StoredReviewRead;
    save(key: ReviewKey, review: StoredReview): void;
    remove(key: ReviewKey): void;
    /** Every PR with a row, readable or not. */
    keys(): ReviewKey[];
}
