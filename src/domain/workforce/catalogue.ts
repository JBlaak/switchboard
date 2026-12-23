/**
 * The workforce's jobs (#568, for #567): every worker Switchboard knows,
 * what it is called, its share of the week by default, what it never does,
 * the tools a headless run of it may use, and whether it works per project.
 *
 * One worker per job, so a job id is also its worker's id. The four managers
 * (Bug, Issue, Merge, Schedule) were there before the workforce; the four new
 * jobs (Reviewer, Correspondent, Secretary, Task runner) only work once hired
 * (`GLOSSARY.md`, Workforce).
 */
import {CORRESPONDENT_READ_TOOLS, CORRESPONDENT_SEND_TOOLS} from './correspondent';
import {SECRETARY_READ_TOOLS, SECRETARY_SEND_TOOLS} from './secretary';

/** The managers: hired exactly when their own switch is on (see `hire.ts`). */
export type ManagerJob = 'bug' | 'issue' | 'merge' | 'schedule';

/** The new jobs: hired through Settings › Workforce only. */
export type NewJob = 'reviewer' | 'correspondent' | 'secretary' | 'runner';

/** A worker's job, which is also its id. */
export type JobId = ManagerJob | NewJob;

export const MANAGER_JOBS: readonly ManagerJob[] = ['bug', 'issue', 'merge', 'schedule'];
export const NEW_JOBS: readonly NewJob[] = ['reviewer', 'correspondent', 'secretary', 'runner'];
/** Every job, in the order Settings › Workforce lists them. */
export const JOBS: readonly JobId[] = [...MANAGER_JOBS, ...NEW_JOBS];

/**
 * A worker's share of the week.
 *
 * - `percent`: about this percent of the week's all-models limit.
 * - `no-limit`: never stops, not even at the workforce cap (the Merge manager).
 * - `today`: a manager spending what it spends today, which nothing meters
 *   yet; the ledger (#569) turns it into a share (Pa's schedules' week cap
 *   becomes Pa's).
 */
export type Share =
    {readonly kind: 'percent'; readonly percent: number} | {readonly kind: 'no-limit'} | {readonly kind: 'today'};

export interface JobSpec {
    readonly job: JobId;
    /** The worker's Patch name: "Patricia". */
    readonly name: string;
    /** What the job is called: "Reviewer", "Bug manager". */
    readonly title: string;
    /** A manager, or a new job. */
    readonly manager: boolean;
    readonly defaultShare: Share;
    /** What it never does, in words, for its desk. Its runs' tool limits follow from it (#557). */
    readonly never: readonly string[];
    /**
     * The tools a headless run of it gets, exactly, as `--allowedTools` takes
     * them. A placeholder until the runs land (#569): the managers run as
     * they do today and have none here.
     */
    readonly allowedTools: readonly string[];
    /**
     * The tools its work errand gets after your yes (`WorkErrands`), when they
     * differ from its looks' and drafts': only a job whose yes does the work
     * itself (Paz writes, commits, pushes his branch and opens a draft PR).
     * Absent: the errand gets `allowedTools`.
     */
    readonly workTools?: readonly string[];
    /**
     * The tools that send, post or reply for the user. Never part of a run's
     * tools by default: only the run that sends an approved note gets one,
     * the one it needs (`WorkerLookRequest.tools`).
     */
    readonly sendTools: readonly string[];
    /** Whose Claude settings its runs load (`--setting-sources`); absent, the CLI's default. */
    readonly settingSources?: 'user';
    /** Refused to every run of it, sub-agents included, whatever the user's own settings allow. */
    readonly deniedTools?: readonly string[];
    /** Extra tools for a deep draft (`WorkerDraftRequest.deep`); refused to every other run. */
    readonly deepTools?: readonly string[];
    /** Whether it works per repository, so its memory has a file per project (#571). */
    readonly hasProjects: boolean;
}

/** What a drafting run may use: read the code and run its tests, nothing that writes or sends. */
const READ_AND_TEST: readonly string[] = ['Read', 'Grep', 'Glob', 'ToolSearch', 'Bash(npm test:*)'];
/**
 * What Paz's work errand may use, in his own worktree on his own branch:
 * read, edit, run the tests, commit, push that branch only (exactly
 * `git push -u origin HEAD`, so no other branch and no force) and open a
 * draft pull request. Nothing marks a pull request ready, merges or lands.
 */
const RUNNER_WORK: readonly string[] = [
    'Read',
    'Grep',
    'Glob',
    'ToolSearch',
    'Edit',
    'Write',
    'Bash(npm test:*)',
    'Bash(npm run:*)',
    'Bash(git status:*)',
    'Bash(git diff:*)',
    'Bash(git log:*)',
    'Bash(git add:*)',
    'Bash(git commit:*)',
    'Bash(git push -u origin HEAD)',
    'Bash(gh pr create --draft:*)',
];
/**
 * The Reviewer's draft (#575): read and test, plus checking out the PR head
 * in its scratch worktree, reading the PR with `gh`'s read-only commands, and
 * the user's installed review skills. No `gh` write, no `gh api`: posting is
 * only ever `send`, after the user's yes.
 */
const REVIEWER_TOOLS: readonly string[] = [
    ...READ_AND_TEST,
    'Skill',
    'Bash(git fetch:*)',
    'Bash(git checkout:*)',
    'Bash(git diff:*)',
    'Bash(git log:*)',
    'Bash(git show:*)',
    'Bash(gh pr view:*)',
    'Bash(gh pr diff:*)',
    'Bash(gh pr checks:*)',
    // The need behind a change is often only in the issue it names.
    'Bash(gh issue view:*)',
];
/**
 * What could write to GitHub or a remote, refused outright: the review skill
 * a deep draft loads says to post, and the user's own settings may allow it.
 */
const REVIEWER_DENIED: readonly string[] = [
    'Bash(gh api:*)',
    'Bash(gh pr review:*)',
    'Bash(gh pr comment:*)',
    'Bash(gh pr edit:*)',
    'Bash(gh pr merge:*)',
    'Bash(gh pr close:*)',
    'Bash(gh pr reopen:*)',
    'Bash(gh pr ready:*)',
    'Bash(gh pr create:*)',
    'Bash(gh issue artifact:*)',
    'Bash(gh issue close:*)',
    'Bash(gh issue comment:*)',
    'Bash(gh issue create:*)',
    'Bash(gh issue new:*)',
    'Bash(gh issue delete:*)',
    'Bash(gh issue develop:*)',
    'Bash(gh issue edit:*)',
    'Bash(gh issue lock:*)',
    'Bash(gh issue pin:*)',
    'Bash(gh issue reopen:*)',
    'Bash(gh issue transfer:*)',
    'Bash(gh issue unlock:*)',
    'Bash(gh issue unpin:*)',
    'Bash(gh workflow:*)',
    'Bash(gh run:*)',
    'Bash(gh release:*)',
    'Bash(git push:*)',
];
/** What a run reading the user's messages and calendar may use: read only, through the connectors it finds. */
const READ_ONLY: readonly string[] = ['Read', 'Grep', 'Glob', 'ToolSearch'];

const SPECS: Readonly<Record<JobId, JobSpec>> = {
    bug: {
        job: 'bug',
        name: 'Patrick',
        title: 'Bug manager',
        manager: true,
        defaultShare: {kind: 'today'},
        never: ['Never marks an error fixed in Bugsnag without your yes'],
        allowedTools: [],
        sendTools: [],
        hasProjects: true,
    },
    issue: {
        job: 'issue',
        name: 'Patience',
        title: 'Issue manager',
        manager: true,
        defaultShare: {kind: 'today'},
        never: ['Never closes or comments on an issue without your yes'],
        allowedTools: [],
        sendTools: [],
        hasProjects: true,
    },
    merge: {
        job: 'merge',
        name: 'Pax',
        title: 'Merge manager',
        manager: true,
        defaultShare: {kind: 'no-limit'},
        never: ['Never lands a pull request you did not hand it', 'Never approves a pull request'],
        allowedTools: [],
        sendTools: [],
        hasProjects: true,
    },
    schedule: {
        job: 'schedule',
        name: 'Pa',
        title: 'Schedule manager',
        manager: true,
        defaultShare: {kind: 'today'},
        never: ['Never runs a schedule you did not turn on'],
        allowedTools: [],
        sendTools: [],
        hasProjects: true,
    },
    reviewer: {
        job: 'reviewer',
        name: 'Patricia',
        title: 'Reviewer',
        manager: false,
        defaultShare: {kind: 'percent', percent: 5},
        never: ['Never approves a pull request', 'Never merges', 'Never comments without your yes'],
        allowedTools: REVIEWER_TOOLS,
        sendTools: [],
        // She works in a checkout of someone's PR: its .claude folder must not
        // decide what runs, also when a session continues there.
        settingSources: 'user',
        deniedTools: REVIEWER_DENIED,
        deepTools: ['Agent'],
        hasProjects: true,
    },
    correspondent: {
        job: 'correspondent',
        name: 'Pattie',
        title: 'Correspondent',
        manager: false,
        defaultShare: {kind: 'percent', percent: 2},
        never: [
            'Never sends without your yes',
            'Never archives without your yes',
            'Never reacts, labels or marks as read',
            'Never starts a new thread',
        ],
        allowedTools: [...READ_ONLY, ...CORRESPONDENT_READ_TOOLS],
        sendTools: CORRESPONDENT_SEND_TOOLS,
        hasProjects: false,
    },
    secretary: {
        job: 'secretary',
        name: 'Patsy',
        title: 'Secretary',
        manager: false,
        defaultShare: {kind: 'percent', percent: 2},
        never: ['Never creates, moves or deletes events', 'Never responds without your yes'],
        allowedTools: [...READ_ONLY, ...SECRETARY_READ_TOOLS],
        sendTools: SECRETARY_SEND_TOOLS,
        hasProjects: false,
    },
    runner: {
        job: 'runner',
        name: 'Paz',
        title: 'Task runner',
        manager: false,
        defaultShare: {kind: 'percent', percent: 8},
        never: [
            'Never pushes outside his own branch',
            "Never force-pushes someone else's branch",
            'Never lands',
            'Never marks a pull request ready',
        ],
        // His looks only read the task and the projects he knows: he proposes, he starts nothing.
        allowedTools: READ_ONLY,
        workTools: RUNNER_WORK,
        sendTools: [],
        hasProjects: true,
    },
};

/** The job's spec. */
export function jobSpec(job: JobId): JobSpec {
    return SPECS[job];
}

/** Every job's spec, in `JOBS` order. */
export function catalogue(): JobSpec[] {
    return JOBS.map((job) => SPECS[job]);
}

export function isJobId(value: unknown): value is JobId {
    return typeof value === 'string' && (JOBS as readonly string[]).includes(value);
}

export function isNewJob(value: unknown): value is NewJob {
    return typeof value === 'string' && (NEW_JOBS as readonly string[]).includes(value);
}

/** "Patricia · Reviewer". */
export function workerLabel(job: JobId): string {
    const spec = SPECS[job];
    return `${spec.name} · ${spec.title}`;
}
