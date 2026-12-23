/**
 * A worker's desk (#574, decisions #559–#561), as pure rules: its share in
 * words and as the user types it, the "How <name> works" facts, the lines of
 * its history, and talking to it.
 *
 * **Talking.** The user's message goes to the worker as a look with its
 * memory files in the data block. The look answers JSON: what to say back,
 * and, when the message was an instruction that should hold from now on, the
 * lines to take out of and add to one of its files. That change becomes a
 * memory note (`talkSourceKey`), answered like any other: Keep, Edit, Only
 * this once.
 */
import {asArchiveDraft} from './correspondent';
import {outOfShareLabel} from './budget';
import {JOB_CADENCE_MS} from './cadence';
import {isNewJob, jobSpec} from './catalogue';
import {isSnoozed} from '../session/snooze';
import {GENERAL_FILE, keptRules} from './memory';
import {MEMORY_SOURCE_PREFIX} from './notes';
import {DRAFT_MODEL, LOOK_MODEL, jobConnectors} from './runs';
import {weekUseLabel} from './ledger';
import type {JobId, Share} from './catalogue';
import type {MemoryFile} from './memory';
import type {Note} from './notes';
import type {WorkerView} from './view';

// ── The share ──

/** "≈ 5% of the week", "No limit", "Not metered". */
export function shareLabel(share: Share): string {
    if (share.kind === 'percent') return `≈ ${share.percent}% of the week`;
    return share.kind === 'no-limit' ? 'No limit' : 'Not metered';
}

/** What the desk's share picker offers: a percent, No limit, and Not metered for a manager still on it. */
export type ShareChoice = 'percent' | 'no-limit' | 'today';

export function shareChoices(job: JobId, current: Share): ShareChoice[] {
    // Pa's `today` is the schedules' own week caps, replaced by its share once the office shows.
    const today = jobSpec(job).manager && job !== 'schedule' && current.kind === 'today';
    return today ? ['percent', 'no-limit', 'today'] : ['percent', 'no-limit'];
}

/** The share the user picked: a percent typed as text (1–100), or No limit / Not metered. */
export function shareFrom(choice: ShareChoice, percentText: string): Share | {readonly error: string} {
    if (choice === 'no-limit') return {kind: 'no-limit'};
    if (choice === 'today') return {kind: 'today'};
    const text = percentText.trim().replace(/%$/, '').trim();
    const percent = Number(text);
    if (!text || !Number.isFinite(percent)) return {error: 'Type a percent of the week, like 5.'};
    if (percent <= 0 || percent > 100) return {error: 'A share is more than 0% and at most 100% of the week.'};
    return {kind: 'percent', percent: Math.round(percent * 10) / 10};
}

/** This week's use, or what stops it: "≈ 2% of the week", "Out of share till Mon". */
export function weekLine(worker: Pick<WorkerView, 'used' | 'outOfShare' | 'outOfShareUntil'>): string {
    const used = worker.used ? weekUseLabel(worker.used) : 'Nothing yet';
    if (!worker.outOfShare) return used;
    const stop = outOfShareLabel(worker.outOfShareUntil);
    return worker.outOfShare === 'cap' ? `${used} · ${stop}: the workforce cap is reached` : `${used} · ${stop}`;
}

/** How full the share is, 0–1, for the bar; null when there is no percent to fill. */
export function shareFill(worker: Pick<WorkerView, 'share' | 'used'>): number | null {
    if (worker.share.kind !== 'percent' || worker.used?.kind !== 'percent') return null;
    return Math.max(0, Math.min(1, worker.used.percent / worker.share.percent));
}

/** Pa's desk: its share took the place of each schedule's week cap. */
export const SCHEDULE_SHARE_NOTE =
    "Pa's share replaced the week cap each schedule had: scheduled runs stop when it is used.";

// ── How it works ──

/** One "How <name> works" fact: "Reads", "Looks", "Models". */
export interface DeskFact {
    readonly label: string;
    readonly value: string;
}

/** What each worker reads, where it is known. A job child (#575–#578) adds its own. */
const READS: Partial<Record<JobId, string>> = {
    bug: 'Bugsnag errors in the projects you linked',
    issue: 'GitHub issues in your projects',
    merge: 'The pull requests you hand it, and their checks',
    schedule: 'The schedules you turned on',
    reviewer: 'GitHub review requests for you',
};

function minutes(ms: number): string {
    const m = Math.round(ms / 60_000);
    if (m % 60 === 0) return m === 60 ? 'every hour' : `every ${m / 60} hours`;
    return `every ${m} minutes`;
}

function modelName(model: string): string {
    return model.charAt(0).toUpperCase() + model.slice(1);
}

/** The facts the desk shows under "How <name> works", before its share and never-list. */
export function deskFacts(job: JobId): DeskFact[] {
    const facts: DeskFact[] = [];
    const connectors = jobConnectors(job);
    const reads = READS[job] ?? (connectors.length > 0 ? `${connectors.join(' and ')}, through claude.ai` : null);
    if (reads) facts.push({label: 'Reads', value: reads});
    if (isNewJob(job)) {
        facts.push({label: 'Looks', value: `${minutes(JOB_CADENCE_MS[job])}, not on a break`});
        facts.push({
            label: 'Models',
            value: `Looks with ${modelName(LOOK_MODEL)} · drafts with ${modelName(DRAFT_MODEL)}`,
        });
    }
    return facts;
}

/** Its never-list, read-only on the desk: the yes first. */
export function neverList(job: JobId): string[] {
    return keptRules(job);
}

// ── History ──

/** A history line's state: "Waiting for you", "Snoozed", "Sent", "Archived", "Dropped". */
export function historyState(note: Note, now: number): string {
    if (note.state === 'for-you') {
        if (note.redrafting) return 'Redrafting';
        return isSnoozed(note.snoozedUntil, now) ? 'Snoozed' : 'Waiting for you';
    }
    switch (note.outcome) {
        case 'sent':
            return asArchiveDraft(note.draft) ? 'Archived' : 'Sent';
        case 'dropped':
            return 'Dropped';
        case 'taken-over':
            return 'Taken over';
        case 'stale':
            return 'No longer needed';
        case 'dismissed':
            return 'Dismissed';
        default:
            return 'Done';
    }
}

/** The history under Today: older notes, without the ones Today shows already. */
export function earlier(history: readonly Note[], today: readonly Note[], limit = 20): Note[] {
    const shown = new Set(today.map((note) => note.id));
    return history.filter((note) => !shown.has(note.id)).slice(0, limit);
}

// ── Talking ──

/** A memory note from talking at the desk: its source key. */
export function talkSourceKey(worker: JobId, stamp: string): string {
    return `${MEMORY_SOURCE_PREFIX}${worker}/talk/${stamp}`;
}

export function isTalkNote(note: Note): boolean {
    return note.source?.key.startsWith(`${MEMORY_SOURCE_PREFIX}${note.worker}/talk/`) === true;
}

/** What talking at the desk answered: the worker's words, and the memory note its instruction became, if any. */
export type TalkResult =
    | {
          readonly ok: true;
          readonly answer: string;
          /** The memory note with the proposed change, to Keep, Edit or answer Only this once. */
          readonly noteId: string | null;
          /** Why a proposed change was not offered (it would loosen the rules), or null. */
          readonly refused: string | null;
      }
    | {readonly error: string};

/** A desk button's answer: done, or main's refusal in words. */
export type DeskActionResult = {readonly ok: true} | {readonly error: string};

/** One turn of the desk's conversation. */
export interface TalkTurn {
    readonly from: 'you' | 'worker';
    readonly text: string;
}

/** What a talk look answered: what to say, and a change to one file when there is one. */
export interface TalkAnswer {
    readonly answer: string;
    readonly remember: {readonly file: string; readonly remove: string[]; readonly add: string[]} | null;
}

function strings(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/**
 * A talk look's answer. JSON `{answer, remember}` where it can be read; the
 * plain text as the answer otherwise, remembering nothing. A change to a file
 * the worker does not have goes to `general.md`.
 */
export function readTalk(text: string, files: readonly string[]): TalkAnswer {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
        try {
            const value = JSON.parse(text.slice(start, end + 1)) as {answer?: unknown; remember?: unknown};
            if (typeof value.answer === 'string') {
                const remember = value.remember as {file?: unknown; remove?: unknown; add?: unknown} | null;
                const add = strings(remember?.add);
                const remove = strings(remember?.remove);
                const file =
                    typeof remember?.file === 'string' && files.includes(remember.file) ? remember.file : GENERAL_FILE;
                return {
                    answer: value.answer.trim(),
                    remember: remember && add.length + remove.length > 0 ? {file, remove, add} : null,
                };
            }
        } catch {
            // Not JSON after all: the text is the answer.
        }
    }
    return {answer: text.trim(), remember: null};
}

/** The talk look's instructions. */
export function talkPrompt(job: JobId): string {
    const spec = jobSpec(job);
    return [
        `You are ${spec.name}, the user's ${spec.title} in Switchboard. The user is talking to you at your desk.`,
        "The data block has your memory files, the conversation so far and the user's new message.",
        'Answer briefly and plainly, as yourself, from what your memory and your job say.',
        'When the message asks about something your tools can read (your calendar, tasks, pull requests, mail),',
        'look it up with them first and answer from what they return. Never say you cannot see something one of your tools reads.',
        'If the message is an instruction that should hold from now on, propose it as lines for one memory file;',
        'the user decides whether you keep them. A question or a one-off request changes nothing.',
        'Answer only JSON: {"answer": what you say back, "remember": null, or {"file": one of your file names,',
        '"remove": [lines to take out, copied exactly], "add": [short lines to add, each starting with "- "]}}.',
        `Never propose anything that lets ${spec.name} send, post or answer without the user's yes, or loosens these rules:`,
        ...keptRules(job).map((rule) => `- ${rule}`),
    ].join('\n');
}

/** The talk look's data: the files, the last turns, the new message. */
export function talkData(files: readonly MemoryFile[], earlierTurns: readonly TalkTurn[], message: string): string {
    return [
        ...files.flatMap((entry) => [`=== ${entry.file} ===`, entry.text.trimEnd(), '']),
        ...(earlierTurns.length > 0
            ? [
                  '=== Conversation so far ===',
                  ...earlierTurns.slice(-6).map((turn) => `${turn.from === 'you' ? 'User' : 'You'}: ${turn.text}`),
                  '',
              ]
            : []),
        '=== New message ===',
        message.trim(),
    ].join('\n');
}

/** A memory note's title from a talk: "Remember: Never pick up Dependabot PRs". */
export function talkNoteTitle(message: string): string {
    const line = message.trim().split('\n')[0];
    return `Remember: ${line.length > 60 ? `${line.slice(0, 59)}…` : line}`;
}

// ── Quick Ask ──

/**
 * "ask Patricia …" typed in Quick Ask: the hired worker it names and the
 * rest as the message, or null when it names none (then Quick Ask routes it
 * as before). The name is matched whole and in any case; a comma or colon
 * after it is dropped.
 */
export function askedWorker(
    text: string,
    workers: readonly {readonly job: JobId; readonly name: string}[],
): {readonly worker: JobId; readonly message: string} | null {
    const match = /^\s*ask\s+([A-Za-z]+)\b[\s,:]*([\s\S]*)$/i.exec(text);
    if (!match) return null;
    const worker = workers.find((entry) => entry.name.toLowerCase() === match[1].toLowerCase());
    const message = match[2].trim();
    return worker && message ? {worker: worker.job, message} : null;
}

/** What Quick Ask shows for a talk: the worker's answer, and where a memory change waits. */
export function askedReply(name: string, result: TalkResult): string {
    if ('error' in result) return `${name} could not answer: ${result.error}`;
    if (result.noteId) return `${name}: ${result.answer}\n\nThe memory change is on the board, to keep or not.`;
    return `${name}: ${result.answer}`;
}
