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
 * - `draft` / `redraft`: a reply from the thread, which only goes into a data block.
 * - `send`: a run with exactly one tool, the Slack send or the Gmail reply,
 *   passing the stored text unchanged. Never Auto-send.
 */
import {
    CORRESPONDENT_READ_TOOLS,
    asReplyDraft,
    draftPrompt,
    lookData,
    lookPrompt,
    parseLook,
    parseReply,
    parseSend,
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
import type {TrackedThread, WaitingThread} from '../../../domain/workforce/correspondent';
import {DRAFT_MODEL} from '../../../domain/workforce/runs';
import type {WorkingHours} from '../../../domain/workforce/working-hours';
import type {Note, NoteInput, NoteResult} from '../../../domain/workforce/notes';
import type {Clock} from '../../ports/clock';
import type {Logger} from '../../ports/logger';
import type {LookResult, SendResult, WorkCandidate, WorkerJob} from '../../ports/worker-job';
import type {WorkerLook} from '../../ports/worker-look';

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
    clock: Clock;
    log: Logger;
}

export class CorrespondentJob implements WorkerJob {
    public readonly job = WORKER;
    /** Each followed thread's latest message as the last look read it; empty when it could not read. */
    private latest: ReadonlyMap<string, string> = new Map();

    constructor(private readonly deps: CorrespondentJobDeps) {}

    public async look(): Promise<LookResult> {
        const now = this.deps.clock.now();
        const result = await this.deps.runs.look({
            worker: WORKER,
            prompt: lookPrompt(now),
            data: lookData(this.tracked()),
            tools: CORRESPONDENT_READ_TOOLS,
        });
        if ('error' in result) {
            this.latest = new Map();
            return {kind: 'unknown', reason: result.error};
        }
        const answer = parseLook(result.text);
        if (!answer) {
            this.latest = new Map();
            return {kind: 'unknown', reason: 'The look did not answer what was asked.'};
        }
        this.latest = answer.latest;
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
        return {kind: 'found', candidates};
    }

    public async draft(candidate: WorkCandidate): Promise<NoteInput | null> {
        const thread = candidate.context as WaitingThread;
        const result = await this.deps.runs.look({
            worker: WORKER,
            prompt: draftPrompt(thread),
            data: threadData(thread.messages),
            model: DRAFT_MODEL,
            tools: CORRESPONDENT_READ_TOOLS,
        });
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
        };
    }

    public async send(note: Note): Promise<SendResult> {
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

    public async redraft(note: Note, instruction: string): Promise<void> {
        const draft = asReplyDraft(note.draft);
        if (!draft) {
            this.deps.workforce.redrafted(note.id, note.draft, 'This note has no reply to change.');
            return;
        }
        const result = await this.deps.runs.look({
            worker: WORKER,
            prompt: redraftPrompt(draft, instruction),
            data: threadData(draft.messages),
            model: DRAFT_MODEL,
            tools: CORRESPONDENT_READ_TOOLS,
        });
        const text = 'error' in result ? null : parseReply(result.text);
        if (!text) {
            const why = 'error' in result ? result.error : 'the redraft said nothing usable';
            // The note comes back as it was, saying why, rather than staying Redrafting… for good.
            this.deps.workforce.redrafted(note.id, note.draft, `Could not change the reply: ${why}. ${note.detail}`);
            return;
        }
        const put = this.deps.workforce.redrafted(note.id, {...draft, text}, null);
        if ('error' in put) this.deps.log.warn(`[workforce] correspondent redraft of ${note.id}: ${put.error}`);
    }

    /** Stale when the last look read the thread and its latest message moved on. */
    public isStale(note: Note): Promise<boolean> {
        if (!note.source || note.kind !== 'prepared') return Promise.resolve(false);
        return Promise.resolve(threadMovedOn(note.source, this.latest));
    }

    /** The threads of her notes on the board, for the look to follow. */
    private tracked(): TrackedThread[] {
        const tracked: TrackedThread[] = [];
        for (const note of this.deps.openNotes()) {
            const draft = asReplyDraft(note.draft);
            if (!draft || !note.source || note.worker !== WORKER) continue;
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
