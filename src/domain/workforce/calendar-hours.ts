/**
 * Reading the user's working hours from their Google Calendar (#562), for
 * the shared `WorkingHours` (`working-hours.ts`): what a look is asked, how
 * its answer becomes working hours, and the questions the Secretary asks of
 * them. Pure, local time of the Mac.
 *
 * The calendar may set a different stretch per day; `WorkingHours` keeps one
 * stretch for all working days, so the earliest start and latest end are
 * kept. None set means `DEFAULT_WORKING_HOURS`.
 */
import {DEFAULT_WORKING_HOURS} from './working-hours';
import type {WorkingHours} from './working-hours';

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/**
 * What a look is asked to read them, and the JSON it answers. Plain words,
 * as it goes through the user's shell.
 */
export const WORKING_HOURS_PROMPT = [
    "Find the user's working hours as set in Google Calendar, if your calendar tools show them.",
    'Do not guess them from the events. Answer with JSON only, no other text:',
    '{"workingHours": [{"day": "monday", "start": "09:00", "end": "17:00"}]}',
    'with one entry per working day, 24-hour local times,',
    'or {"workingHours": null} when they are not set or your tools do not show them,',
    'or {"calendar": "unavailable"} when the calendar could not be read at all.',
].join('\n');

/** `HH:MM` to minutes since midnight; null when it is not a time of day. */
export function minutesOf(text: unknown): number | null {
    if (typeof text !== 'string') return null;
    const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 24 || minutes > 59 || (hours === 24 && minutes > 0)) return null;
    return hours * 60 + minutes;
}

/** The first JSON object in a model's answer, fenced or bare; null when there is none. */
export function jsonObjectIn(text: string): Record<string, unknown> | null {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
    const body = (fenced ?? text).trim();
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
        const value = JSON.parse(body.slice(start, end + 1)) as unknown;
        return typeof value === 'object' && value !== null && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

/**
 * A look's answer to `WORKING_HOURS_PROMPT`: the calendar's hours, the
 * default when it sets none, or null when the answer cannot be read or the
 * calendar was unavailable (so the caller knows not to keep it).
 */
export function parseWorkingHours(text: string): WorkingHours | null {
    const json = jsonObjectIn(text);
    if (!json || json.calendar === 'unavailable' || !('workingHours' in json)) return null;
    if (json.workingHours === null) return DEFAULT_WORKING_HOURS;
    if (!Array.isArray(json.workingHours)) return null;
    const days = new Set<number>();
    let startMinute = Infinity;
    let endMinute = -Infinity;
    for (const entry of json.workingHours as unknown[]) {
        if (typeof entry !== 'object' || entry === null) continue;
        const {day, start, end} = entry as Record<string, unknown>;
        const index = typeof day === 'string' ? DAY_NAMES.indexOf(day.toLowerCase() as (typeof DAY_NAMES)[number]) : -1;
        const from = minutesOf(start);
        const to = minutesOf(end);
        if (index === -1 || from === null || to === null || to <= from) continue;
        days.add(index);
        startMinute = Math.min(startMinute, from);
        endMinute = Math.max(endMinute, to);
    }
    if (days.size === 0) return DEFAULT_WORKING_HOURS;
    return {days: [...days].sort((a, b) => a - b), startMinute, endMinute};
}

/** Whether `at` falls inside the working hours. */
export function isWorkingTime(hours: WorkingHours, at: number): boolean {
    const date = new Date(at);
    const minutes = date.getHours() * 60 + date.getMinutes();
    return hours.days.includes(date.getDay()) && minutes >= hours.startMinute && minutes < hours.endMinute;
}

function hhmm(minutes: number): string {
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** "Mon, Tue, Wed, Thu, Fri 09:00–17:00", for a worker's prompt. */
export function describeWorkingHours(hours: WorkingHours): string {
    if (hours.days.length === 0) return 'none set';
    const days = hours.days.map((d) => SHORT[d] ?? '').join(', ');
    return `${days} ${hhmm(hours.startMinute)}–${hhmm(hours.endMinute)}`;
}
