/** Where the workforce keeps its work errands (#569), so `finish_work` finds one after a restart. */
import type {WorkErrand} from '../../domain/workforce/finish-work';

export interface WorkErrandStore {
    /** Every errand, oldest first. */
    all(): WorkErrand[];
    /** Write an errand, replacing the one with its id. */
    save(errand: WorkErrand): void;
}
