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
 *   block. What it depends on that she cannot read (when the user is free,
 *   what is still due) she asks her colleagues in a huddle; their runs are
 *   theirs, on their share.
 * - `answer`: a colleague asks what was said or agreed with someone.
 * - `send`: a run with exactly one tool, the Slack send or the Gmail reply,
 *   passing the stored text unchanged. Never Auto-send. An archive note's
 *   Yes takes its thread out of the inbox, unless a newer message came in.
 */
import {
    ARCHIVE_RUN_TOOLS,
    CORRESPONDENT_READ_TOOLS,
    MAX_OPEN_ARCHIVES,
    answerPrompt,
    archiveData,
    archiveKey,
    archivePrompt,
    archiveTitle,
    asArchiveDraft,
    asReplyDraft,
    draftPrompt,
    lookData,
    lookPrompt,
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
} from '../../../domain/workforce/correspondent';
import type {
    ArchiveDraft,
    FinishedThread,
    LookAnswer,
    ThreadMessage,
    TrackedThread,
    WaitingThread,
} from '../../../domain/workforce/correspondent';
import {colleagueData, colleagueLines, parseColleague, withHelp, withSaid} from '../../../domain/workforce/huddle';
import type {ColleagueAnswer, ColleagueAsk, HuddleLine} from '../../../domain/workforce/huddle';
import {DRAFT_MODEL} from '../../../domain/workforce/runs';
import type {WorkingHours} from '../../../domain/workforce/working-hours';
import type {Note, NoteInput, NoteResult} from '../../../domain/workforce/notes';
import type {Clock} from '../../ports/clock';
import type {Logger} from '../../ports/logger';
import type {LookResult, SendResult, WorkCandidate, WorkerJob} from '../../ports/worker-job';
import type {WorkerLook} from '../../ports/worker-look';
import type {HuddleWork, Huddling} from './huddles';

const WORKER = 'correspondent' as const;

export interface CorrespondentJobDeps {
    /** The workers' runs (`Container.workerRuns`). */
    runs: WorkerLook;
    /** Where a Change's new draft goes. */
    workforce: {
        redrafted(id: string, draft: unknown, detail: string | null, huddle?: readonly HuddleLine[] | null): NoteResult;
    };
    /** Her notes for you now, whose threads a look follows. */
    openNotes: () => readonly Note[];
    /** The user's working day; weekdays 09:00–17:00 until the calendar's are known. */
    workingHours: () => WorkingHours;
    /** Her colleagues, for what a reply depends on that she cannot read. */
    huddles: Huddling;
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
        const result = await this.write(candidate.title, thread.messages, draftPrompt(thread));
        if ('error' in result) {
            this.deps.log.info(`[workforce] correspondent could not draft ${candidate.source.key}: ${result.error}`);
            return null;
        }
        const text = parseReply(result.text);
        if (!text) return null;
        return {
            worker: WORKER,
            kind: 'prepared',
            title: candidate.title,
            detail: thread.summary,
            draft: replyDraft(thread, text),
            source: candidate.source,
            sessionId: null,
            huddle: result.said,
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
        const result = await this.write(note.title, draft.messages, redraftPrompt(draft, instruction));
        const text = 'error' in result ? null : parseReply(result.text);
        if ('error' in result || !text) {
            const why = 'error' in result ? result.error : 'the redraft said nothing usable';
            // The note comes back as it was, saying why, rather than staying Redrafting… for good.
            this.deps.workforce.redrafted(note.id, note.draft, `Could not change the reply: ${why}. ${note.detail}`);
            return;
        }
        const put = this.deps.workforce.redrafted(note.id, {...draft, text}, null, result.said);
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

    /** A colleague's question about what was said, from Slack and Gmail with her read tools only. */
    public async answer(ask: ColleagueAsk): Promise<ColleagueAnswer> {
        const result = await this.deps.runs.look({
            worker: WORKER,
            prompt: answerPrompt(this.deps.clock.now(), colleagueLines(ask)),
            data: colleagueData(ask),
            model: DRAFT_MODEL,
            tools: CORRESPONDENT_READ_TOOLS,
        });
        return 'error' in result ? result : parseColleague(result.text, ask);
    }

    /** Write a reply, asking her colleagues on the way when it needs them. */
    private write(about: string, messages: readonly ThreadMessage[], prompt: string): Promise<HuddleWork> {
        return this.deps.huddles.work(WORKER, about, (help) =>
            this.deps.runs.look({
                worker: WORKER,
                prompt: withHelp(prompt, help),
                data: withSaid(threadData(messages), help),
                model: DRAFT_MODEL,
                tools: CORRESPONDENT_READ_TOOLS,
            }),
        );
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
