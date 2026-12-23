/** The review calls of `window.api`. */
import type {ReviewPageApi} from '../../../domain/workforce/review-page';

export const reviewApi = (): ReviewPageApi => window.api;
