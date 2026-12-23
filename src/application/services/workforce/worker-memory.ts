/**
 * Workers' memory (#571, decisions #560): the Markdown files each worker
 * reads before it works, what answers teach it, and keeping the files tidy.
 *
 * **Files.** `general.md` is made on hire (with the hiring answers in it);
 * a repository's file the first time the worker works there. Every read goes
 * to disk, so a hand edit in any editor counts at once.
 *
 * **Prompts.** `promptBlock(worker, repo)` is general plus that repository's
 * file in one marked block, then the rules no memory changes.
 *
 * **Learning.** After No because, Change or Take over (`WorkforceService`'s
 * learn event) a cheap look proposes lines to add or take out of one file.
 * The change, as a unified diff, goes on the note; Keep applies it, Edit
 * applies the user's edited diff, Only this once drops it and nothing is
 * learned. A change that removes a kept rule, loosens the yes or grants what
 * the never-list forbids is refused, whoever wrote it.
 *
 * **Tidy-up.** When a file passes ~150 lines the worker puts up a memory note
 * with a merged version as its diff, answered the same way.
 *
 * **Talking** (#574). At its desk the user talks to the worker (`talk`): a
 * look with its memory files answers, and an instruction that should hold
 * comes back as a memory note with the change as its diff, refused the same
 * way and answered the same way as a learned one.
 */
import {jobSpec} from '../../../domain/workforce/catalogue';
import {
    GENERAL_FILE,
    TIDY_LINES,
    generalHeader,
    isMemoryFile,
    keptRules,
    memoryBlock,
    memoryFilesFor,
    memoryRefusal,
    repoHeader,
    repoOfSource,
    seeded,
    withLearned,
} from '../../../domain/workforce/memory';
import {MEMORY_SOURCE_PREFIX, isMemoryNote} from '../../../domain/workforce/notes';
import {readTalk, talkData, talkNoteTitle, talkPrompt, talkSourceKey} from '../../../domain/workforce/desk';
import {talksWithTaskList} from '../../../domain/workforce/runs';
import {openNotes} from '../../../domain/workforce/view';
import type {TalkResult, TalkTurn} from '../../../domain/workforce/desk';
import {applyUnifiedDiff, splitLines, unifiedDiff} from '../../../domain/workforce/unified-diff';
import type {JobId} from '../../../domain/workforce/catalogue';
import type {MemoryFile, MemoryWriteResult, SeedAnswer} from '../../../domain/workforce/memory';
import type {Note, NoteResult} from '../../../domain/workforce/notes';
import type {Logger} from '../../ports/logger';
import type {WorkerLook} from '../../ports/worker-look';
import type {WorkerMemoryFiles} from '../../ports/worker-memory-files';
import type {LearnEvent, WorkforceService} from './workforce-service';

export interface WorkerMemoryDeps {
    files: WorkerMemoryFiles;
    workforce: Pick<
        WorkforceService,
        'note' | 'onLearn' | 'putUp' | 'proposeMemory' | 'memoryAnswered' | 'isHired' | 'view'
    >;
    look: WorkerLook;
    log: Logger;
}

const CAUSE: Readonly<Record<LearnEvent['cause'], string>> = {
    dropped: 'No, because',
    changed: 'Change',
    'taken-over': 'Take over (the user did it themselves)',
};

/** A short fingerprint of a file's text, so the same long file is not tidied twice. */
function fingerprint(text: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16);
}

/** What a learn look answered: one file's lines to take out and to add. */
interface Lesson {
    readonly file: 'general' | 'repo';
    readonly remove: string[];
    readonly add: string[];
}

function strings(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** The JSON a learn look answers, or null for "nothing to learn" or anything else. */
export function readLesson(text: string): Lesson | null {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) return null;
    try {
        const value = JSON.parse(text.slice(start, end + 1)) as {file?: unknown; remove?: unknown; add?: unknown};
        if (value.file !== 'general' && value.file !== 'repo') return null;
        const lesson = {file: value.file, remove: strings(value.remove), add: strings(value.add)} as const;
        return lesson.add.length + lesson.remove.length > 0 ? lesson : null;
    } catch {
        return null;
    }
}

/** A tidy look's answer as a file: its text without a Markdown fence around it. */
function fileText(text: string): string {
    const fenced = /^\s*```[\w-]*\n([\s\S]*?)\n```\s*$/.exec(text);
    const body = (fenced ? fenced[1] : text).trim();
    return body ? `${body}\n` : '';
}

export class WorkerMemory {
    /** Files a tidy look is running for now. */
    private readonly tidying = new Set<string>();
    /** The text each file had when it was last tidied, so it is not asked again. */
    private readonly tidied = new Map<string, string>();

    constructor(private readonly deps: WorkerMemoryDeps) {}

    /** Learn from answers from now on; answers the unsubscribe. */
    public start(): () => void {
        return this.deps.workforce.onLearn((event) => {
            this.learn(event).catch((err) =>
                this.deps.log.error(`[memory] ${event.worker} could not learn from ${event.noteId}:`, String(err)),
            );
        });
    }

    // ── Files ──

    /** Make the worker's `general.md` if it has none. */
    public create(worker: JobId): void {
        this.ensure(worker, GENERAL_FILE, () => generalHeader(worker));
    }

    /** On hire: make `general.md` and write the hiring answers into it (skipped ones left out). */
    public hire(worker: JobId, answers: readonly SeedAnswer[] = []): void {
        this.create(worker);
        this.seed(worker, answers);
    }

    /** Write hiring answers into `general.md`. */
    public seed(worker: JobId, answers: readonly SeedAnswer[]): void {
        this.create(worker);
        const before = this.deps.files.read(worker, GENERAL_FILE) ?? generalHeader(worker);
        const after = seeded(before, answers);
        if (after !== before) this.deps.files.write(worker, GENERAL_FILE, after);
    }

    /** The worker's memory files, `general.md` first: its desk shows and edits them. */
    public files(worker: JobId): MemoryFile[] {
        this.create(worker);
        const names = this.deps.files.list(worker);
        const ordered = [GENERAL_FILE, ...names.filter((name) => name !== GENERAL_FILE)];
        return ordered.flatMap((file) => {
            const text = this.deps.files.read(worker, file);
            return text === null ? [] : [{file, text}];
        });
    }

    /** One memory file's text, or null. */
    public read(worker: JobId, file: string): string | null {
        return isMemoryFile(file) ? this.deps.files.read(worker, file) : null;
    }

    /** The user's own edit of a file, from the desk: written as given. */
    public write(worker: JobId, file: string, text: string): MemoryWriteResult {
        if (!isMemoryFile(file)) return {error: 'That is not a memory file.'};
        try {
            this.deps.files.write(worker, file, text.endsWith('\n') || text === '' ? text : `${text}\n`);
        } catch (err) {
            return {error: (err as Error).message || 'Could not write it.'};
        }
        this.tidyLater(worker, file);
        return {ok: true};
    }

    /**
     * The block a worker's prompt carries: `general.md` and `repo`'s file
     * (`owner/name`, for jobs with projects), read now, then the rules.
     */
    public promptBlock(worker: JobId, repo: string | null): string {
        const files = memoryFilesFor(worker, repo).map((file) => {
            const text = this.ensure(worker, file, () =>
                file === GENERAL_FILE ? generalHeader(worker) : repoHeader(worker, repo!),
            );
            this.tidyLater(worker, file);
            return {file, text};
        });
        return memoryBlock(worker, files);
    }

    // ── Learning ──

    /** What the user's answer to a note teaches: a proposed change on the note, or nothing. */
    public async learn(event: LearnEvent): Promise<void> {
        const note = this.deps.workforce.note(event.noteId);
        if (!note || isMemoryNote(note)) return;
        const worker = note.worker;
        const spec = jobSpec(worker);
        const repo = spec.hasProjects ? repoOfSource(note.source?.key) : null;
        const files = memoryFilesFor(worker, repo).map((file) => ({
            file,
            text: this.ensure(worker, file, () =>
                file === GENERAL_FILE ? generalHeader(worker) : repoHeader(worker, repo!),
            ),
        }));
        const result = await this.deps.look.look({
            worker,
            prompt: this.learnPrompt(worker, repo !== null),
            data: this.learnData(note, event, files),
        });
        if ('error' in result) {
            this.deps.log.warn(`[memory] ${worker} could not look at note ${note.id}: ${result.error}`);
            return;
        }
        const lesson = readLesson(result.text);
        if (!lesson) return;
        const target = lesson.file === 'repo' && files.length > 1 ? files[1] : files[0];
        const diff = unifiedDiff(target.file, target.text, withLearned(target.text, lesson.remove, lesson.add));
        if (!diff) return;
        const refused = memoryRefusal(worker, diff);
        if (refused) {
            this.deps.log.warn(`[memory] ${worker}'s proposal for note ${note.id} refused: ${refused}`);
            return;
        }
        this.deps.workforce.proposeMemory(note.id, {file: target.file, diff});
    }

    /** Keep: apply the note's memory change. */
    public keep(noteId: string): NoteResult {
        const note = this.deps.workforce.note(noteId);
        if (!note) return {error: 'That note is gone.'};
        if (!note.memoryDiff) return {error: 'There is no memory change on that note.'};
        return this.applyTo(note, note.memoryDiff.diff);
    }

    /** Edit: apply the user's edited version of the note's change (a unified diff, as shown). */
    public edit(noteId: string, diff: string): NoteResult {
        const note = this.deps.workforce.note(noteId);
        if (!note) return {error: 'That note is gone.'};
        if (!note.memoryDiff) return {error: 'There is no memory change on that note.'};
        if (!diff.trim()) return {error: 'Say what to keep, or choose Only this once.'};
        return this.applyTo(note, diff);
    }

    /** Only this once: drop the change; nothing is learned. */
    public once(noteId: string): NoteResult {
        return this.deps.workforce.memoryAnswered(noteId, false);
    }

    // ── Talking (#574) ──

    /**
     * The user's message at the desk, with the last turns of the conversation:
     * the worker answers from its memory, and an instruction comes back as a
     * memory note to Keep.
     */
    public async talk(worker: JobId, message: string, earlier: readonly TalkTurn[] = []): Promise<TalkResult> {
        if (!message.trim()) return {error: 'Say something first.'};
        if (!this.deps.workforce.isHired(worker)) return {error: `${jobSpec(worker).name} is not hired.`};
        const files = this.files(worker);
        const result = await this.deps.look.look({
            worker,
            prompt: talkPrompt(worker),
            data: talkData(files, earlier, message),
            ...(talksWithTaskList(worker) ? {taskList: true} : {}),
        });
        if ('error' in result) return {error: result.error};
        const told = readTalk(
            result.text,
            files.map((entry) => entry.file),
        );
        const answer = told.answer || 'I have nothing to say to that.';
        if (!told.remember) return {ok: true, answer, noteId: null, refused: null};
        const target = files.find((entry) => entry.file === told.remember!.file) ?? files[0];
        const diff = unifiedDiff(
            target.file,
            target.text,
            withLearned(target.text, told.remember.remove, told.remember.add),
        );
        if (!diff) return {ok: true, answer, noteId: null, refused: null};
        const refused = memoryRefusal(worker, diff);
        if (refused) {
            this.deps.log.warn(`[memory] ${worker}'s change from talking refused: ${refused}`);
            return {ok: true, answer, noteId: null, refused};
        }
        const put = this.deps.workforce.putUp({
            worker,
            kind: 'prepared',
            title: talkNoteTitle(message),
            detail: `You told ${jobSpec(worker).name} at the desk: ${message.trim()}`,
            draft: null,
            source: {key: talkSourceKey(worker, fingerprint(`${message}\n${diff}`)), version: fingerprint(diff)},
            sessionId: null,
            memoryDiff: {file: target.file, diff},
        });
        if ('error' in put) return {error: put.error};
        return {ok: true, answer, noteId: put.note.id, refused: null};
    }

    // ── Tidying ──

    /** Put up a tidy-up note if `file` has passed ~150 lines and has none up already. */
    public async tidy(worker: JobId, file: string): Promise<void> {
        const key = `${MEMORY_SOURCE_PREFIX}${worker}/${file}`;
        const text = this.deps.files.read(worker, file);
        if (text === null || splitLines(text).length <= TIDY_LINES) return;
        if (this.tidying.has(key) || this.tidied.get(key) === text || !this.deps.workforce.isHired(worker)) return;
        if (openNotes(this.deps.workforce.view()).some((note) => note.source?.key === key)) return;
        this.tidying.add(key);
        try {
            const result = await this.deps.look.look({worker, prompt: this.tidyPrompt(worker, file), data: text});
            if ('error' in result) {
                this.deps.log.warn(`[memory] ${worker} could not tidy ${file}: ${result.error}`);
                return;
            }
            this.tidied.set(key, text);
            const merged = fileText(result.text);
            const diff = merged ? unifiedDiff(file, text, merged) : '';
            if (!diff) return;
            const refused = memoryRefusal(worker, diff);
            if (refused) {
                this.deps.log.warn(`[memory] ${worker}'s tidy-up of ${file} refused: ${refused}`);
                return;
            }
            const name = jobSpec(worker).name;
            this.deps.workforce.putUp({
                worker,
                kind: 'prepared',
                title: `Tidy up ${file}`,
                detail: `${name}'s ${file} passed ${TIDY_LINES} lines. Here it is merged, rules and all.`,
                draft: null,
                source: {key, version: fingerprint(text)},
                sessionId: null,
                memoryDiff: {file, diff},
            });
        } finally {
            this.tidying.delete(key);
        }
    }

    // ── Inside ──

    /** The file's text, written first from `header` when it does not exist yet. */
    private ensure(worker: JobId, file: string, header: () => string): string {
        const text = this.deps.files.read(worker, file);
        if (text !== null) return text;
        const made = header();
        try {
            this.deps.files.write(worker, file, made);
        } catch (err) {
            this.deps.log.warn(`[memory] could not make ${worker}/${file}:`, (err as Error).message);
        }
        return made;
    }

    private applyTo(note: Note, diff: string): NoteResult {
        const file = note.memoryDiff!.file;
        if (!isMemoryFile(file)) return {error: 'That is not a memory file.'};
        const refused = memoryRefusal(note.worker, diff);
        if (refused) return {error: refused};
        const applied = applyUnifiedDiff(this.deps.files.read(note.worker, file) ?? '', diff);
        if ('error' in applied) return applied;
        try {
            this.deps.files.write(note.worker, file, applied.text);
        } catch (err) {
            return {error: (err as Error).message || 'Could not write the memory file.'};
        }
        const answered = this.deps.workforce.memoryAnswered(note.id, true);
        this.tidyLater(note.worker, file);
        return answered;
    }

    private tidyLater(worker: JobId, file: string): void {
        this.tidy(worker, file).catch((err) =>
            this.deps.log.error(`[memory] ${worker} could not tidy ${file}:`, String(err)),
        );
    }

    private learnPrompt(worker: JobId, hasRepo: boolean): string {
        const spec = jobSpec(worker);
        return [
            `You keep the memory of ${spec.name}, the user's ${spec.title}.`,
            `${spec.name} put up a note and the user answered it. The note, the answer and ${spec.name}'s memory files are in the data block.`,
            'Decide whether the answer teaches something that will hold for later notes, not only this one.',
            'If it does not, answer exactly {"file":"none"}.',
            `If it does, answer only JSON: {"file":${hasRepo ? '"general" or "repo"' : '"general"'},"remove":[lines to take out, copied exactly],"add":[short lines to add, each starting with "- "]}.`,
            hasRepo ? 'Use "repo" only for what holds in this repository alone.' : '',
            'Add the fewest, shortest lines. Take out a line only when the answer contradicts it.',
            `Never add anything that lets ${spec.name} send, post or answer without the user's yes, or loosens these rules:`,
            ...keptRules(worker).map((rule) => `- ${rule}`),
        ]
            .filter(Boolean)
            .join('\n');
    }

    private learnData(note: Note, event: LearnEvent, files: readonly MemoryFile[]): string {
        return [
            `Note: ${note.title}`,
            note.detail,
            '',
            `Answer: ${CAUSE[event.cause]}${event.said ? `: ${event.said}` : ''}`,
            '',
            ...files.flatMap((entry, index) => [
                `=== ${index === 0 ? 'general' : 'repo'} (${entry.file}) ===`,
                entry.text,
            ]),
        ].join('\n');
    }

    private tidyPrompt(worker: JobId, file: string): string {
        const spec = jobSpec(worker);
        return [
            `You keep the memory of ${spec.name}, the user's ${spec.title}. The data block is ${spec.name}'s memory file ${file}; it has grown long.`,
            'Answer with the whole file merged: the same Markdown headings, duplicates folded into one line, contradicting lines settled in favour of the later one, nothing else lost.',
            'Keep the title and the "Rules Switchboard keeps" section exactly as they are.',
            'Answer with the file only, no explanation.',
        ].join('\n');
    }
}
