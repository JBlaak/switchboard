/**
 * Pattie · Correspondent's `WorkerJob` (#576): the shared worker loop asks
 * her to look and draft; Yes, Change and the stale sweep come through the
 * workforce service. Every run goes through the workers' runs (#569), so it
 * is gated by her share, costed in the ledger, and a connector that needs
 * signing in puts up its own "Reconnect … at claude.ai" note.
 *
 * - `look`: a Haiku sweep with the read tools only (`domain/workforce/correspondent.ts`).
 *   Only threads that waited her wait in working hours become candidates.
 *   It also reads the latest message of every thread already on the board,
 *   which `isStale` answers from, so the stale sweep after a look costs nothing.
 *   Finished email threads that went quiet become archive candidates, after
 *   the replies; their note needs no draft run.
 * - `draft` / `redraft`: a reply from the thread, which only goes into a data
 *   block. When it needs the user's calendar she asks Patsy one question and
 *   writes the reply with her answer; Patsy's run is hers, on her share.
 * - `send`: a run with exactly one tool, the Slack send or the Gmail reply,
 *   passing the stored text unchanged. Never Auto-send. An archive note's
 *   Yes takes its thread out of the inbox, unless a newer message came in.
 */
import {
    ARCHIVE_RUN_TOOLS,
    CORRESPONDENT_READ_TOOLS,
    MAX_OPEN_ARCHIVES,
    answeredData,
    archiveData,
    archiveKey,
    archivePrompt,
    archiveTitle,
    asArchiveDraft,
    asReplyDraft,
    draftPrompt,
    lookData,
    lookPrompt,
    parseAsk,
    parseLook,
    parseReply,
    parseSend,
    quietLongEnough,
    redraftPrompt,
    replyDraft,
    replyTitle,
    sendCall,
    sendPrompt,
    threadData,
    threadKey,
    threadMovedOn,
    waitingLongEnough,
    withPatsysAnswer,
} from '../../../domain/workforce/correspondent';
import type {
    ArchiveDraft,
    CalendarHelp,
    FinishedThread,
    LookAnswer,
    ThreadMessage,
    TrackedThread,
    WaitingThread,
} from '../../../domain/workforce/correspondent';
import {DRAFT_MODEL} from '../../../domain/workforce/runs';
import type {WorkingHours} from '../../../domain/workforce/working-hours';
import type {Note, NoteInput, NoteResult} from '../../../domain/workforce/notes';
import type {Clock} from '../../ports/clock';
import type {Logger} from '../../ports/logger';
import type {CalendarAnswer, LookResult, SendResult, WorkCandidate, WorkerJob} from '../../ports/worker-job';
import type {WorkerLook, WorkerLookResult} from '../../ports/worker-look';

const WORKER = 'correspondent' as const;

export interface CorrespondentJobDeps {
    /** The workers' runs (`Container.workerRuns`). */
    runs: WorkerLook;
    /** Where a Change's new draft goes. */
    workforce: {redrafted(id: string, draft: unknown, detail: string | null): NoteResult};
    /** Her notes for you now, whose threads a look follows. */
    openNotes: () => readonly Note[];
    /** The user's working day; weekdays 09:00–17:00 until the calendar's are known. */
    workingHours: () => WorkingHours;
    /** Patsy, for a question about the calendar; null while she is not hired. */
    patsy: () => {answer(question: string): Promise<CalendarAnswer>} | null;
    clock: Clock;
    log: Logger;
}

export class CorrespondentJob implements WorkerJob {
    public readonly job = WORKER;
    /** Each followed thread's latest message as the last look read it; empty when it could not read. */
    private latest: ReadonlyMap<string, string> = new Map();
    /** Threads the last look found out of the inbox or waiting on the user: nothing to archive. */
    private notToArchive: ReadonlySet<string> = new Set();

    constructor(private readonly deps: CorrespondentJobDeps) {}

    public async look(): Promise<LookResult> {
        const now = this.deps.clock.now();
        const result = await this.deps.runs.look({
            worker: WORKER,
            prompt: lookPrompt(now),
            data: lookData(this.tracked()),
            tools: CORRESPONDENT_READ_TOOLS,
        });
        this.latest = new Map();
        this.notToArchive = new Set();
        if ('error' in result) {
            return {kind: 'unknown', reason: result.error};
        }
        const answer = parseLook(result.text);
        if (!answer) {
            return {kind: 'unknown', reason: 'The look did not answer what was asked.'};
        }
        this.latest = answer.latest;
        this.notToArchive = new Set([...answer.leftInbox, ...answer.waiting.map(threadKey)]);
        if (!answer.read.slack && !answer.read.gmail) {
            return {kind: 'unknown', reason: 'Neither Slack nor Gmail could be read.'};
        }
        const hours = this.deps.workingHours();
        const candidates = answer.waiting
            .filter((thread) => waitingLongEnough(thread, now, hours))
            .sort((a, b) => a.waitingSince - b.waitingSince)
            .map((thread): WorkCandidate => ({
                source: {key: threadKey(thread), version: thread.latest},
                title: replyTitle(thread),
                context: thread,
            }));
        return {kind: 'found', candidates: [...candidates, ...this.archiveCandidates(answer, now, hours)]};
    }

    /** Quiet finished threads to suggest archiving, longest quiet first; none for a thread with a reply on the board. */
    private archiveCandidates(answer: LookAnswer, now: number, hours: WorkingHours): WorkCandidate[] {
        const open = this.deps.openNotes();
        if (open.filter((note) => asArchiveDraft(note.draft)).length >= MAX_OPEN_ARCHIVES) return [];
        const replying = new Set(open.map((note) => asReplyDraft(note.draft)?.threadId));
        return answer.finished
            .filter((thread) => quietLongEnough(thread, now, hours) && !replying.has(thread.threadId))
            .sort((a, b) => a.lastAt - b.lastAt)
            .map((thread) => ({
                source: {key: archiveKey(thread.threadId), version: thread.latest},
                title: archiveTitle(thread),
                context: thread,
            }));
    }

    public async draft(candidate: WorkCandidate): Promise<NoteInput | null> {
        const context = candidate.context as WaitingThread | FinishedThread;
        if ('why' in context) return archiveNote(candidate, context);
        const thread = context;
        const result = await this.write(thread.messages, (calendar) => draftPrompt(thread, calendar));
        if ('error' in result) {
            this.deps.log.info(`[workforce] correspondent could not draft ${candidate.source.key}: ${result.error}`);
            return null;
        }
        if (!result.text) return null;
        return {
            worker: WORKER,
            kind: 'prepared',
            title: candidate.title,
            detail: result.patsy ? withPatsysAnswer(thread.summary, result.patsy) : thread.summary,
            draft: replyDraft(thread, result.text),
            source: candidate.source,
            sessionId: null,
        };
    }

    public async send(note: Note): Promise<SendResult> {
        const archive = asArchiveDraft(note.draft);
        if (archive) return this.archive(archive);
        const draft = asReplyDraft(note.draft);
        if (!draft) return {error: 'This note has no reply to send.'};
        const call = sendCall(draft);
        const result = await this.deps.runs.look({
            worker: WORKER,
            prompt: sendPrompt(call),
            data: JSON.stringify(call.input),
            tools: [call.tool],
        });
        if ('error' in result) return {error: result.error};
        const answer = parseSend(result.text);
        if (!answer) {
            return {error: 'Could not tell whether the reply went out: check the thread before you try again.'};
        }
        if (!answer.sent) return {error: answer.why};
        return {ok: true, link: answer.link};
    }

    private async archive(draft: ArchiveDraft): Promise<SendResult> {
        const result = await this.deps.runs.look({
            worker: WORKER,
            prompt: archivePrompt(),
            data: archiveData(draft),
            tools: ARCHIVE_RUN_TOOLS,
        });
        if ('error' in result) return {error: result.error};
        const answer = parseSend(result.text, 'The thread was not archived.');
        if (!answer) return {error: 'Could not tell whether the thread was archived: check it in Gmail.'};
        return answer.sent ? {ok: true, link: null} : {error: answer.why};
    }

    public async redraft(note: Note, instruction: string): Promise<void> {
        const draft = asReplyDraft(note.draft);
        if (!draft) {
            this.deps.workforce.redrafted(note.id, note.draft, 'This note has no reply to change.');
            return;
        }
        const result = await this.write(draft.messages, (calendar) => redraftPrompt(draft, instruction, calendar));
        if ('error' in result || !result.text) {
            const why = 'error' in result ? result.error : 'the redraft said nothing usable';
            // The note comes back as it was, saying why, rather than staying Redrafting… for good.
            this.deps.workforce.redrafted(note.id, note.draft, `Could not change the reply: ${why}. ${note.detail}`);
            return;
        }
        const put = this.deps.workforce.redrafted(
            note.id,
            {...draft, text: result.text},
            result.patsy ? withPatsysAnswer(note.detail, result.patsy) : null,
        );
        if ('error' in put) this.deps.log.warn(`[workforce] correspondent redraft of ${note.id}: ${put.error}`);
    }

    /** Stale when the last look read the thread and its latest message moved on. */
    public isStale(note: Note): Promise<boolean> {
        if (!note.source || note.kind !== 'prepared') return Promise.resolve(false);
        const archive = asArchiveDraft(note.draft);
        if (!archive) return Promise.resolve(threadMovedOn(note.source, this.latest));
        const key = threadKey({service: 'gmail', channel: null, threadTs: null, threadId: archive.threadId});
        return Promise.resolve(
            this.notToArchive.has(key) || threadMovedOn({key, version: archive.latest}, this.latest),
        );
    }

    /**
     * Write a reply: one run, or two when the first asks Patsy about the
     * calendar. `text` is null when the run gave no reply; `patsy` is her
     * answer when she gave one.
     */
    private async write(
        messages: readonly ThreadMessage[],
        prompt: (calendar: CalendarHelp) => string,
    ): Promise<{text: string | null; patsy: string | null} | {error: string}> {
        const run = (calendar: CalendarHelp, data: string): Promise<WorkerLookResult> =>
            this.deps.runs.look({
                worker: WORKER,
                prompt: prompt(calendar),
                data,
                model: DRAFT_MODEL,
                tools: CORRESPONDENT_READ_TOOLS,
            });
        const thread = threadData(messages);
        const patsy = this.deps.patsy();
        const first = await run(patsy ? 'can-ask' : 'cannot-ask', thread);
        if ('error' in first) return first;
        const reply = parseReply(first.text);
        const question = patsy && !reply ? parseAsk(first.text) : null;
        if (!patsy || !question) return {text: reply, patsy: null};

        const said = await patsy.answer(question);
        if ('error' in said) this.deps.log.info(`[workforce] secretary could not answer correspondent: ${said.error}`);
        const answer = 'ok' in said ? said.answer : null;
        const second = answer
            ? await run('answered', answeredData(thread, question, answer))
            : await run('no-answer', thread);
        if ('error' in second) return second;
        return {text: parseReply(second.text), patsy: answer};
    }

    /** The threads of her notes on the board, for the look to follow. */
    private tracked(): TrackedThread[] {
        const tracked: TrackedThread[] = [];
        for (const note of this.deps.openNotes()) {
            if (!note.source || note.worker !== WORKER) continue;
            const archive = asArchiveDraft(note.draft);
            if (archive) {
                const thread = {service: 'gmail', channel: null, threadTs: null, threadId: archive.threadId} as const;
                tracked.push({key: threadKey(thread), ...thread});
                continue;
            }
            const draft = asReplyDraft(note.draft);
            if (!draft) continue;
            tracked.push({
                key: note.source.key,
                service: draft.service,
                channel: draft.channel,
                threadTs: draft.threadTs,
                threadId: draft.threadId,
            });
        }
        return tracked;
    }
}

/** The note that suggests archiving a finished thread: why, and what Yes archives. */
function archiveNote(candidate: WorkCandidate, thread: FinishedThread): NoteInput {
    const draft: ArchiveDraft = {action: 'archive', threadId: thread.threadId, latest: thread.latest};
    return {
        worker: WORKER,
        kind: 'prepared',
        title: candidate.title,
        detail: thread.why,
        draft,
        source: candidate.source,
        sessionId: null,
    };
}
