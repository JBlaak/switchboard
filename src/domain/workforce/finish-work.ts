/**
 * Work errands (#569): a worker's work after your yes (Paz's chore, for
 * one) runs as an errand session, visible and Take over-able, and ends by
 * calling `finish_work`, as a fix errand ends with `finish_errand`.
 *
 * - **Done**: `finish_work` with outcome `done` (a note on what it did and,
 *   when there is one, a link: the draft PR) or `nothing` (nothing needed
 *   doing). The session archives when its turn ends.
 * - **Stopped**: a turn that ends without it, a question or prompt, or the
 *   session ending. The worker puts up a Needs you note with the session.
 *
 * Pure: the words of the tool live here, where a test can hold them still.
 */
import {dataBlock} from '../project/queue-errands';
import {ARCHIVE_TOOL_SERVER, type ArchiveToolOutcome, type McpTool} from '../session/archive-tool';
import type {JobId} from './catalogue';

export type WorkOutcome = 'done' | 'nothing';

export interface WorkFinish {
    readonly outcome: WorkOutcome;
    readonly note: string;
    readonly link: string | null;
    /** Epoch ms. */
    readonly at: number;
}

/** One work errand. */
export interface WorkErrand {
    readonly id: string;
    readonly worker: JobId;
    /** The session it was launched as; what its `finish_work` calls come in under. */
    readonly sessionId: string;
    /** The id it goes by now (a fork, a plan accept re-key it). */
    readonly currentId: string;
    readonly worktree: string;
    /** The note whose yes started it, when one did. */
    readonly noteId: string | null;
    /** What it is doing, for its Needs you note: "Bump the lockfile". */
    readonly title: string;
    /** Epoch ms. */
    readonly startedAt: number;
    readonly finished: WorkFinish | null;
    /** When it stopped without finishing; null while running or finished. */
    readonly stoppedAt: number | null;
    readonly stoppedWhy: string | null;
}

export type WorkErrandState = 'running' | 'finished' | 'stopped';

export function workErrandState(errand: WorkErrand): WorkErrandState {
    if (errand.finished) return 'finished';
    return errand.stoppedAt !== null ? 'stopped' : 'running';
}

/** Whether a session id is the errand's, under either name. */
export function isWorkSession(errand: WorkErrand, sessionId: string): boolean {
    return errand.sessionId === sessionId || errand.currentId === sessionId;
}

/** The tool a work errand finishes with; shows as `mcp__switchboard__finish_work`. */
export const FINISH_WORK_TOOL_NAME = 'finish_work';
export const FINISH_WORK_QUALIFIED_NAME = `mcp__${ARCHIVE_TOOL_SERVER}__${FINISH_WORK_TOOL_NAME}`;

/** The longest note kept. */
export const MAX_WORK_NOTE = 2000;

export const FINISH_WORK_DEFINITION: McpTool['definition'] = {
    name: FINISH_WORK_TOOL_NAME,
    title: 'Finish this work',
    description:
        'Finish this Switchboard worker errand, as the last thing you do. outcome "done": the work is done; ' +
        'note says what you did, and link is where it can be seen (a draft pull request), when there is one. ' +
        'outcome "nothing": nothing needed doing; note says why. The session is archived when this turn ends. ' +
        'If you are stuck or need a decision, do not call it: stop and say what you need.',
    inputSchema: {
        type: 'object',
        properties: {
            outcome: {type: 'string', enum: ['done', 'nothing']},
            note: {type: 'string', description: 'What you did or found, in a sentence or two.'},
            link: {type: 'string', description: 'Where the work can be seen, such as a draft pull request URL.'},
        },
        required: ['outcome', 'note'],
        additionalProperties: false,
    },
};

export const FINISH_WORK_INSTRUCTIONS =
    `When this session is a worker's errand, it ends by calling \`${FINISH_WORK_TOOL_NAME}\` ` +
    `(\`${FINISH_WORK_QUALIFIED_NAME}\`) with outcome "done" or "nothing" and a note (load its schema first if it is deferred).`;

export type FinishWorkInput =
    {ok: true; outcome: WorkOutcome; note: string; link: string | null} | {ok: false; message: string};

/** A `finish_work` call's arguments, checked. A link must be http(s). */
export function parseFinishWork(args: unknown): FinishWorkInput {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
        return {ok: false, message: 'finish_work takes {outcome, note, link?}.'};
    }
    const {outcome, note, link} = args as Record<string, unknown>;
    if (outcome !== 'done' && outcome !== 'nothing') return {ok: false, message: 'outcome is "done" or "nothing".'};
    if (typeof note !== 'string') return {ok: false, message: 'note is a short text on what you did or found.'};
    if (link !== undefined && link !== null && (typeof link !== 'string' || !/^https?:\/\/\S+$/.test(link.trim()))) {
        return {ok: false, message: 'link is an http(s) URL, or left out.'};
    }
    return {
        ok: true,
        outcome,
        note: note.trim().slice(0, MAX_WORK_NOTE),
        link: typeof link === 'string' ? link.trim() : null,
    };
}

/** The tool, answering through `finish`. */
export function finishWorkTool(finish: (args: unknown) => ArchiveToolOutcome): McpTool {
    return {definition: FINISH_WORK_DEFINITION, call: finish, instructions: FINISH_WORK_INSTRUCTIONS};
}

/** The tools a work errand may use: the job's own, and `finish_work`. */
export function workAllowedTools(jobTools: readonly string[]): string[] {
    return [...jobTools.filter((tool) => tool !== FINISH_WORK_QUALIFIED_NAME), FINISH_WORK_QUALIFIED_NAME];
}

/** What a work errand is told to do: the task, its outside text in a data block, and how to finish. */
export function workPrompt(task: string, worktree: string, data: string | null): string {
    const parts = [
        task.trim(),
        `You are in ${worktree}, a worktree of your own.`,
        ...(data && data.trim() ? [dataBlock('DATA', data)] : []),
        `When you are done, call the ${FINISH_WORK_QUALIFIED_NAME} tool once, as the last thing you do. ` +
            'If you are stuck or need a decision, do not call it: stop and say what you need.',
    ];
    return parts.join('\n\n');
}
