/**
 * Paz, the Task runner (#578, decisions #562): which of the user's tasks he
 * may propose, what his proposal is, what his work errand is told, and when
 * a proposal went stale. Pure; `RunnerJob` does the reading and starting.
 *
 * - **Picks up** open tasks nobody started yet: Not started, no pull request,
 *   not waiting on anyone, no session linked. Whether one is a code chore in
 *   a project he knows is the proposal look's call (`parseProposal` keeps
 *   only a project from the list he was given).
 * - **Proposes**: what he would do, in which project, and his plan. Nothing
 *   starts until Yes ("Start").
 * - **Yes** starts a work errand in his own worktree on its own branch; it
 *   ends with a draft pull request, nobody requested, and `finish_work`.
 * - **Stale** when the task is done, dropped, removed, started (In progress,
 *   a session or a pull request on it) or changed (its title).
 *
 * BlaakTasks rows carry no updated time, so a task's version is a hash of
 * what a list row and a full task both carry and what the work follows
 * from: its title.
 */
import type {BlaakTasksResult, TaskRow, TaskView} from '../tasks/model';
import type {SourceRef} from './notes';

/** The lists he reads: what is on today, what is due, and the quick ones. */
export const RUNNER_VIEWS: readonly TaskView[] = ['today', 'due', 'quick'];

/** A task note's source key: `task:<id>`. */
export const TASK_SOURCE_PREFIX = 'task:';

/** The most plan steps kept. */
export const MAX_PLAN_STEPS = 6;

/** A project he knows: a local repository's main checkout. */
export interface RunnerProject {
    readonly projectPath: string;
}

/** A task he may propose, shaped as the worker loop's candidate. */
export interface RunnerCandidate {
    readonly source: SourceRef;
    readonly title: string;
    readonly context: RunnerCandidateContext;
}

/** What a candidate carries to its draft. */
export interface RunnerCandidateContext {
    readonly taskId: string;
    readonly title: string;
}

/** His proposal: the note's draft, which Yes starts exactly as it is. */
export interface RunnerProposal {
    readonly taskId: string;
    readonly taskTitle: string;
    readonly projectPath: string;
    /** One line: what he would do. */
    readonly what: string;
    readonly plan: readonly string[];
}

export function taskSourceKey(taskId: string): string {
    return TASK_SOURCE_PREFIX + taskId;
}

/** The task id in a source key, or null for another kind of source. */
export function taskIdOf(key: string): string | null {
    return key.startsWith(TASK_SOURCE_PREFIX) && key.length > TASK_SOURCE_PREFIX.length
        ? key.slice(TASK_SOURCE_PREFIX.length)
        : null;
}

/** The task's version: a short hash of its title, the same from a list row as from a full task. */
export function taskVersion(task: Pick<TaskRow, 'title'>): string {
    const text = task.title.trim();
    let hash = 5381;
    for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
    return hash.toString(16).padStart(8, '0');
}

export function taskSource(task: Pick<TaskRow, 'id' | 'title'>): SourceRef {
    return {key: taskSourceKey(task.id), version: taskVersion(task)};
}

/** Whether a task is open and nobody started it, so he may offer to. */
export function pickable(task: TaskRow, started: boolean): boolean {
    return task.status === 'Not started' && task.pullRequests.length === 0 && !task.waitingOn && !started;
}

/**
 * The tasks he may propose, once each, in the order the lists gave them:
 * pickable, and not one he already turned down or was answered on at this
 * version (`skip`). None without a project to do them in.
 */
export function runnerCandidates(
    rows: readonly TaskRow[],
    options: {
        readonly projects: readonly RunnerProject[];
        readonly started: (taskId: string) => boolean;
        readonly skip: (source: SourceRef) => boolean;
    },
): RunnerCandidate[] {
    if (options.projects.length === 0) return [];
    const seen = new Set<string>();
    const candidates: RunnerCandidate[] = [];
    for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        if (!pickable(row, options.started(row.id))) continue;
        const source = taskSource(row);
        if (options.skip(source)) continue;
        candidates.push({source, title: row.title, context: {taskId: row.id, title: row.title}});
    }
    return candidates;
}

export function isCandidateContext(value: unknown): value is RunnerCandidateContext {
    if (typeof value !== 'object' || value === null) return false;
    const {taskId, title} = value as Record<string, unknown>;
    return typeof taskId === 'string' && taskId !== '' && typeof title === 'string';
}

export function isRunnerProposal(value: unknown): value is RunnerProposal {
    if (typeof value !== 'object' || value === null) return false;
    const {taskId, taskTitle, projectPath, what, plan} = value as Record<string, unknown>;
    return (
        typeof taskId === 'string' &&
        taskId !== '' &&
        typeof taskTitle === 'string' &&
        typeof projectPath === 'string' &&
        projectPath !== '' &&
        typeof what === 'string' &&
        Array.isArray(plan) &&
        plan.every((step) => typeof step === 'string')
    );
}

/** A project's name, as the note says it: the checkout's folder. */
export function projectName(projectPath: string): string {
    const parts = projectPath.replace(/\/+$/, '').split('/');
    return parts[parts.length - 1] || projectPath;
}

/**
 * What the proposal look is asked. The task itself goes in the data block
 * (`proposalData`): it is the user's, partly written by others.
 */
export function proposalPrompt(
    projects: readonly RunnerProject[],
    repo: string | null,
    change: {readonly proposal: RunnerProposal; readonly instruction: string} | null = null,
): string {
    const parts = [
        "You are Paz, the user's Task runner in Switchboard. The data block holds one task from the user's task list.",
        'Decide whether it is a small code chore you could do on your own, in one sitting, in one of the projects below: ' +
            'a change to code, configuration, documentation or tests in that repository. ' +
            'It is not one when it needs a person, a meeting, a purchase, an account, a decision only the user can take, ' +
            'or a project not listed.',
        'Projects you know (local repositories):\n' + projects.map((p) => `- ${p.projectPath}`).join('\n'),
        ...(repo ? [`The task is linked to ${repo} already; prefer it.`] : []),
        ...(change
            ? [
                  `You proposed this before:\n${JSON.stringify(change.proposal)}\n` +
                      `The user asked you to change it: ${change.instruction.trim()}`,
              ]
            : []),
        'You only propose: start nothing, change nothing, push nothing.',
        'Answer with JSON only. When it is not such a chore: {"doable": false}. When it is: ' +
            '{"doable": true, "projectPath": "<one of the paths above, exactly>", ' +
            `"what": "<one line: what you would do>", "plan": ["<short step>", ...]} with at most ${MAX_PLAN_STEPS} steps.`,
    ];
    return parts.join('\n\n');
}

/** The most tasks he looks through for a colleague's question. */
const TASKS_ASKED = 60;

/** A colleague's question about the task list, answered as `rules` say (`colleagueLines`); list and question are data. */
export function tasksPrompt(now: number, rules: readonly string[]): string {
    return [
        `It is ${new Date(now).toString()}. You are the user's Task runner. The data block holds the user's open tasks and`,
        'a question a colleague working on something for the user asks you. Answer it from the tasks alone: what is still',
        'open for what the question is about, when it is due, and how full the days it names are.',
        'Never name a task, a client or a person the question is not about: say "other work" instead.',
        ...rules,
    ].join('\n');
}

/** The task list as a question reads it: a line each, once each, done and dropped ones left out. */
export function tasksData(rows: readonly TaskRow[]): string {
    const open = new Map(rows.filter((row) => row.status !== 'Done' && row.status !== 'Dropped').map((r) => [r.id, r]));
    const lines = [...open.values()]
        .slice(0, TASKS_ASKED)
        .map((row) =>
            [
                `- ${row.title}`,
                row.status,
                row.deadline ? `due ${row.deadline}` : null,
                row.today ? 'on today' : null,
                row.client,
                row.effort,
                row.waitingOn ? `waiting on ${row.waitingOn}` : null,
                row.lastUpdate ? `last: ${row.lastUpdate}` : null,
            ]
                .filter(Boolean)
                .join(' · '),
        );
    return `--- The user's open tasks ---\n${lines.join('\n') || '(none)'}`;
}

/** The task as the proposal look and the work errand read it, in their data block. */
export function proposalData(task: {
    readonly title: string;
    readonly brief?: string | null;
    readonly notes?: string | null;
}): string {
    const parts = [`Task: ${task.title}`];
    if (task.brief?.trim()) parts.push(`Brief:\n${task.brief.trim()}`);
    if (task.notes?.trim()) parts.push(`Notes:\n${task.notes.trim()}`);
    return parts.join('\n\n');
}

/**
 * The look's answer as a proposal, or null when it is not a chore he can
 * do, names a project he was not given, or does not parse.
 */
export function parseProposal(
    text: string,
    task: RunnerCandidateContext,
    projects: readonly RunnerProject[],
): RunnerProposal | null {
    const json = lastJsonObject(text);
    if (!json || json.doable !== true) return null;
    const projectPath = typeof json.projectPath === 'string' ? json.projectPath.trim().replace(/\/+$/, '') : '';
    const known = projects.find((project) => project.projectPath.replace(/\/+$/, '') === projectPath);
    if (!known) return null;
    const what = typeof json.what === 'string' ? oneLine(json.what) : '';
    if (!what) return null;
    const plan = Array.isArray(json.plan)
        ? json.plan
              .filter((step): step is string => typeof step === 'string')
              .map(oneLine)
              .filter(Boolean)
              .slice(0, MAX_PLAN_STEPS)
        : [];
    return {taskId: task.taskId, taskTitle: task.title, projectPath: known.projectPath, what, plan};
}

/** The note's title and detail for a proposal. */
export function proposalNote(proposal: RunnerProposal): {title: string; detail: string} {
    return {
        title: `I can do this: ${proposal.taskTitle}`,
        detail: `${proposal.what} (in ${projectName(proposal.projectPath)})`,
    };
}

/**
 * What his work errand is told after Yes: the approved chore and plan, then
 * how it ends: his own branch pushed, a draft pull request with nobody
 * requested, and `finish_work`. The task's own text goes in the data block.
 */
export function errandTask(proposal: RunnerProposal): string {
    const plan = proposal.plan.length
        ? '\n\nThe plan, as approved:\n' + proposal.plan.map((step, i) => `${i + 1}. ${step}`).join('\n')
        : '';
    return [
        `You are Paz, the user's Task runner. Do this chore from the user's task list, as approved: ${proposal.what}${plan}`,
        'Work only in this worktree, on the branch it is on: it is your own, made for this. ' +
            "Make the change, run the project's tests, and commit.",
        'Then push only this branch, with exactly `git push -u origin HEAD`, and open a draft pull request with ' +
            '`gh pr create --draft`, with a title and body that say what you did. ' +
            'Request nobody: no reviewers and no assignees.',
        'Never push to any other branch, never force-push, never mark the pull request ready, never merge or land it.',
        'Finish with finish_work: outcome "done", a note on what you did and the draft pull request\'s URL as link; ' +
            'or outcome "nothing" and why, when it turned out nothing needed doing.',
    ].join('\n\n');
}

/**
 * Whether a proposal went stale, from the task as BlaakTasks answers now:
 * done, dropped, started (In progress, waiting, a pull request or a linked
 * session), changed, or removed. Not when it cannot tell (BlaakTasks off,
 * not set up, unreachable, or refusing for another reason).
 */
export function proposalStale(source: SourceRef, answer: BlaakTasksResult<TaskRow>, started: boolean): boolean {
    if (answer.kind === 'failed') return REMOVED.test(answer.reason);
    if (answer.kind !== 'ok') return false;
    const task = answer.value;
    if (!pickable(task, started)) return true;
    return source.version !== null && source.version !== taskVersion(task);
}

/** How BlaakTasks says a task is not there (any more). */
const REMOVED = /not found|unknown (task|id)|no (such )?task|deleted|archived/i;

function oneLine(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

/** The last `{…}` in the text that parses as a JSON object. */
function lastJsonObject(text: string): Record<string, unknown> | null {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    const tries = [fenced?.[1], text, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)];
    for (const attempt of tries) {
        if (!attempt) continue;
        try {
            const value = JSON.parse(attempt.trim()) as unknown;
            if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
                return value as Record<string, unknown>;
            }
        } catch {
            // Prose around it: try the next shape.
        }
    }
    return null;
}
