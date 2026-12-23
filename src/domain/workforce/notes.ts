/**
 * A note's life (#568, decision #559): the items workers put on the board.
 *
 * A note is either prepared work waiting for the user's yes (`prepared`: a
 * drafted review, reply or fix) or something stuck that needs the user
 * (`needs-you`). It stays **for you** until it is answered, then it is
 * **done** with how it ended:
 *
 * - `sent`: Yes; the worker sent exactly the stored draft, `sentLink` is
 *   what it sent (a review, a message), when there is one to link to.
 * - `dropped`: No, because…; `reason` is the user's.
 * - `taken-over`: Take over; its session moved to the user's own list.
 * - `stale`: its source moved on (a PR merged, a thread answered elsewhere):
 *   "no longer needed".
 * - `dismissed`: put away without an answer, so the worker learns nothing;
 *   it comes back when its source changes (`placeNote`).
 *
 * Change keeps the note for you: the instruction is stored and the worker
 * redrafts the same note (`redrafting` until it does).
 *
 * Snooze keeps the note for you but off the board until a time
 * (`snoozedUntil`): the same times a session is snoozed to, and as with a
 * session only the time, or Wake, brings it back. It can still be answered,
 * brought up to date or go stale meanwhile; ending it ends the snooze.
 *
 * A note can carry a proposed change to the worker's memory (`memoryDiff`,
 * #571): after No because, Change or Take over, or a whole note of its own
 * when a memory file wants tidying (a **memory note**, source `memory:…`).
 * Keep, Edit or Only this once answers it (`memoryAnswered`).
 *
 * Done today is the done notes answered since local midnight: it clears at
 * the first look after midnight, and the notes themselves stay in SQLite for
 * the desks' history. Times are epoch ms.
 */
import {isSnoozed} from '../session/snooze';
import type {JobId} from './catalogue';
import type {HuddleLine} from './huddle';

export type NoteKind = 'prepared' | 'needs-you';
export type NoteState = 'for-you' | 'done';
export type NoteOutcome = 'sent' | 'dropped' | 'taken-over' | 'stale' | 'dismissed';

/**
 * What a note is about, for staleness and for not putting the same work up
 * twice: `key` names the thing (`pr:owner/repo#12`, a thread), `version`
 * what it was when the note was made (a head commit, the last message), or
 * null when the job does not track one.
 */
export interface SourceRef {
    readonly key: string;
    readonly version: string | null;
}

/** A proposed change to one of the worker's memory files (#571), as a unified diff. */
export interface MemoryDiff {
    /** The file's name in the worker's folder: `general.md`, `owner-repo.md`. */
    readonly file: string;
    readonly diff: string;
}

/** Where a memory note's source key starts: `memory:<worker>/<file>`. */
export const MEMORY_SOURCE_PREFIX = 'memory:';

/** One Change the user asked for. */
export interface NoteChange {
    readonly instruction: string;
    readonly at: number;
}

export interface Note {
    readonly id: string;
    readonly worker: JobId;
    readonly kind: NoteKind;
    readonly title: string;
    readonly detail: string;
    /**
     * The prepared work, as the job shaped it (a review's comments and
     * verdict, a reply's text): opaque here, JSON in the store. Yes hands
     * exactly this to the job's `send`.
     */
    readonly draft: unknown;
    readonly source: SourceRef | null;
    /** The worker's session that made it, if it ran in one. */
    readonly sessionId: string | null;
    readonly createdAt: number;
    /** When it was answered or went stale; null while it is for you. */
    readonly answeredAt: number | null;
    readonly state: NoteState;
    /** How it ended; null while it is for you. */
    readonly outcome: NoteOutcome | null;
    /** What was sent, on `sent`, when there is a page for it. */
    readonly sentLink: string | null;
    /** The user's No, because…, or "no longer needed" on `stale`. */
    readonly reason: string | null;
    /** Every Change asked for, oldest first. */
    readonly changes: readonly NoteChange[];
    /** A Change was asked for and the worker has not redrafted yet. */
    readonly redrafting: boolean;
    /** A memory change waiting for Keep, Edit or Only this once; null when there is none. */
    readonly memoryDiff: MemoryDiff | null;
    /** What the hires said to each other to make it; absent or null when it asked nobody. */
    readonly huddle?: readonly HuddleLine[] | null;
    /** The ISO time it is snoozed until, like a session's; absent or null when it is not. */
    readonly snoozedUntil?: string | null;
}

/** What a worker puts up. */
export interface NoteInput {
    readonly worker: JobId;
    readonly kind: NoteKind;
    readonly title: string;
    readonly detail: string;
    readonly draft: unknown;
    readonly source: SourceRef | null;
    readonly sessionId: string | null;
    /** A memory change it carries (a tidy-up); left out keeps the one a note already has. */
    readonly memoryDiff?: MemoryDiff | null;
    /** Goes up as a new note when the last one went stale at this same version: a PR can ask again. */
    readonly afterStale?: boolean;
    /** What the hires said to each other to make it. */
    readonly huddle?: readonly HuddleLine[] | null;
}

/** What `stale` notes say. */
export const NO_LONGER_NEEDED = 'No longer needed';

export type NoteResult = {readonly ok: true; readonly note: Note} | {readonly error: string};

/**
 * Where a put-up note goes, against the notes there are:
 *
 * - `new`: nothing about its source yet (or its source moved on since an
 *   answered one): a new note;
 * - `updated`: a note about the same source is still for you: it takes the
 *   new content and keeps its id and place;
 * - `unchanged`: the same source, at the same version, was answered already:
 *   nothing goes up, so a No is not asked again. One that went stale was not
 *   answered, but only an `afterStale` input comes back from that (`new`);
 * - a dismissed note whose source changed comes back (`updated`).
 */
export type Placement =
    | {readonly kind: 'new'; readonly note: Note}
    | {readonly kind: 'updated'; readonly note: Note}
    | {readonly kind: 'unchanged'; readonly note: Note};

export function placeNote(existing: readonly Note[], input: NoteInput, id: string, now: number): Placement {
    const same = input.source
        ? existing
              .filter((note) => note.worker === input.worker && note.source?.key === input.source!.key)
              .sort((a, b) => b.createdAt - a.createdAt)[0]
        : undefined;
    const content = {
        kind: input.kind,
        title: input.title,
        detail: input.detail,
        draft: input.draft,
        source: input.source,
        sessionId: input.sessionId ?? same?.sessionId ?? null,
        memoryDiff: input.memoryDiff !== undefined ? input.memoryDiff : (same?.memoryDiff ?? null),
        ...(input.huddle || same?.huddle ? {huddle: input.huddle ?? null} : {}),
    };
    if (same?.state === 'for-you') return {kind: 'updated', note: {...same, ...content, redrafting: false}};
    const again = input.afterStale === true && same?.outcome === 'stale';
    if (same && !again && same.source?.version === input.source?.version) return {kind: 'unchanged', note: same};
    if (same?.outcome === 'dismissed') {
        return {
            kind: 'updated',
            note: {...same, ...content, state: 'for-you', outcome: null, answeredAt: null, redrafting: false},
        };
    }
    return {
        kind: 'new',
        note: {
            id,
            worker: input.worker,
            ...content,
            createdAt: now,
            answeredAt: null,
            state: 'for-you',
            outcome: null,
            sentLink: null,
            reason: null,
            changes: [],
            redrafting: false,
        },
    };
}

function forYou(note: Note): string | null {
    return note.state === 'for-you' ? null : 'That note was answered already.';
}

function done(note: Note, outcome: NoteOutcome, now: number, extra: Partial<Note> = {}): Note {
    const awake = note.snoozedUntil ? {snoozedUntil: null} : {};
    return {...note, ...awake, ...extra, state: 'done', outcome, answeredAt: now, redrafting: false};
}

/** Yes went through: the worker sent the draft, `link` is what it sent. */
export function sent(note: Note, link: string | null, now: number): NoteResult {
    const refused = forYou(note) ?? (note.kind === 'prepared' ? null : 'A Needs you note has nothing to send.');
    return refused ? {error: refused} : {ok: true, note: done(note, 'sent', now, {sentLink: link})};
}

/** The user did it themselves, from the note's own page (landed the PR, posted the review); `link` is where it went. */
export function handled(note: Note, link: string | null, now: number): NoteResult {
    const refused = forYou(note);
    return refused ? {error: refused} : {ok: true, note: done(note, 'sent', now, {sentLink: link})};
}

/** Whether Yes may go to the worker now: a prepared note, for you, not being redrafted. */
export function canSend(note: Note): string | null {
    if (note.state !== 'for-you') return 'That note was answered already.';
    if (note.kind !== 'prepared') return 'A Needs you note has nothing to send.';
    if (note.redrafting) return 'It is being redrafted; wait for the new draft.';
    if (isMemoryNote(note)) return 'Keep or Edit the memory change instead.';
    return null;
}

/** A note that is only a memory change (a tidy-up): Keep, Edit or Only this once answer it, not Yes. */
export function isMemoryNote(note: Note): boolean {
    return note.source?.key.startsWith(MEMORY_SOURCE_PREFIX) === true;
}

/** A memory change proposed on the note (or taken away, with null). */
export function withMemoryDiff(note: Note, memoryDiff: MemoryDiff | null): Note {
    return {...note, memoryDiff};
}

/**
 * Keep, Edit or Only this once answered the note's memory change: it is gone
 * from the note, and a memory note that was for you is done with it (`sent`
 * when kept, `dropped` when only this once).
 */
export function memoryAnswered(note: Note, kept: boolean, now: number): NoteResult {
    if (!note.memoryDiff) return {error: 'There is no memory change on that note.'};
    const cleared = withMemoryDiff(note, null);
    if (!isMemoryNote(note) || note.state !== 'for-you') return {ok: true, note: cleared};
    return {ok: true, note: done(cleared, kept ? 'sent' : 'dropped', now)};
}

/** Change: the instruction is kept and the note stays for you while the worker redrafts. */
export function changed(note: Note, instruction: string, now: number): NoteResult {
    const text = instruction.trim();
    if (!text) return {error: 'Say what to change.'};
    const refused = forYou(note) ?? (note.kind === 'prepared' ? null : 'A Needs you note has no draft to change.');
    if (refused) return {error: refused};
    return {ok: true, note: {...note, changes: [...note.changes, {instruction: text, at: now}], redrafting: true}};
}

/** The worker redrafted after a Change: the same note, its new draft, and what was said for it when anything was. */
export function redrafted(
    note: Note,
    draft: unknown,
    detail: string | null,
    huddle: readonly HuddleLine[] | null = null,
): NoteResult {
    const refused = forYou(note);
    if (refused) return {error: refused};
    return {
        ok: true,
        note: {...note, draft, detail: detail ?? note.detail, redrafting: false, ...(huddle ? {huddle} : {})},
    };
}

/** No, because…: dropped, with the user's reason. */
export function dropped(note: Note, reason: string, now: number): NoteResult {
    const refused = forYou(note);
    if (refused) return {error: refused};
    return {ok: true, note: done(note, 'dropped', now, {reason: reason.trim() || null})};
}

/** Take over: done, and its session is the user's from now on. */
export function takenOver(note: Note, now: number): NoteResult {
    const refused = forYou(note);
    return refused ? {error: refused} : {ok: true, note: done(note, 'taken-over', now)};
}

/** Dismiss: put away, unanswered, until its source changes. */
export function dismissed(note: Note, now: number): NoteResult {
    const refused = forYou(note);
    return refused ? {error: refused} : {ok: true, note: done(note, 'dismissed', now)};
}

/** Snooze: off the board until `until` (an ISO time); null wakes it. */
export function snoozed(note: Note, until: string | null): NoteResult {
    const refused = forYou(note);
    return refused ? {error: refused} : {ok: true, note: {...note, snoozedUntil: until}};
}

/** Its source moved on: done as "no longer needed". */
export function wentStale(note: Note, now: number): NoteResult {
    const refused = forYou(note);
    return refused ? {error: refused} : {ok: true, note: done(note, 'stale', now, {reason: NO_LONGER_NEEDED})};
}

/** Local midnight before `now`. */
export function startOfDay(now: number): number {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    return day.getTime();
}

/** The notes for you, newest first, without the ones still snoozed. */
export function notesForYou(notes: readonly Note[], now: number): Note[] {
    return notes
        .filter((note) => note.state === 'for-you' && !isSnoozed(note.snoozedUntil, now))
        .sort((a, b) => b.createdAt - a.createdAt);
}

/** The notes for you still snoozed, the first to wake first. */
export function snoozedNotes(notes: readonly Note[], now: number): Note[] {
    return notes
        .filter((note) => note.state === 'for-you' && isSnoozed(note.snoozedUntil, now))
        .sort((a, b) => Date.parse(a.snoozedUntil!) - Date.parse(b.snoozedUntil!));
}

/** Done today: answered since local midnight, newest first. Earlier ones are only history. */
export function doneToday(notes: readonly Note[], now: number): Note[] {
    const since = startOfDay(now);
    return notes
        .filter((note) => note.state === 'done' && note.answeredAt !== null && note.answeredAt >= since)
        .sort((a, b) => b.answeredAt! - a.answeredAt!);
}
