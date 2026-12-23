/**
 * What a job does, for the workforce (#568): the port each job's adapter
 * fills in later (#575–#578 for the new jobs). The workforce service finds
 * them in a `WorkerJobRegistry`, empty for every job here.
 *
 * - `look`: a cheap read of the job's sources; what might need work.
 * - `draft`: prepare one of those as a note, or nothing when it needs none.
 * - `send`: Yes. Sends exactly the note's stored draft, as it is; answers a
 *   link to what was sent when there is one.
 * - `redraft`: Change. Redrafts the note with the user's instruction; the
 *   new draft comes back through `WorkforceService.redrafted`.
 * - `isStale`: whether the note's source moved on, so it drops itself.
 * - `answer`: a colleague's question in a huddle, for the jobs that know
 *   something the others may need (`domain/workforce/huddle.ts`).
 */
import type {JobId} from '../../domain/workforce/catalogue';
import type {ColleagueAnswer, ColleagueAsk} from '../../domain/workforce/huddle';
import type {Note, NoteInput, SourceRef} from '../../domain/workforce/notes';

/** Something a look found that might need work. */
export interface WorkCandidate {
    readonly source: SourceRef;
    readonly title: string;
    /** What the job needs to draft it, as it shaped it. */
    readonly context: unknown;
}

/**
 * A look's answer. `unknown` when a source could not be read (signed out,
 * offline): never the same as nothing new.
 */
export type LookResult =
    | {readonly kind: 'found'; readonly candidates: readonly WorkCandidate[]}
    | {readonly kind: 'unknown'; readonly reason: string};

export type SendResult = {readonly ok: true; readonly link: string | null} | {readonly error: string};

export interface WorkerJob {
    readonly job: JobId;
    look(): Promise<LookResult>;
    draft(candidate: WorkCandidate): Promise<NoteInput | null>;
    send(note: Note): Promise<SendResult>;
    redraft(note: Note, instruction: string): Promise<void>;
    isStale(note: Note): Promise<boolean>;
    answer?(ask: ColleagueAsk): Promise<ColleagueAnswer>;
}
