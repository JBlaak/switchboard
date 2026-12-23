/**
 * Patsy, the Secretary's `WorkerJob` (#577, decisions #562). The worker loop
 * drives her: `look` on her cadence, `draft` for what it found, `isStale`
 * after each look.
 *
 * - `look`: one Haiku look through the Google Calendar connector for pending
 *   invites and meetings coming up, answered as JSON (`lookPrompt`); a
 *   calendar that could not be read is `unknown`, never nothing new.
 * - `draft`: a Sonnet look per candidate with the event in a data block: a
 *   proposed response for an invite, a short prep note for a meeting.
 * - `send`: an invite's stored response, exactly, through a send run that
 *   has only `respond_to_event`; a prep note sends nothing.
 * - `redraft`: the same draft again with the user's change.
 * - `answer`: a colleague's question about the calendar, with her read tools
 *   only and on her share. Her own drafts may ask her colleagues too.
 * - `isStale`: against what her last look saw.
 *
 * Her runs carry her memory in their system prompt (`WorkerRuns`); the
 * working hours come from a `WorkingHoursSource`.
 */
import type {Note, NoteInput} from '../../../domain/workforce/notes';
import {colleagueData, colleagueLines, parseColleague, withHelp, withSaid} from '../../../domain/workforce/huddle';
import type {ColleagueAnswer, ColleagueAsk} from '../../../domain/workforce/huddle';
import {DRAFT_MODEL} from '../../../domain/workforce/runs';
import {
    RESPOND_TOOL,
    SECRETARY_READ_TOOLS,
    candidatesOf,
    eventData,
    inviteNote,
    invitePrompt,
    lookPrompt,
    parseCalendarLook,
    parseInviteAnswer,
    parsePrepAnswer,
    parseSendAnswer,
    prepNote,
    prepPrompt,
    previousLine,
    questionPrompt,
    secretaryDraft,
    secretaryStale,
    sendPrompt,
    snapshotOf,
    workOf,
} from '../../../domain/workforce/secretary';
import type {CalendarEvent, CalendarSnapshot, ChangeAsked, SecretaryWork} from '../../../domain/workforce/secretary';
import type {Clock} from '../../ports/clock';
import type {Logger} from '../../ports/logger';
import type {LookResult, SendResult, WorkCandidate, WorkerJob} from '../../ports/worker-job';
import type {WorkerLook} from '../../ports/worker-look';
import type {WorkingHoursSource} from '../../ports/working-hours';
import type {Huddling} from './huddles';
import type {WorkforceService} from './workforce-service';

export interface SecretaryJobDeps {
    /** Her runs: `WorkerRuns`, gated, costed and with her memory. */
    runs: WorkerLook;
    hours: WorkingHoursSource;
    workforce: Pick<WorkforceService, 'history' | 'redrafted'>;
    /** Her colleagues, for what a draft depends on that the calendar does not say. */
    huddles: Huddling;
    clock: Clock;
    log: Logger;
}

export class SecretaryJob implements WorkerJob {
    public readonly job = 'secretary' as const;
    /** What her last look saw; null before her first since start. */
    private snapshot: CalendarSnapshot | null = null;

    constructor(private readonly deps: SecretaryJobDeps) {}

    public async look(): Promise<LookResult> {
        const now = this.deps.clock.now();
        const answer = await this.deps.runs.look({worker: this.job, prompt: lookPrompt(now)});
        if ('error' in answer) return {kind: 'unknown', reason: answer.error};
        const seen = parseCalendarLook(answer.text);
        if (!seen) return {kind: 'unknown', reason: 'The calendar could not be read.'};
        this.snapshot = snapshotOf(seen, now);
        const hours = await this.deps.hours.read();
        const answered = this.deps.workforce
            .history(this.job)
            .filter((note) => note.state === 'done' && note.source)
            .map((note) => note.source!);
        return {kind: 'found', candidates: candidatesOf(seen, hours, now, answered)};
    }

    public async draft(candidate: WorkCandidate): Promise<NoteInput | null> {
        const work = workOf(candidate.context);
        if (!work) return null;
        const made = await this.write(work, null);
        if ('error' in made) {
            this.deps.log.info(`[workforce] secretary could not draft ${candidate.source.key}: ${made.error}`);
            return null;
        }
        return made.note;
    }

    public async send(note: Note): Promise<SendResult> {
        const draft = secretaryDraft(note.draft);
        if (!draft) return {error: 'This note has nothing Patsy can send.'};
        // A prep note is for reading: Yes only marks it done.
        if (draft.kind === 'prep') return {ok: true, link: null};
        const asked = sendPrompt(draft);
        if (!asked) return {error: 'The invite could not be named safely; answer it in your calendar.'};
        const answer = await this.deps.runs.look({
            worker: this.job,
            prompt: asked.prompt,
            ...(asked.data ? {data: asked.data} : {}),
            tools: [RESPOND_TOOL],
        });
        if ('error' in answer) return {error: answer.error};
        const result = parseSendAnswer(answer.text);
        return 'ok' in result ? {ok: true, link: draft.event.link} : result;
    }

    public async redraft(note: Note, instruction: string): Promise<void> {
        const draft = secretaryDraft(note.draft);
        if (!draft) {
            this.deps.workforce.redrafted(note.id, note.draft, note.detail);
            return;
        }
        const change: ChangeAsked = {instruction, previous: previousLine(draft)};
        const made = await this.write({kind: draft.kind, event: draft.event}, change);
        if ('error' in made) {
            this.deps.workforce.redrafted(
                note.id,
                note.draft,
                `${note.detail} · The change could not be made: ${made.error}`,
            );
            return;
        }
        this.deps.workforce.redrafted(note.id, made.note.draft, made.note.detail, made.note.huddle);
    }

    /** Answer a colleague's question from the calendar: when the user is free, never what an event is. */
    public async answer(ask: ColleagueAsk): Promise<ColleagueAnswer> {
        const result = await this.deps.runs.look({
            worker: this.job,
            prompt: questionPrompt(await this.deps.hours.read(), this.deps.clock.now(), colleagueLines(ask)),
            data: colleagueData(ask),
            model: DRAFT_MODEL,
            tools: SECRETARY_READ_TOOLS,
        });
        return 'error' in result ? result : parseColleague(result.text, ask);
    }

    public isStale(note: Note): Promise<boolean> {
        return Promise.resolve(secretaryStale(note, this.snapshot, this.deps.clock.now()));
    }

    /** One draft run: the event in a data block, her answer turned into a note. */
    private async write(work: SecretaryWork, change: ChangeAsked | null): Promise<{note: NoteInput} | {error: string}> {
        const now = this.deps.clock.now();
        const event: CalendarEvent = work.event;
        const prompt =
            work.kind === 'invite' ? invitePrompt(await this.deps.hours.read(), now, change) : prepPrompt(now, change);
        const answer = await this.deps.huddles.work(this.job, event.title, (help) =>
            this.deps.runs.look({
                worker: this.job,
                prompt: withHelp(prompt, help),
                data: withSaid(eventData(event), help),
                model: DRAFT_MODEL,
            }),
        );
        if ('error' in answer) return {error: answer.error};
        const huddle = answer.said;
        if (work.kind === 'invite') {
            const parsed = parseInviteAnswer(answer.text);
            return parsed ? {note: {...inviteNote(event, parsed), huddle}} : {error: 'Her answer could not be read.'};
        }
        const prep = parsePrepAnswer(answer.text);
        return prep ? {note: {...prepNote(event, prep), huddle}} : {error: 'Her answer could not be read.'};
    }
}
