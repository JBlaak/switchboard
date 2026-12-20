/**
 * The user's working day, as a dependency (#562): read from their Google
 * Calendar working hours through the claude.ai connector, weekdays
 * 09:00–17:00 when none are set or they cannot be read. The Secretary preps
 * meetings only in it; the Correspondent counts its "2 working hours" in it
 * (`workingMsBetween` in `domain/workforce/working-hours.ts`).
 */
import type {WorkingHours} from '../../domain/workforce/working-hours';

export interface WorkingHoursSource {
    /** Never fails: the default hours when the calendar cannot say. */
    read(): Promise<WorkingHours>;
}
