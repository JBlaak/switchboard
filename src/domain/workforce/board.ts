/**
 * The board (#573): what its For you view and the sidebar Workforce line say,
 * and what a key does on it. Pure, so it is tested in node; the board page
 * and the sidebar line draw it. Its other view, Done today, is `done.ts`.
 *
 * - **For you**: the notes for you, newest first, and the memory changes
 *   still waiting for Keep, Edit or Only this once on notes answered today
 *   (No, because… and Take over leave the note done, and the worker's
 *   proposed change arrives on it afterwards).
 * - **Tonight**: the Schedule manager's runs due tonight, when its facts are
 *   in, quiet under the notes.
 */
import {asArchiveDraft} from './correspondent';
import {isTalkNote} from './desk';
import {isMemoryNote} from './notes';
import {isStoryNote} from './review-story';
import {canPrepare} from './review-view';
import {secretaryYesLabel} from './secretary';
import type {BreakState} from './break';
import type {JobId} from './catalogue';
import type {Note} from './notes';

/** A prepared note's Yes, as its job says it. */
export function yesLabel(job: JobId): string {
    switch (job) {
        case 'reviewer':
            return 'Post review';
        case 'correspondent':
            return 'Send reply';
        case 'secretary':
            return 'Send response';
        case 'runner':
            return 'Start';
        default:
            return 'Yes';
    }
}

/** A note's Yes: its job's, unless the draft says otherwise (a Secretary prep note is only Done, Pattie may suggest to archive). */
export function noteYesLabel(note: Pick<Note, 'worker' | 'draft'>): string {
    if (note.worker === 'secretary') return secretaryYesLabel(note.draft) ?? yesLabel(note.worker);
    if (isArchiveNote(note)) return 'Archive';
    return yesLabel(note.worker);
}

export function isArchiveNote(note: Pick<Note, 'worker' | 'draft'>): boolean {
    return note.worker === 'correspondent' && asArchiveDraft(note.draft) !== null;
}

/** Whether Change makes sense: an archive suggestion has nothing to redraft, only Yes or No. */
export function canChange(note: Pick<Note, 'worker' | 'draft'>): boolean {
    return !isArchiveNote(note);
}

/** What answers a note on the board: a prepared note's four, a Needs you note's three, a review story's, or a memory change's. */
export type NoteActions = 'prepared' | 'needs-you' | 'story' | 'memory';

export function noteActions(note: Note): NoteActions {
    if (isMemoryNote(note)) return 'memory';
    if (isStoryNote(note.draft)) return 'story';
    return note.kind === 'prepared' ? 'prepared' : 'needs-you';
}

/** Notes answered today whose proposed memory change still waits for an answer, newest first. */
export function toRemember(doneToday: readonly Note[]): Note[] {
    return doneToday.filter((note) => note.memoryDiff !== null);
}

/** What made the worker propose a memory change: "from your No, because…". */
export function memoryCause(note: Note): string {
    if (isTalkNote(note)) return 'told at the desk';
    if (isMemoryNote(note)) return 'tidying up';
    if (note.outcome === 'dropped') return 'from your No, because…';
    if (note.outcome === 'taken-over') return 'from your Take over';
    if (note.changes.length > 0) return 'from your Change';
    return 'from your answer';
}

/** One line of the unified diff, as the memory block draws it. */
export interface DiffRow {
    readonly tone: 'add' | 'remove' | 'context' | 'meta';
    readonly text: string;
}

export function diffRows(diff: string): DiffRow[] {
    const lines = diff.replace(/\n$/, '').split('\n');
    return lines.map((text): DiffRow => {
        if (text.startsWith('+++') || text.startsWith('---') || text.startsWith('@@')) return {tone: 'meta', text};
        if (text.startsWith('+')) return {tone: 'add', text};
        if (text.startsWith('-')) return {tone: 'remove', text};
        return {tone: 'context', text};
    });
}

/** `HH:MM`, local time. */
export function clock(at: number): string {
    const date = new Date(at);
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Why the break, short: "on battery", "until 08:00". */
export function breakReason(pause: BreakState): string {
    if (pause.reason === 'vacation') return 'until you bring them back';
    if (pause.reason === 'battery') return 'on battery';
    return pause.until !== null ? `until ${clock(pause.until)}` : 'by hand';
}

/** The sidebar line's second line during a break: "On a break · on battery"; null when there is none. */
export function breakLine(pause: BreakState): string | null {
    if (pause.reason === 'vacation') return 'On vacation';
    return pause.on ? `On a break · ${breakReason(pause)}` : null;
}

/** The break card's explanation on the board. */
export function breakExplanation(pause: BreakState): string {
    if (pause.reason === 'vacation')
        return 'Only Pax is in, landing pull requests. The others start their work again when you bring them back.';
    if (pause.reason === 'battery') return 'Your Mac is on battery. They pick up again when you plug in.';
    return pause.until !== null
        ? `They pick up again at ${clock(pause.until)}, or when you call them back.`
        : 'They pick up again when you call them back.';
}

/** "3 notes for you", "Nothing for you". */
export function notesLine(count: number): string {
    if (count === 0) return 'Nothing for you';
    return count === 1 ? '1 note for you' : `${count} notes for you`;
}

/** One of tonight's runs, for the Tonight column. */
export interface TonightRun {
    readonly key: string;
    readonly at: number;
    readonly name: string;
}

/** A schedule as far as Tonight needs it. */
export interface TonightSchedule {
    readonly key: string;
    readonly nextRunAt: number | null;
    readonly settings: {readonly name: string; readonly enabled: boolean};
}

/** The schedules on and due in `window`, soonest first. */
export function tonightRuns(
    schedules: readonly TonightSchedule[],
    window: {readonly start: number; readonly end: number},
    now: number,
): TonightRun[] {
    const from = Math.max(window.start, now);
    return schedules
        .filter((s) => s.settings.enabled && s.nextRunAt !== null && s.nextRunAt >= from && s.nextRunAt < window.end)
        .map((s) => ({key: s.key, at: s.nextRunAt!, name: s.settings.name}))
        .sort((a, b) => a.at - b.at);
}

/** The board's two views: what waits for you, and what each worker finished today. */
export type BoardView = 'for-you' | 'done';

/** What a key does on the board, for the chosen note. */
export type BoardKeyAction =
    | {readonly kind: 'step'; readonly step: 1 | -1}
    | {readonly kind: 'view'; readonly view: BoardView}
    | {
          readonly kind:
              'yes' | 'change' | 'no' | 'takeOver' | 'open' | 'dismiss' | 'snooze' | 'openReview' | 'land' | 'prepare';
          readonly noteId: string;
      };

/** The letters the board keeps for itself, even with no note chosen: N is No, never a quick session. */
export const BOARD_LETTERS: ReadonlySet<string> = new Set([
    'j',
    'k',
    'y',
    'c',
    'n',
    't',
    'o',
    'd',
    's',
    'l',
    'p',
    '1',
    '2',
]);

/**
 * A key on the board: 1 For you, 2 Done today; J/K (or ↓/↑) move through the notes for you; on a
 * prepared note Y yes, C change, N no, T take over, D dismiss; on a Needs
 * you note O (or ⏎) open, T take over, D dismiss; on a review story O (or ⏎)
 * open its page, L land it (the user's own PR), P prepare it (when it is not),
 * D dismiss. S snoozes any of these. A memory note takes none of them: its
 * buttons answer it.
 */
export function boardKeyAction(key: string, note: Note | null): BoardKeyAction | null {
    if (key === 'j' || key === 'ArrowDown') return {kind: 'step', step: 1};
    if (key === 'k' || key === 'ArrowUp') return {kind: 'step', step: -1};
    if (key === '1') return {kind: 'view', view: 'for-you'};
    if (key === '2') return {kind: 'view', view: 'done'};
    if (!note) return null;
    const actions = noteActions(note);
    if (actions === 'memory') return null;
    if (key === 's') return {kind: 'snooze', noteId: note.id};
    if (isStoryNote(note.draft)) {
        if (key === 'o' || key === 'Enter') return {kind: 'openReview', noteId: note.id};
        if (key === 'l') return note.draft.owner === 'own' ? {kind: 'land', noteId: note.id} : null;
        if (key === 'p') return canPrepare(note.draft) && !note.redrafting ? {kind: 'prepare', noteId: note.id} : null;
        return key === 'd' ? {kind: 'dismiss', noteId: note.id} : null;
    }
    if (key === 't') return {kind: 'takeOver', noteId: note.id};
    if (key === 'd') return {kind: 'dismiss', noteId: note.id};
    if (actions === 'prepared') {
        if (key === 'y') return note.redrafting ? null : {kind: 'yes', noteId: note.id};
        if (key === 'c') return !canChange(note) ? null : {kind: 'change', noteId: note.id};
        if (key === 'n') return {kind: 'no', noteId: note.id};
        return null;
    }
    if (key === 'o' || key === 'Enter') return note.sessionId ? {kind: 'open', noteId: note.id} : null;
    return null;
}

/** The key legend: what the letters do on the chosen note. */
export function boardKeys(note: Note | null): readonly (readonly [key: string, does: string])[] {
    const actions = note ? noteActions(note) : 'memory';
    if (note && isStoryNote(note.draft)) {
        return [
            ['O', 'open'],
            ...(note.draft.owner === 'own' ? [['L', 'land it'] as const] : []),
            ...(canPrepare(note.draft) ? [['P', 'prepare it'] as const] : []),
            ['S', 'snooze'],
            ['D', 'dismiss'],
        ];
    }
    if (actions === 'prepared') {
        return [
            ['Y', 'yes'],
            ['C', 'change'],
            ['N', 'no, because…'],
            ['T', 'take over'],
            ['S', 'snooze'],
            ['D', 'dismiss'],
        ];
    }
    if (actions === 'needs-you') {
        return [
            ['O', 'open'],
            ['T', 'take over'],
            ['S', 'snooze'],
            ['D', 'dismiss'],
        ];
    }
    return [];
}

/** The next note's id from `current`, J/K style: the first when none is chosen, kept at the ends. */
export function stepNote(ids: readonly string[], current: string | null, step: 1 | -1): string | null {
    if (ids.length === 0) return null;
    const at = current === null ? -1 : ids.indexOf(current);
    if (at === -1) return step === 1 ? ids[0]! : ids[ids.length - 1]!;
    return ids[Math.min(ids.length - 1, Math.max(0, at + step))]!;
}

/**
 * The note to show after the list changed: the chosen one while it is there;
 * once it was answered, the one that came after it, else the one before; the
 * first when nothing was chosen.
 */
export function keptChoice(before: readonly string[], now: readonly string[], chosen: string | null): string | null {
    if (chosen !== null && now.includes(chosen)) return chosen;
    const at = chosen === null ? -1 : before.indexOf(chosen);
    if (at !== -1) {
        const near = [...before.slice(at + 1), ...before.slice(0, at).reverse()].find((id) => now.includes(id));
        if (near) return near;
    }
    return now[0] ?? null;
}
