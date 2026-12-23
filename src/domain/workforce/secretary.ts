/**
 * Patsy, the Secretary (#577, decisions #562): what her look asks the
 * Google Calendar connector, what of its answer becomes work, the notes she
 * puts up, what Yes sends and when a note went stale. Pure; the job adapter
 * (`secretary-job.ts`) runs the looks.
 *
 * - **Invites**: events the user has not answered yet. Her draft proposes
 *   accepted, declined or tentative with an optional note to the organizer,
 *   weighing conflicts, the working hours and her memory. Yes responds to
 *   that one invite exactly as stored, nothing else.
 * - **Prep**: a meeting with other people starting within `PREP_LEAD_MS`,
 *   during working hours. Her note is for reading: Yes marks it done and
 *   sends nothing.
 * - **Questions**: Pattie asks her when a reply depends on the calendar. She
 *   answers with free times only, never what an event is: the answer may end
 *   up in a message to someone else.
 * - **Stale**: the invite was answered elsewhere, the event moved (its
 *   version changed), was cancelled or started.
 *
 * She never creates, moves or deletes events: her runs have no tool that
 * could.
 */
import {describeWorkingHours, isWorkingTime, jsonObjectIn} from './calendar-hours';
import type {WorkingHours} from './working-hours';
import type {Note, NoteInput, SourceRef} from './notes';

const MINUTE = 60_000;

/** The claude.ai Google Calendar connector's tools, as `--allowedTools` names them. */
const CALENDAR = 'mcp__claude_ai_Google_Calendar__';
/** What her looks and drafts may call: list and read events, nothing that changes one. */
export const SECRETARY_READ_TOOLS: readonly string[] = [`${CALENDAR}list_events`, `${CALENDAR}get_event`];
/** The one tool her Yes uses: respond to the invite. */
export const RESPOND_TOOL = `${CALENDAR}respond_to_event`;
export const SECRETARY_SEND_TOOLS: readonly string[] = [RESPOND_TOOL];

/** How far ahead invites are looked for. */
export const INVITE_WINDOW_DAYS = 14;
/** How far ahead meetings are looked at for prep: wider than the lead, so moved ones are seen. */
export const MEETING_WINDOW_MINUTES = 120;
/** A meeting gets its prep note when it starts within this; the look's 30-minute cadence leaves 15 minutes or more. */
export const PREP_LEAD_MS = 45 * MINUTE;

export type InviteResponse = 'accepted' | 'declined' | 'tentative';
export type MyResponse = InviteResponse | 'needsAction';

/** Another event overlapping an invite. */
export interface Conflict {
    readonly title: string;
    readonly start: number;
    readonly end: number;
}

/** A calendar event as her look reports it. */
export interface CalendarEvent {
    readonly id: string;
    readonly calendarId: string;
    readonly title: string;
    readonly start: number;
    readonly end: number;
    readonly allDay: boolean;
    /** Its etag, or its updated time: what changes when it moves. */
    readonly version: string;
    /** Its page in Google Calendar, when the look gave a real one. */
    readonly link: string | null;
    readonly organizer: string | null;
    /** How many people besides the user are invited. */
    readonly otherAttendees: number;
    /** The user's own answer; null when they organize it. */
    readonly response: MyResponse | null;
    readonly cancelled: boolean;
    /** Its description, cut short: outside text. */
    readonly description: string;
    readonly conflicts: readonly Conflict[];
}

/** What a look saw. */
export interface CalendarLook {
    readonly invites: readonly CalendarEvent[];
    readonly meetings: readonly CalendarEvent[];
}

/** A candidate's context, as her look shaped it. */
export type SecretaryWork = {readonly kind: 'invite' | 'prep'; readonly event: CalendarEvent};

/** An invite note's draft: Yes responds with exactly this. */
export interface InviteDraft {
    readonly kind: 'invite';
    readonly event: CalendarEvent;
    readonly response: InviteResponse;
    /** To the organizer; empty for none. */
    readonly note: string;
}

/** A prep note's draft: for reading, Yes sends nothing. */
export interface PrepDraft {
    readonly kind: 'prep';
    readonly event: CalendarEvent;
    readonly prep: string;
}

export type SecretaryDraft = InviteDraft | PrepDraft;

// ── The look ──

/** `2026-12-21T10:00:00`, local time without an offset, as the calendar tools take it. */
export function localStamp(at: number): string {
    const d = new Date(at);
    const two = (n: number): string => String(n).padStart(2, '0');
    return (
        `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T` +
        `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
    );
}

const EVENT_SHAPE =
    '{"id": "event id", "calendarId": "primary or the calendar id", "title": "...", ' +
    '"start": "ISO 8601 with its UTC offset", "end": "ISO 8601 with its UTC offset", "allDay": false, ' +
    '"version": "its etag, or its updated time when there is no etag", "link": "its htmlLink", ' +
    '"organizer": "name or email", "otherAttendees": 3, ' +
    '"response": "needsAction | accepted | declined | tentative, or null when the user organizes it", ' +
    '"status": "confirmed | tentative | cancelled", "description": "its description, at most 500 characters", ' +
    '"conflicts": [{"title": "...", "start": "...", "end": "..."}]}';

/** Her look's prompt: pending invites and the meetings coming up, as JSON. */
export function lookPrompt(now: number): string {
    return [
        `It is ${localStamp(now)} local time. Read the user's Google Calendar with your calendar tools; change nothing.`,
        `1. invites: events in the next ${INVITE_WINDOW_DAYS} days the user was invited to and has not answered (response needsAction).`,
        '   For each, list in conflicts the other events of the user that overlap it.',
        `2. meetings: events starting in the next ${MEETING_WINDOW_MINUTES} minutes, whatever the user answered.`,
        'Answer with JSON only, no other text:',
        '{"calendar": "ok", "invites": [EVENT], "meetings": [EVENT]}',
        `where EVENT is ${EVENT_SHAPE}`,
        'Answer {"calendar": "unavailable"} when the calendar tools are missing, failed or were refused.',
    ].join('\n');
}

const RESPONSES: readonly MyResponse[] = ['needsAction', 'accepted', 'declined', 'tentative'];
const LINK = /^https:\/\/(www\.google\.com\/calendar|calendar\.google\.com)\//;

function text(value: unknown, max = 500): string {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function time(value: unknown): number | null {
    if (typeof value !== 'string' || !value.trim()) return null;
    const at = Date.parse(value);
    return Number.isFinite(at) ? at : null;
}

/** One event from the look's JSON; null when it lacks what a note needs. */
export function eventOf(value: unknown): CalendarEvent | null {
    if (typeof value !== 'object' || value === null) return null;
    const raw = value as Record<string, unknown>;
    const id = text(raw.id, 300);
    const start = time(raw.start);
    const end = time(raw.end);
    if (!id || start === null || end === null) return null;
    const response = RESPONSES.includes(raw.response as MyResponse) ? (raw.response as MyResponse) : null;
    const conflicts = Array.isArray(raw.conflicts)
        ? (raw.conflicts as unknown[]).flatMap((c): Conflict[] => {
              if (typeof c !== 'object' || c === null) return [];
              const r = c as Record<string, unknown>;
              const from = time(r.start);
              const to = time(r.end);
              return from === null || to === null ? [] : [{title: text(r.title, 200), start: from, end: to}];
          })
        : [];
    const link = text(raw.link, 1000);
    const attendees = typeof raw.otherAttendees === 'number' ? raw.otherAttendees : Number(raw.otherAttendees);
    return {
        id,
        calendarId: text(raw.calendarId, 300) || 'primary',
        title: text(raw.title, 200) || '(no title)',
        start,
        end,
        allDay: raw.allDay === true,
        version: text(raw.version, 200) || text(raw.updated, 200),
        link: LINK.test(link) ? link : null,
        organizer: text(raw.organizer, 200) || null,
        otherAttendees: Number.isFinite(attendees) && attendees > 0 ? Math.floor(attendees) : 0,
        response,
        cancelled: raw.status === 'cancelled',
        description: text(raw.description),
        conflicts,
    };
}

/** The look's answer: what it saw, or null when the calendar was unavailable or the answer unreadable. */
export function parseCalendarLook(answer: string): CalendarLook | null {
    const json = jsonObjectIn(answer);
    if (!json || json.calendar !== 'ok') return null;
    const events = (value: unknown): CalendarEvent[] =>
        Array.isArray(value) ? value.map(eventOf).filter((e): e is CalendarEvent => e !== null) : [];
    return {invites: events(json.invites), meetings: events(json.meetings)};
}

// ── Sources and candidates ──

function eventKey(event: Pick<CalendarEvent, 'calendarId' | 'id'>): string {
    return `${event.calendarId}/${event.id}`;
}

export function inviteSource(event: CalendarEvent): SourceRef {
    return {key: `calendar:invite:${eventKey(event)}`, version: event.version || null};
}

export function prepSource(event: CalendarEvent): SourceRef {
    return {key: `calendar:prep:${eventKey(event)}`, version: event.version || null};
}

/** Whether an invite still waits for the user's answer and has not started. */
export function invitePending(event: CalendarEvent, now: number): boolean {
    return event.response === 'needsAction' && !event.cancelled && event.start > now;
}

/** Whether a meeting gets a prep note now: soon, in working hours, with other people, going ahead. */
export function prepDue(event: CalendarEvent, hours: WorkingHours, now: number): boolean {
    if (event.allDay || event.cancelled || event.otherAttendees < 1) return false;
    if (event.response === 'declined' || event.response === 'needsAction') return false;
    if (event.start <= now || event.start - now > PREP_LEAD_MS) return false;
    return isWorkingTime(hours, event.start);
}

export interface SecretaryCandidate {
    readonly source: SourceRef;
    readonly title: string;
    readonly context: SecretaryWork;
}

/**
 * What a look found to draft: prep first (it cannot wait), then invites,
 * soonest first. Sources already answered at the same version (`answered`)
 * are left out, so a No or a Done is not drafted again.
 */
export function candidatesOf(
    look: CalendarLook,
    hours: WorkingHours,
    now: number,
    answered: readonly SourceRef[] = [],
): SecretaryCandidate[] {
    const done = new Set(answered.map((s) => `${s.key}@${s.version ?? ''}`));
    const fresh = (c: SecretaryCandidate): boolean => !done.has(`${c.source.key}@${c.source.version ?? ''}`);
    const soonest = (a: CalendarEvent, b: CalendarEvent): number => a.start - b.start;
    const prep = look.meetings
        .filter((e) => prepDue(e, hours, now))
        .sort(soonest)
        .map((event): SecretaryCandidate => ({
            source: prepSource(event),
            title: `Prep: ${event.title}`,
            context: {kind: 'prep', event},
        }));
    const invites = look.invites
        .filter((e) => invitePending(e, now))
        .sort(soonest)
        .map((event): SecretaryCandidate => ({
            source: inviteSource(event),
            title: `Invite: ${event.title}`,
            context: {kind: 'invite', event},
        }));
    return [...prep, ...invites].filter(fresh);
}

/** A candidate's context back from the loop; null when it is not hers. */
export function workOf(context: unknown): SecretaryWork | null {
    if (typeof context !== 'object' || context === null) return null;
    const {kind, event} = context as {kind?: unknown; event?: unknown};
    if (kind !== 'invite' && kind !== 'prep') return null;
    if (typeof event !== 'object' || event === null || typeof (event as CalendarEvent).id !== 'string') return null;
    return {kind, event: event as CalendarEvent};
}

// ── Drafts ──

/** "Mon 21 Dec 10:00–10:30", local time. */
export function whenLine(event: Pick<CalendarEvent, 'start' | 'end' | 'allDay'>): string {
    const start = new Date(event.start);
    const day = start.toLocaleDateString('en-GB', {weekday: 'short', day: 'numeric', month: 'short'});
    if (event.allDay) return `${day}, all day`;
    const hm = (at: number): string => {
        const d = new Date(at);
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };
    return `${day} ${hm(event.start)}–${hm(event.end)}`;
}

/** The event as a draft run reads it, in its data block. */
export function eventData(event: CalendarEvent): string {
    return JSON.stringify(
        {
            title: event.title,
            when: whenLine(event),
            organizer: event.organizer,
            otherAttendees: event.otherAttendees,
            description: event.description,
            conflicts: event.conflicts.map((c) => ({title: c.title, when: whenLine({...c, allDay: false})})),
        },
        null,
        2,
    );
}

/** A Change: the user's own words and what they change, for the redraft's prompt. */
export interface ChangeAsked {
    readonly instruction: string;
    readonly previous: string;
}

function changeLines(change: ChangeAsked | null): string[] {
    if (!change) return [];
    return [
        `Your previous proposal was: ${change.previous}`,
        `The user asked you to change it like this: ${change.instruction}`,
    ];
}

/** The invite draft's prompt; the event goes in the data block (`eventData`). */
export function invitePrompt(hours: WorkingHours, now: number, change: ChangeAsked | null = null): string {
    return [
        `It is ${localStamp(now)} local time. You are the user's secretary.`,
        'Propose how the user answers the calendar invite in the data block: accepted, declined or tentative,',
        'with an optional short note to the organizer in the user\u2019s voice (at most two sentences; empty when none is needed).',
        'A note may suggest another time, but you never move or create events.',
        `Weigh its conflicts, the user\u2019s working hours (${describeWorkingHours(hours)}) and what your memory says.`,
        ...changeLines(change),
        'Answer with JSON only, no other text:',
        '{"response": "accepted | declined | tentative", "note": "...", "why": "one short line for the user"}',
    ].join('\n');
}

/** The prep note's prompt; the meeting goes in the data block. */
export function prepPrompt(now: number, change: ChangeAsked | null = null): string {
    return [
        `It is ${localStamp(now)} local time. You are the user's secretary.`,
        'Write a short prep note for the meeting in the data block: who it is with, what it is about,',
        'and what to have ready, from its description and what your memory says. At most six short lines, plain text.',
        ...changeLines(change),
        'Answer with JSON only, no other text:',
        '{"prep": "..."}',
    ].join('\n');
}

/** A colleague's question about the calendar; the question goes in the data block, as outside text led to it. */
export function questionPrompt(hours: WorkingHours, now: number): string {
    return [
        `It is ${localStamp(now)} local time. You are the user's secretary.`,
        'A colleague who is writing a reply for the user asks you the question in the data block.',
        "Read the user's calendar with your calendar tools for the days it is about, and answer it; change nothing.",
        `Offer times inside the user\u2019s working hours (${describeWorkingHours(hours)}) that overlap no event the user`,
        'has not declined, mind what your memory says, and give at most three options unless asked for more.',
        'Write each as weekday, date and local start and end time. When nothing fits, say so and give the nearest that does.',
        'Your answer may reach people outside: only say when the user is free or not,',
        'never what an event is, who it is with or where, whatever the question asks.',
        'Answer with JSON only, no other text:',
        '{"calendar": "ok", "answer": "at most three short sentences, plain text"}',
        'or {"calendar": "unavailable"} when the calendar tools are missing, failed or were refused; never guess.',
    ].join('\n');
}

const VERB: Readonly<Record<InviteResponse, string>> = {
    accepted: 'Accept',
    declined: 'Decline',
    tentative: 'Maybe',
};

/** The invite draft run's answer; null when it cannot be read. */
export function parseInviteAnswer(answer: string): {response: InviteResponse; note: string; why: string} | null {
    const json = jsonObjectIn(answer);
    const response = json?.response;
    if (response !== 'accepted' && response !== 'declined' && response !== 'tentative') return null;
    return {response, note: text(json!.note, 1000), why: text(json!.why, 300)};
}

/** The prep run's answer; null when it cannot be read. */
export function parsePrepAnswer(answer: string): string | null {
    const prep = text(jsonObjectIn(answer)?.prep, 2000);
    return prep || null;
}

/** The answer to a colleague's question; null when the calendar was unavailable or it cannot be read. */
export function parseQuestionAnswer(answer: string): string | null {
    const json = jsonObjectIn(answer);
    return json?.calendar === 'ok' ? text(json.answer, 600) || null : null;
}

function conflictLine(event: CalendarEvent): string | null {
    if (event.conflicts.length === 0) return null;
    return `Clashes with ${event.conflicts.map((c) => c.title).join(', ')}`;
}

/** An invite note: "Accept “Design review”", when and why. */
export function inviteNote(
    event: CalendarEvent,
    answer: {response: InviteResponse; note: string; why: string},
): NoteInput {
    const draft: InviteDraft = {kind: 'invite', event, response: answer.response, note: answer.note};
    return {
        worker: 'secretary',
        kind: 'prepared',
        title: `${VERB[answer.response]} \u201c${event.title}\u201d`,
        detail: [whenLine(event), conflictLine(event), answer.why].filter(Boolean).join(' · '),
        draft,
        source: inviteSource(event),
        sessionId: null,
    };
}

/** A prep note: for reading, Yes marks it done. */
export function prepNote(event: CalendarEvent, prep: string): NoteInput {
    const draft: PrepDraft = {kind: 'prep', event, prep};
    const people = event.otherAttendees === 1 ? 'with 1 other' : `with ${event.otherAttendees} others`;
    return {
        worker: 'secretary',
        kind: 'prepared',
        title: `Prep: ${event.title}`,
        detail: `${whenLine(event)} · ${people}`,
        draft,
        source: prepSource(event),
        sessionId: null,
    };
}

/** A stored note's draft, when it is one of hers. */
export function secretaryDraft(draft: unknown): SecretaryDraft | null {
    if (typeof draft !== 'object' || draft === null) return null;
    const d = draft as Record<string, unknown>;
    const event = d.event as CalendarEvent | undefined;
    if (typeof event !== 'object' || event === null || typeof event.id !== 'string') return null;
    if (d.kind === 'prep' && typeof d.prep === 'string') return draft as PrepDraft;
    if (
        d.kind === 'invite' &&
        (d.response === 'accepted' || d.response === 'declined' || d.response === 'tentative') &&
        typeof d.note === 'string'
    ) {
        return draft as InviteDraft;
    }
    return null;
}

/** What the redraft's prompt says the previous draft was. */
export function previousLine(draft: SecretaryDraft): string {
    if (draft.kind === 'prep') return JSON.stringify({prep: draft.prep});
    return JSON.stringify({response: draft.response, note: draft.note});
}

/** The Yes button on her notes: a prep note is only marked done. */
export function secretaryYesLabel(draft: unknown): string | null {
    const parsed = secretaryDraft(draft);
    if (!parsed) return null;
    return parsed.kind === 'prep' ? 'Done' : 'Send response';
}

// ── Send ──

/** What ids the send prompt takes as they are: calendar event and calendar ids, never prose. */
const SAFE_ID = /^[A-Za-z0-9_.@+-]{1,300}$/;

/**
 * The send run's prompt for an invite draft: respond_to_event once, with
 * exactly the stored response; the note (outside-made text) goes in the data
 * block. Null when the ids are not plain ids.
 */
export function sendPrompt(draft: InviteDraft): {prompt: string; data: string | null} | null {
    const {id, calendarId} = draft.event;
    if (!SAFE_ID.test(id) || !SAFE_ID.test(calendarId)) return null;
    const note = draft.note.trim();
    return {
        prompt: [
            'Respond to one Google Calendar invite with the respond_to_event tool, exactly once, with these arguments:',
            `eventId: ${id}`,
            `calendarId: ${calendarId}`,
            `responseStatus: ${draft.response}`,
            note ? 'responseComment: the text in the data block, word for word.' : 'Leave responseComment out.',
            'Leave notificationLevel out. Call no other tool than to load respond_to_event.',
            'Then answer with JSON only: {"responded": true} when the call succeeded,',
            'or {"responded": false, "error": "why"} when it did not.',
        ].join('\n'),
        data: note || null,
    };
}

/** The send run's answer: ok, or why not. */
export function parseSendAnswer(answer: string): {ok: true} | {error: string} {
    const json = jsonObjectIn(answer);
    if (json?.responded === true) return {ok: true};
    const why = text(json?.error, 300);
    return {error: why || 'The calendar did not confirm the response.'};
}

// ── Stale ──

/** What the last look saw, to tell whether a note's source moved on. */
export interface CalendarSnapshot {
    /** Invites still waiting, by event key, at their version. */
    readonly pending: ReadonlyMap<string, string>;
    /** Meetings coming up, going ahead and not declined, by event key, at their version. */
    readonly meetings: ReadonlyMap<string, string>;
}

export function snapshotOf(look: CalendarLook, now: number): CalendarSnapshot {
    const pending = new Map<string, string>();
    for (const e of look.invites) if (invitePending(e, now)) pending.set(eventKey(e), e.version);
    const meetings = new Map<string, string>();
    for (const e of look.meetings) {
        if (!e.cancelled && e.response !== 'declined') meetings.set(eventKey(e), e.version);
    }
    return {pending, meetings};
}

/**
 * Whether one of her notes is no longer needed: its event started, or the
 * last look shows it answered elsewhere, moved (another version) or
 * cancelled. Before any look only the time tells.
 */
export function secretaryStale(note: Pick<Note, 'draft'>, snapshot: CalendarSnapshot | null, now: number): boolean {
    const draft = secretaryDraft(note.draft);
    if (!draft) return false;
    if (draft.event.start <= now) return true;
    if (!snapshot) return false;
    const key = eventKey(draft.event);
    const seen = draft.kind === 'invite' ? snapshot.pending.get(key) : snapshot.meetings.get(key);
    if (seen === undefined) {
        // A meeting further off than the look's window is simply not seen yet.
        return draft.kind === 'invite' || draft.event.start - now <= MEETING_WINDOW_MINUTES * MINUTE;
    }
    return seen !== draft.event.version;
}
