/**
 * Paz, the Task runner's `WorkerJob` (#578, decisions #562). The worker loop
 * drives his looks and drafts; this only answers them.
 *
 * - `look`: the user's task lists (BlaakTasks, #244) for open tasks nobody
 *   started, in `RUNNER_VIEWS`. `unknown` when no list could be read (no URL
 *   set, not set up, offline). Tasks he already turned down or was answered
 *   on, at the same version, are not offered again.
 * - `draft`: one proposal look (`WorkerRuns.look`, his memory in its system
 *   prompt) over the task and the local projects he knows: what he would do,
 *   where, and his plan. Not a chore he can do: nothing, and he remembers it
 *   for that version of the task.
 * - `send` (Yes, "Start"): a work errand in his own worktree on its own
 *   branch, told to end with a draft pull request, nobody requested, and
 *   `finish_work`. The task is linked to the errand's session like any start
 *   from a task, so it is set In progress and gets the PR link. Refused when
 *   the task moved on meanwhile.
 * - `redraft`: the same look with the user's change; the new proposal comes
 *   back through `redrafted`.
 * - `answer`: a colleague's question about the task list, which he reads
 *   himself; the run gets it as data and no tools.
 * - `isStale`: the task is done, dropped, removed, started or changed.
 */
import {
    errandTask,
    isCandidateContext,
    isRunnerProposal,
    parseProposal,
    proposalData,
    proposalNote,
    proposalPrompt,
    proposalStale,
    runnerCandidates,
    RUNNER_VIEWS,
    taskIdOf,
    tasksData,
    tasksPrompt,
} from '../../../domain/workforce/runner';
import {colleagueData, colleagueLines, parseColleague, withHelp, withSaid} from '../../../domain/workforce/huddle';
import type {ColleagueAnswer, ColleagueAsk, HuddleLine} from '../../../domain/workforce/huddle';
import {DRAFT_MODEL} from '../../../domain/workforce/runs';
import type {RunnerProject, RunnerProposal} from '../../../domain/workforce/runner';
import type {BlaakTasksResult, TaskDetail, TaskRow, TaskView} from '../../../domain/tasks/model';
import type {Note, NoteInput, NoteResult, SourceRef} from '../../../domain/workforce/notes';
import type {Clock} from '../../ports/clock';
import type {Logger} from '../../ports/logger';
import type {LookResult, SendResult, WorkCandidate, WorkerJob} from '../../ports/worker-job';
import type {WorkerLookRequest, WorkerLookResult} from '../../ports/worker-look';
import type {HuddleWork, Huddling} from './huddles';
import type {WorkRequest, WorkStartResult} from './work-errands';

export interface RunnerJobDeps {
    /** The user's task list, as the tasks service reads it: `off` while no URL is set. */
    tasks: {
        list(query: {view: TaskView}): Promise<BlaakTasksResult<TaskRow[]>>;
        get(taskId: string): Promise<BlaakTasksResult<TaskDetail>>;
        /** Whether a session works on the task already. */
        started(taskId: string): boolean;
        /** The repository the task is linked to, if any. */
        repoOf(taskId: string): string | null;
        /** Link a started session to the task, as a start from the task does (In progress, the PR link). */
        sessionStarted(taskId: string, sessionId: string, projectPath: string): void;
    };
    /** The local projects he knows: repositories' main checkouts. */
    projects: () => readonly RunnerProject[];
    runs: {look(request: WorkerLookRequest): Promise<WorkerLookResult>};
    errands: {start(request: WorkRequest): Promise<WorkStartResult>};
    workforce: {
        redrafted(
            id: string,
            draft: unknown,
            detail?: string | null,
            huddle?: readonly HuddleLine[] | null,
        ): NoteResult;
        history(worker: 'runner'): readonly Note[];
    };
    /** His colleagues, for what a task leaves open. */
    huddles: Huddling;
    clock: Clock;
    log: Logger;
}

export class RunnerJob implements WorkerJob {
    public readonly job = 'runner' as const;
    /** Tasks his look said are not his to do, by source key: the version it said so at. */
    private readonly declined = new Map<string, string | null>();

    constructor(private readonly deps: RunnerJobDeps) {}

    public async look(): Promise<LookResult> {
        const answers = await Promise.all(RUNNER_VIEWS.map((view) => this.deps.tasks.list({view})));
        const rows = answers.flatMap((answer) => (answer.kind === 'ok' ? answer.value : []));
        if (!answers.some((answer) => answer.kind === 'ok')) return {kind: 'unknown', reason: whyNot(answers[0])};
        const answered = this.deps.workforce.history('runner').filter((note) => note.state === 'done');
        const candidates: WorkCandidate[] = runnerCandidates(rows, {
            projects: this.deps.projects(),
            started: (taskId) => this.deps.tasks.started(taskId),
            skip: (source) =>
                (this.declined.has(source.key) && this.declined.get(source.key) === source.version) ||
                answered.some((note) => sameSource(note.source, source)),
        });
        return {kind: 'found', candidates};
    }

    public async draft(candidate: WorkCandidate): Promise<NoteInput | null> {
        const context = candidate.context;
        if (!isCandidateContext(context)) return null;
        const projects = this.deps.projects();
        if (projects.length === 0) return null;
        const detail = await this.deps.tasks.get(context.taskId);
        const task = detail.kind === 'ok' ? detail.value : null;
        const looked = await this.propose(
            context.title,
            proposalPrompt(projects, this.deps.tasks.repoOf(context.taskId)),
            proposalData(task ?? {title: context.title}),
        );
        if ('error' in looked) {
            this.deps.log.info(`[workforce] runner could not draft task ${context.taskId}: ${looked.error}`);
            return null;
        }
        const proposal = parseProposal(looked.text, context, projects);
        if (!proposal) {
            this.declined.set(candidate.source.key, candidate.source.version);
            return null;
        }
        return {
            worker: 'runner',
            kind: 'prepared',
            ...proposalNote(proposal),
            draft: proposal,
            source: candidate.source,
            sessionId: null,
            huddle: looked.said,
        };
    }

    public async send(note: Note): Promise<SendResult> {
        const proposal = note.draft;
        if (!isRunnerProposal(proposal)) return {error: 'This note has no chore to start.'};
        const now = await this.deps.tasks.get(proposal.taskId);
        if (note.source && proposalStale(note.source, now, this.deps.tasks.started(proposal.taskId))) {
            return {error: 'The task moved on since Paz proposed this, so he did not start it.'};
        }
        const started = await this.deps.errands.start({
            worker: 'runner',
            projectPath: proposal.projectPath,
            title: proposal.taskTitle,
            task: errandTask(proposal),
            data: proposalData(now.kind === 'ok' ? now.value : {title: proposal.taskTitle}),
            noteId: note.id,
        });
        if (!started.ok) return {error: started.reason};
        try {
            this.deps.tasks.sessionStarted(proposal.taskId, started.errand.sessionId, proposal.projectPath);
        } catch (err) {
            this.deps.log.warn(`[workforce] runner could not link task ${proposal.taskId}:`, (err as Error).message);
        }
        return {ok: true, link: null};
    }

    public async redraft(note: Note, instruction: string): Promise<void> {
        const before = note.draft;
        if (!isRunnerProposal(before)) {
            this.deps.workforce.redrafted(note.id, note.draft, note.detail);
            return;
        }
        const projects = this.deps.projects();
        const detail = await this.deps.tasks.get(before.taskId);
        const looked = await this.propose(
            before.taskTitle,
            proposalPrompt(projects, this.deps.tasks.repoOf(before.taskId), {proposal: before, instruction}),
            proposalData(detail.kind === 'ok' ? detail.value : {title: before.taskTitle}),
        );
        const proposal: RunnerProposal | null =
            'error' in looked
                ? null
                : parseProposal(looked.text, {taskId: before.taskId, title: before.taskTitle}, projects);
        if (!proposal) {
            this.deps.log.info(`[workforce] runner could not redraft note ${note.id}; it keeps its proposal`);
            this.deps.workforce.redrafted(note.id, before, note.detail);
            return;
        }
        const said = 'error' in looked ? null : looked.said;
        this.deps.workforce.redrafted(note.id, proposal, proposalNote(proposal).detail, said);
    }

    /** A colleague's question about the task list. */
    public async answer(ask: ColleagueAsk): Promise<ColleagueAnswer> {
        const answers = await Promise.all(RUNNER_VIEWS.map((view) => this.deps.tasks.list({view})));
        if (!answers.some((answer) => answer.kind === 'ok')) return {error: whyNot(answers[0])};
        const rows = answers.flatMap((answer) => (answer.kind === 'ok' ? answer.value : []));
        const result = await this.deps.runs.look({
            worker: 'runner',
            prompt: tasksPrompt(this.deps.clock.now(), colleagueLines(ask)),
            data: `${tasksData(rows)}\n\n${colleagueData(ask)}`,
            model: DRAFT_MODEL,
            tools: [],
        });
        return 'error' in result ? result : parseColleague(result.text, ask);
    }

    /** One proposal, asking his colleagues on the way when the task needs them. */
    private propose(about: string, prompt: string, data: string): Promise<HuddleWork> {
        return this.deps.huddles.work('runner', about, (help) =>
            this.deps.runs.look({worker: 'runner', prompt: withHelp(prompt, help), data: withSaid(data, help)}),
        );
    }

    public async isStale(note: Note): Promise<boolean> {
        const taskId = note.source ? taskIdOf(note.source.key) : null;
        if (!note.source || !taskId) return false;
        const answer = await this.deps.tasks.get(taskId);
        return proposalStale(note.source, answer, this.deps.tasks.started(taskId));
    }
}

function sameSource(a: SourceRef | null, b: SourceRef): boolean {
    return a !== null && a.key === b.key && (a.version ?? null) === (b.version ?? null);
}

/** Why no list could be read, in words for the log. */
function whyNot(answer: BlaakTasksResult<unknown> | undefined): string {
    switch (answer?.kind) {
        case 'off':
            return 'no task list is set up';
        case 'notSetUp':
            return 'the task list is not added to Claude Code';
        case 'unreachable':
        case 'failed':
            return `the task list could not be read: ${answer.reason}`;
        default:
            return 'the task list could not be read';
    }
}
