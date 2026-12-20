/**
 * The user's working hours read through a worker's Google Calendar look
 * (#562): the `WorkingHoursSource` the Secretary uses and the Correspondent
 * can share.
 *
 * One Haiku look, kept for `KEEP_MS`; the default hours (weekdays
 * 09:00–17:00) when the calendar sets none. A look that fails or cannot be
 * read gives the default too, kept only for `RETRY_MS`, so a signed-out
 * connector is not asked on every look.
 *
 * The look runs as `worker` and goes against its share: that worker needs
 * the Google Calendar connector (`JOB_CONNECTORS`) and its `list_events`
 * tool in its catalogue tools.
 */
import {WORKING_HOURS_PROMPT, parseWorkingHours} from '../../../domain/workforce/calendar-hours';
import {DEFAULT_WORKING_HOURS} from '../../../domain/workforce/working-hours';
import type {JobId} from '../../../domain/workforce/catalogue';
import type {WorkingHours} from '../../../domain/workforce/working-hours';
import type {Clock} from '../../ports/clock';
import type {Logger} from '../../ports/logger';
import type {WorkerLook} from '../../ports/worker-look';
import type {WorkingHoursSource} from '../../ports/working-hours';

const HOUR = 60 * 60_000;
/** How long hours read from the calendar (or its "none set") are kept. */
export const KEEP_MS = 12 * HOUR;
/** How long the default stands in after a failed read. */
export const RETRY_MS = HOUR;

export interface CalendarWorkingHoursDeps {
    look: WorkerLook;
    worker: JobId;
    clock: Clock;
    log: Logger;
}

export class CalendarWorkingHours implements WorkingHoursSource {
    private kept: {hours: WorkingHours; until: number} | null = null;
    private reading: Promise<WorkingHours> | null = null;

    constructor(private readonly deps: CalendarWorkingHoursDeps) {}

    public read(): Promise<WorkingHours> {
        const now = this.deps.clock.now();
        if (this.kept && now < this.kept.until) return Promise.resolve(this.kept.hours);
        this.reading ??= this.readNow().finally(() => {
            this.reading = null;
        });
        return this.reading;
    }

    private async readNow(): Promise<WorkingHours> {
        const answer = await this.deps.look.look({worker: this.deps.worker, prompt: WORKING_HOURS_PROMPT});
        const now = this.deps.clock.now();
        const hours = 'ok' in answer ? parseWorkingHours(answer.text) : null;
        if (!hours) {
            const why = 'error' in answer ? answer.error : 'the answer could not be read';
            this.deps.log.info(`[workforce] working hours fall back to the default: ${why}`);
            this.kept = {hours: DEFAULT_WORKING_HOURS, until: now + RETRY_MS};
            return DEFAULT_WORKING_HOURS;
        }
        this.kept = {hours, until: now + KEEP_MS};
        return hours;
    }
}
