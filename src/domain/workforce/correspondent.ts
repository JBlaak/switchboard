/**
 * Pattie · Correspondent (#576, decisions #562 and #557): what she reads,
 * what waits on the user, the reply she drafts and the one call that sends
 * it. Pure: the prompts, the parsing of what her runs answer, and the rules.
 *
 * - **Look**: a Haiku sweep through the claude.ai Slack and Gmail
 *   connectors with their read tools only. It answers JSON: each thread
 *   whose last message is someone else's and that the user has not answered
 *   (Slack DMs and mentions, emails from real people), and the latest
 *   message of each thread already on the board. Code, not the model,
 *   decides what has waited 2 working hours.
 * - **Draft**: a reply in the user's voice from the thread's messages, which
 *   only ever go into a data block. When it depends on the user's calendar
 *   she may ask Patsy, the Secretary, one question first (`parseAsk`); she
 *   never reads the calendar herself, and the answer is data too.
 * - **Send**: exactly the stored reply, as the user, in the same thread:
 *   Slack `slack_send_message` (with the thread's ts when it is one) or
 *   Gmail `reply` to the waiting message. These and the archive's are the
 *   only write tools, and only a send run gets one, the one it needs.
 * - **Archive**: an email thread that is finished (nobody owes an answer) and
 *   has been quiet for a working day gets a note suggesting to archive it.
 *   Yes takes the thread out of the inbox, unless a newer message came in.
 *   Gmail only: the Slack connector cannot archive a conversation.
 * - **Stale**: the thread's latest message is no longer the one the note was
 *   made for (the user answered elsewhere, or the thread moved on).
 */
import {connectorToolPrefix} from './runs';
import {waitedWorkingHours} from './working-hours';
import type {WorkingHours} from './working-hours';

const SLACK = connectorToolPrefix('Slack');
const GMAIL = connectorToolPrefix('Gmail');

/** The connector tools a look or a draft reads with. */
export const CORRESPONDENT_READ_TOOLS: readonly string[] = [
    `${SLACK}slack_search_public_and_private`,
    `${SLACK}slack_read_thread`,
    `${SLACK}slack_read_channel`,
    `${SLACK}slack_search_users`,
    `${SLACK}slack_read_user_profile`,
    `${GMAIL}search_threads`,
    `${GMAIL}get_thread`,
    `${GMAIL}get_message`,
];

/** Sends a Slack reply: in the thread when `thread_ts` is given, else in the DM. */
export const SLACK_SEND_TOOL = `${SLACK}slack_send_message`;
/** Replies to one Gmail message, in its thread. */
export const GMAIL_REPLY_TOOL = `${GMAIL}reply`;
/** Takes labels off a Gmail thread; without `INBOX` it is archived. */
export const GMAIL_ARCHIVE_TOOL = `${GMAIL}unlabel_thread`;
/** Reads a Gmail thread: how an archive checks that nothing new came in. */
export const GMAIL_THREAD_TOOL = `${GMAIL}get_thread`;
/** Every tool that writes; a send run gets exactly one of them. */
export const CORRESPONDENT_SEND_TOOLS: readonly string[] = [SLACK_SEND_TOOL, GMAIL_REPLY_TOOL, GMAIL_ARCHIVE_TOOL];

/** How long a message waits on the user before Pattie drafts a reply, unless her memory says otherwise. */
export const DEFAULT_WAIT_HOURS = 2;
/** How long a finished email thread is quiet, in working hours, before Pattie suggests archiving it: a working day. */
export const ARCHIVE_QUIET_HOURS = 8;
/** With this many archive suggestions on the board, a look adds no more. */
export const MAX_OPEN_ARCHIVES = 3;
/** How far back a look reads. */
export const LOOK_DAYS = 7;
/** A memory's wait per person or channel is kept within this. */
const MAX_WAIT_HOURS = 24 * 7;
/** At most this many of a thread's last messages go into a draft. */
const MESSAGES_KEPT = 8;
/** A message's text is cut at this many characters. */
const MESSAGE_CHARS = 2_000;

export type Service = 'slack' | 'gmail';

export interface ThreadMessage {
    readonly from: string;
    /** ISO 8601, as the look gave it. */
    readonly at: string;
    readonly text: string;
}

/** A thread waiting on the user, as a look found it. */
export interface WaitingThread {
    readonly service: Service;
    /** Slack: the conversation's id (a DM, a channel). */
    readonly channel: string | null;
    /** Slack: the thread's parent ts, or the mention's own ts in a channel; null for a DM message not in a thread. */
    readonly threadTs: string | null;
    /** Gmail: the thread's id. */
    readonly threadId: string | null;
    /** The latest message's id (a Slack ts, a Gmail message id): the note's version, and what a Gmail reply answers. */
    readonly latest: string;
    /** Who waits: a name. */
    readonly from: string;
    /** Where: "DM", "#release", or an email's subject. */
    readonly where: string;
    /** Since when, epoch ms: the first of their messages the user has not answered. */
    readonly waitingSince: number;
    /** Her memory's wait for this person or channel, in working hours; null for the default. */
    readonly waitHours: number | null;
    /** One line: what they ask. */
    readonly summary: string;
    readonly messages: readonly ThreadMessage[];
}

/** A finished email thread still in the inbox, as a look found it. */
export interface FinishedThread {
    readonly threadId: string;
    /** The latest message's id: the note's version. */
    readonly latest: string;
    /** Who it is with: a name. */
    readonly from: string;
    /** The email's subject. */
    readonly where: string;
    /** When its latest message came, epoch ms. */
    readonly lastAt: number;
    /** One line: why nothing is left to do. */
    readonly why: string;
}

/** The thread an archive note takes out of the inbox. */
export interface ArchiveDraft {
    readonly action: 'archive';
    readonly threadId: string;
    /** The latest message the suggestion was made for; a newer one keeps the thread in the inbox. */
    readonly latest: string;
}

/** What a look answered. */
export interface LookAnswer {
    /** Per service, whether it was read; an unread one is unknown, never empty. */
    readonly read: Readonly<Record<Service, boolean>>;
    readonly waiting: readonly WaitingThread[];
    /** Finished email threads: read, not starred, still in the inbox. */
    readonly finished: readonly FinishedThread[];
    /** Followed threads, by source key, that are no longer in the inbox. */
    readonly leftInbox: ReadonlySet<string>;
    /** The latest message id of each thread asked about, by source key. */
    readonly latest: ReadonlyMap<string, string>;
}

/** The reply a note carries: where it goes and exactly what it says. */
export interface ReplyDraft {
    readonly service: Service;
    readonly channel: string | null;
    readonly threadTs: string | null;
    readonly threadId: string | null;
    /** Gmail: the message the reply answers. */
    readonly replyTo: string | null;
    readonly from: string;
    readonly where: string;
    /** Exactly what Yes sends. */
    readonly text: string;
    /** The thread as drafted from, for a Change. */
    readonly messages: readonly ThreadMessage[];
}

function gmailKey(threadId: string): string {
    return `gmail:${threadId}`;
}

/** A thread's source key: `slack:<channel>[:<thread ts>]` or `gmail:<thread id>`. */
export function threadKey(thread: Pick<WaitingThread, 'service' | 'channel' | 'threadTs' | 'threadId'>): string {
    if (thread.service === 'gmail') return gmailKey(thread.threadId ?? '');
    return thread.threadTs ? `slack:${thread.channel ?? ''}:${thread.threadTs}` : `slack:${thread.channel ?? ''}`;
}

/** Whether the thread has waited long enough at `now` for a draft. */
export function waitingLongEnough(thread: WaitingThread, now: number, hours: WorkingHours): boolean {
    return waitedWorkingHours(thread.waitingSince, now, thread.waitHours ?? DEFAULT_WAIT_HOURS, hours);
}

// ── Look ──

/** A thread on the board whose latest message the look should report. */
export interface TrackedThread {
    readonly key: string;
    readonly service: Service;
    readonly channel: string | null;
    readonly threadTs: string | null;
    readonly threadId: string | null;
}

/** The look's prompt; `tracked` goes in its data (`lookData`). */
export function lookPrompt(now: number): string {
    const today = new Date(now).toISOString();
    return [
        `It is ${today}. Find the messages from the last ${LOOK_DAYS} days that wait on the user's answer.`,
        '',
        'Slack: direct messages and group DMs to the user, and messages that mention the user, from people (no bots).',
        'Gmail: inbox threads from real people (no newsletters, notifications, receipts, automated or no-reply mail),',
        'for example with in:inbox newer_than:7d -category:promotions -category:social -category:updates -category:forums.',
        'A thread waits when its latest message is from someone else and the user has not answered it since,',
        'and it asks or needs something of the user. Skip threads that end with a thanks, an FYI or an emoji.',
        'If your memory names a different wait for a person or channel, put it in waitHours, else null.',
        '',
        'Then find the Gmail inbox threads with real people that are finished, to suggest archiving them:',
        'the question is answered or the matter settled, and nobody, the user or the other side, still owes an answer,',
        'a file or an action. When in doubt, leave it out. Leave out unread and starred threads,',
        'and those your memory says to keep.',
        '',
        'Also report the latest message id of every thread listed in the data block (Slack ts, Gmail message id),',
        'and for Gmail whether any of its messages still has the INBOX label.',
        'Read only. Do not send, react, label or mark anything.',
        '',
        'Answer with only this JSON, no other text:',
        '{"slack": "ok" | "unavailable", "gmail": "ok" | "unavailable",',
        ' "waiting": [{"service": "slack" | "gmail", "channel": "<Slack conversation id or null>",',
        '   "threadTs": "<Slack thread parent ts; for a channel mention not in a thread the mention ts; null for a DM not in a thread>",',
        '   "threadId": "<Gmail thread id or null>", "latest": "<latest message id>", "from": "<their name>",',
        '   "where": "<DM, #channel or the email subject>", "waitingSince": "<ISO 8601 of their first unanswered message>",',
        '   "waitHours": null, "summary": "<one line: what they ask>",',
        '   "messages": [{"from": "<name>", "at": "<ISO 8601>", "text": "<text>"}]}],',
        ' "finished": [{"threadId": "<Gmail thread id>", "latest": "<latest message id>", "from": "<who it is with>",',
        '   "where": "<the email subject>", "lastAt": "<ISO 8601 of the latest message>",',
        '   "labels": ["<every label id on any of its messages>"], "why": "<one line: why nothing is left to do>"}],',
        ' "latest": [{"key": "<key from the data block>", "latest": "<latest message id>", "inInbox": true | false | null}]}',
        'Use "unavailable" for a service whose tools are missing, failed or were refused; never guess.',
    ].join('\n');
}

/** The tracked threads, as the look's data. */
export function lookData(tracked: readonly TrackedThread[]): string {
    return JSON.stringify({tracked}, null, 1);
}

/** The JSON object in a run's answer: the whole text, or its first `{` to its last `}`. */
export function jsonOf(text: string): Record<string, unknown> | null {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
        const value = JSON.parse(text.slice(start, end + 1)) as unknown;
        return typeof value === 'object' && value !== null && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

function parseMessages(value: unknown): ThreadMessage[] {
    if (!Array.isArray(value)) return [];
    const messages: ThreadMessage[] = [];
    for (const item of value as Record<string, unknown>[]) {
        const text = typeof item?.text === 'string' ? item.text.slice(0, MESSAGE_CHARS) : null;
        if (!text) continue;
        messages.push({from: str(item.from) ?? 'Someone', at: str(item.at) ?? '', text});
    }
    return messages.slice(-MESSAGES_KEPT);
}

function parseThread(item: Record<string, unknown>): WaitingThread | null {
    const service = item.service === 'slack' || item.service === 'gmail' ? item.service : null;
    const latest = str(item.latest);
    const since = Date.parse(str(item.waitingSince) ?? '');
    if (!service || !latest || Number.isNaN(since)) return null;
    const channel = str(item.channel);
    const threadId = str(item.threadId);
    if (service === 'slack' && !channel) return null;
    if (service === 'gmail' && !threadId) return null;
    const wait =
        typeof item.waitHours === 'number' && item.waitHours > 0 ? Math.min(item.waitHours, MAX_WAIT_HOURS) : null;
    return {
        service,
        channel: service === 'slack' ? channel : null,
        threadTs: service === 'slack' ? str(item.threadTs) : null,
        threadId: service === 'gmail' ? threadId : null,
        latest,
        from: str(item.from) ?? 'Someone',
        where: str(item.where) ?? (service === 'slack' ? 'Slack' : 'Email'),
        waitingSince: since,
        waitHours: wait,
        summary: str(item.summary) ?? '',
        messages: parseMessages(item.messages),
    };
}

/** A finished thread, or null when it is incomplete or its labels say to leave it: not in the inbox, unread or starred. */
function parseFinished(item: Record<string, unknown>): FinishedThread | null {
    const threadId = str(item.threadId);
    const latest = str(item.latest);
    const why = str(item.why);
    const lastAt = Date.parse(str(item.lastAt) ?? '');
    const labels = Array.isArray(item.labels) ? (item.labels as unknown[]) : [];
    if (!threadId || !latest || !why || Number.isNaN(lastAt)) return null;
    if (!labels.includes('INBOX') || labels.includes('UNREAD') || labels.includes('STARRED')) return null;
    return {threadId, latest, from: str(item.from) ?? 'Someone', where: str(item.where) ?? 'Email', lastAt, why};
}

/** What a look answered, or null when it is not the JSON asked for. */
export function parseLook(text: string): LookAnswer | null {
    const json = jsonOf(text);
    if (!json || (json.slack === undefined && json.gmail === undefined)) return null;
    const read: Record<Service, boolean> = {slack: json.slack === 'ok', gmail: json.gmail === 'ok'};
    const waiting: WaitingThread[] = [];
    const seen = new Set<string>();
    for (const item of Array.isArray(json.waiting) ? (json.waiting as Record<string, unknown>[]) : []) {
        if (typeof item !== 'object' || item === null) continue;
        const thread = parseThread(item);
        // A service that was not read cannot have found anything.
        if (!thread || !read[thread.service]) continue;
        const key = threadKey(thread);
        if (seen.has(key)) continue;
        seen.add(key);
        waiting.push(thread);
    }
    const finished = new Map<string, FinishedThread>();
    for (const item of Array.isArray(json.finished) ? (json.finished as Record<string, unknown>[]) : []) {
        if (typeof item !== 'object' || item === null || !read.gmail) continue;
        const thread = parseFinished(item);
        // A thread that also waits on the user is not finished.
        if (!thread || seen.has(gmailKey(thread.threadId))) continue;
        finished.set(thread.threadId, thread);
    }
    const latest = new Map<string, string>();
    const leftInbox = new Set<string>();
    for (const item of Array.isArray(json.latest) ? (json.latest as Record<string, unknown>[]) : []) {
        const key = str(item?.key);
        const id = str(item?.latest);
        if (key && id && read[key.startsWith('gmail:') ? 'gmail' : 'slack']) latest.set(key, id);
        if (key?.startsWith('gmail:') && read.gmail && item.inInbox === false) leftInbox.add(key);
    }
    for (const thread of finished.values()) latest.set(gmailKey(thread.threadId), thread.latest);
    // A thread found waiting carries its own latest message too.
    for (const thread of waiting) latest.set(threadKey(thread), thread.latest);
    return {read, waiting, finished: [...finished.values()], leftInbox, latest};
}

// ── Draft ──

/**
 * What a draft knows of the calendar: `can-ask` when Patsy may be asked,
 * `cannot-ask` when she is not hired, then `answered` (her answer is in the
 * data block) or `no-answer`. A draft asks at most once.
 */
export type CalendarHelp = 'can-ask' | 'cannot-ask' | 'answered' | 'no-answer';

/** A question to Patsy is cut at this many characters. */
const QUESTION_CHARS = 500;

const CALENDAR_LINES: Readonly<Record<CalendarHelp, readonly string[]>> = {
    'can-ask': [
        '',
        "When the reply depends on the user's calendar (they ask for a date or a time, or whether the user is free),",
        'do not guess and do not leave it open: ask Patsy, who reads the calendar, one question first.',
        'Make it complete, as she does not see the thread: which days, how long, and any limits they gave, with full dates.',
        'To ask her, answer with only this JSON instead: {"ask": "<your question>"}',
    ],
    'cannot-ask': [],
    answered: [
        '',
        "Patsy, who reads the user's calendar, answered your question; it is at the end of the data block.",
        'Use only the times she gives, and never say why the user is not free at another time.',
    ],
    'no-answer': [
        '',
        "The user's calendar could not be read, so leave any date or time for the user to fill in, in brackets.",
    ],
};

/** The draft's prompt; the thread goes in its data (`threadData`). */
export function draftPrompt(
    thread: Pick<WaitingThread, 'service' | 'from' | 'where' | 'summary'>,
    calendar: CalendarHelp = 'cannot-ask',
): string {
    const place = thread.service === 'slack' ? `on Slack (${thread.where})` : `by email ("${thread.where}")`;
    return [
        `${thread.from} is waiting on the user's answer ${place}. The thread is in the data block.`,
        "Write the reply the user would send, in the user's own voice (your memory has how they write): short,",
        'plain, answering what was asked. Do not make up facts, dates or promises the thread does not support;',
        'when the user has to fill something in, say so in brackets. No greeting line on Slack. Plain text, no Markdown, for email.',
        'You may read the full thread with your read tools. Never send anything.',
        '',
        'Answer with only this JSON: {"reply": "<the reply text>"}',
        'or, when no reply is needed after all: {"reply": null, "why": "<one line>"}',
        ...CALENDAR_LINES[calendar],
    ].join('\n');
}

/** The thread as a draft reads it. */
export function threadData(messages: readonly ThreadMessage[]): string {
    return messages.map((m) => `${m.from}${m.at ? ` (${m.at})` : ''}:\n${m.text}`).join('\n\n');
}

/** A draft's data once Patsy answered: the thread, then what was asked and what she said. */
export function answeredData(thread: string, question: string, answer: string): string {
    return `${thread}\n\n--- Your question to Patsy ---\n${question}\n\n--- Patsy's answer ---\n${answer}`;
}

/** The prompt of a Change: the reply as it stands and what the user wants changed. */
export function redraftPrompt(draft: ReplyDraft, instruction: string, calendar: CalendarHelp = 'cannot-ask'): string {
    return [
        draftPrompt({service: draft.service, from: draft.from, where: draft.where, summary: ''}, calendar),
        '',
        'You drafted this reply before:',
        draft.text,
        '',
        `The user asks you to change it: ${instruction.trim()}`,
        'Answer with the whole new reply in the same JSON.',
    ].join('\n');
}

/** The reply in a draft's answer; null when there is none or it is not the JSON asked for. */
export function parseReply(text: string): string | null {
    const json = jsonOf(text);
    if (!json) return null;
    return typeof json.reply === 'string' && json.reply.trim() ? json.reply.trim() : null;
}

/** The question for Patsy in a draft's answer; null when it asks none. */
export function parseAsk(text: string): string | null {
    return str(jsonOf(text)?.ask)?.slice(0, QUESTION_CHARS) ?? null;
}

const PATSY_SAID = ' · Patsy: ';

/** A note's detail with what Patsy answered, in place of an earlier answer of hers. */
export function withPatsysAnswer(detail: string, answer: string): string {
    return `${detail.split(PATSY_SAID)[0]}${PATSY_SAID}${answer}`;
}

/** The draft a note carries for a thread and its reply. */
export function replyDraft(thread: WaitingThread, text: string): ReplyDraft {
    return {
        service: thread.service,
        channel: thread.channel,
        threadTs: thread.threadTs,
        threadId: thread.threadId,
        replyTo: thread.service === 'gmail' ? thread.latest : null,
        from: thread.from,
        where: thread.where,
        text,
        messages: thread.messages,
    };
}

/** A note's draft read back as a reply, or null when it is not one. */
export function asReplyDraft(value: unknown): ReplyDraft | null {
    if (typeof value !== 'object' || value === null) return null;
    const draft = value as Partial<ReplyDraft>;
    if (draft.service !== 'slack' && draft.service !== 'gmail') return null;
    if (typeof draft.text !== 'string' || !draft.text.trim()) return null;
    if (draft.service === 'slack' && typeof draft.channel !== 'string') return null;
    if (draft.service === 'gmail' && typeof draft.replyTo !== 'string') return null;
    return {
        service: draft.service,
        channel: draft.channel ?? null,
        threadTs: draft.threadTs ?? null,
        threadId: draft.threadId ?? null,
        replyTo: draft.replyTo ?? null,
        from: typeof draft.from === 'string' ? draft.from : 'Someone',
        where: typeof draft.where === 'string' ? draft.where : '',
        text: draft.text,
        messages: Array.isArray(draft.messages) ? draft.messages : [],
    };
}

/** The note's title: "Reply to Sam in #release", "Reply to Sam: Invoice March". */
export function replyTitle(thread: Pick<WaitingThread, 'service' | 'from' | 'where'>): string {
    return thread.service === 'slack'
        ? `Reply to ${thread.from} in ${thread.where}`
        : `Reply to ${thread.from}: ${thread.where}`;
}

// ── Archive ──

/**
 * An archive note's source key. Not the thread's own (`threadKey`), so a
 * reply sent or refused at the same message does not rule the suggestion out.
 */
export function archiveKey(threadId: string): string {
    return `${gmailKey(threadId)}:archive`;
}

/** Whether a finished thread has been quiet long enough at `now` to suggest archiving it. */
export function quietLongEnough(thread: FinishedThread, now: number, hours: WorkingHours): boolean {
    return waitedWorkingHours(thread.lastAt, now, ARCHIVE_QUIET_HOURS, hours);
}

/** The note's title: "Archive the thread with Alex: Invoice March". */
export function archiveTitle(thread: Pick<FinishedThread, 'from' | 'where'>): string {
    return `Archive the thread with ${thread.from}: ${thread.where}`;
}

/** A note's draft read back as an archive suggestion, or null when it is not one. */
export function asArchiveDraft(value: unknown): ArchiveDraft | null {
    if (typeof value !== 'object' || value === null) return null;
    const draft = value as Partial<ArchiveDraft>;
    if (draft.action !== 'archive') return null;
    if (typeof draft.threadId !== 'string' || !draft.threadId) return null;
    if (typeof draft.latest !== 'string' || !draft.latest) return null;
    return {action: 'archive', threadId: draft.threadId, latest: draft.latest};
}

/**
 * The tools an archive run gets: its one write tool, and the read that shows
 * whether a newer message came in, which archiving would hide.
 */
export const ARCHIVE_RUN_TOOLS: readonly string[] = [GMAIL_THREAD_TOOL, GMAIL_ARCHIVE_TOOL];

/** The archive run's prompt; the thread's ids go in its data (`archiveData`). */
export function archivePrompt(): string {
    return [
        'The user approved archiving one Gmail thread. The data block has its threadId and latest, the id of its last message.',
        `1. Call ${GMAIL_THREAD_TOOL} once with that threadId.`,
        '2. If the id of the last message in the thread is not exactly latest, stop: change nothing and answer',
        '   {"sent": false, "why": "A newer message came in, so the thread stays in the inbox."}',
        `3. Otherwise call ${GMAIL_ARCHIVE_TOOL} exactly once with that threadId and labelIds ["INBOX"], no other label.`,
        'Call no other tool except ToolSearch to load these.',
        '',
        'Then answer with only this JSON: {"sent": true, "link": null}',
        'or, when a call failed or was refused: {"sent": false, "why": "<the error>"}',
    ].join('\n');
}

export function archiveData(draft: ArchiveDraft): string {
    return JSON.stringify({threadId: draft.threadId, latest: draft.latest});
}

// ── Send ──

/** The one tool a send calls, and exactly what it passes. */
export interface SendCall {
    readonly tool: string;
    readonly input: Readonly<Record<string, string>>;
}

/** The call that sends exactly the draft's text, in its thread. */
export function sendCall(draft: ReplyDraft): SendCall {
    if (draft.service === 'gmail') {
        return {tool: GMAIL_REPLY_TOOL, input: {messageId: draft.replyTo ?? '', body: draft.text}};
    }
    const input: Record<string, string> = {channel_id: draft.channel ?? '', message: draft.text};
    if (draft.threadTs) input.thread_ts = draft.threadTs;
    return {tool: SLACK_SEND_TOOL, input};
}

/** The send run's prompt; the call's input goes in its data, as JSON. */
export function sendPrompt(call: SendCall): string {
    return [
        `Call the tool ${call.tool} exactly once. Its input is the JSON object in the data block:`,
        'pass every field exactly as it is there, character for character, adding nothing and changing nothing.',
        'The user approved this message word for word. Call no other tool except ToolSearch to load it.',
        '',
        'Then answer with only this JSON: {"sent": true, "link": "<the sent message permalink or viewUrl, or null>"}',
        'or, when the call failed or was refused: {"sent": false, "why": "<the error>"}',
    ].join('\n');
}

/** What a send run said happened. */
export type SendAnswer =
    {readonly sent: true; readonly link: string | null} | {readonly sent: false; readonly why: string};

export function parseSend(text: string, notSent = 'The reply was not sent.'): SendAnswer | null {
    const json = jsonOf(text);
    if (!json || typeof json.sent !== 'boolean') return null;
    if (json.sent)
        return {sent: true, link: str(json.link) && /^https:\/\//.test(str(json.link)!) ? str(json.link) : null};
    return {sent: false, why: str(json.why) ?? notSent};
}

// ── Stale ──

/**
 * Whether a note for this thread is stale after a look: the look read the
 * thread and its latest message is not the one the note was made for. Not
 * read means not known, never stale.
 */
export function threadMovedOn(
    source: {readonly key: string; readonly version: string | null},
    latest: ReadonlyMap<string, string>,
): boolean {
    const now = latest.get(source.key);
    return now !== undefined && source.version !== null && now !== source.version;
}
