/** The review calls of `window.api`, until `SwitchboardApi` itself declares them. */
import type {ReviewPageApi} from '../../../domain/workforce/review-page';

export const reviewApi = (): ReviewPageApi => window.api as unknown as ReviewPageApi;
