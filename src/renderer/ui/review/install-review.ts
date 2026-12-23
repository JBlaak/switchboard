/** The review page's launch-time work: say which acts the last window closed on. */
import {tellLostActs} from './review-actions';

export function installReview(): void {
    tellLostActs();
}
