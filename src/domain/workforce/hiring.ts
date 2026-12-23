/**
 * Hiring (#579, decisions #559, #560, #564), as pure rules: what Settings ›
 * Workforce says about each job, the three hiring questions turned into
 * memory seeds, and when a hire is refused.
 *
 * - Only the new jobs are hired here; a manager is hired by its own switch
 *   (`hire.ts`), so its row links to where that switch is.
 * - Each of the three questions can be skipped: a blank answer seeds nothing.
 * - The first new hire brings the office, the board and the sidebar line
 *   (`officeShown`); the hire's confirm step says so.
 */
import {isNewJob, jobSpec} from './catalogue';
import {managerHired, officeShown} from './hire';
import {seedQuestions} from './memory';
import {jobConnectors} from './runs';
import type {JobId, ManagerJob} from './catalogue';
import type {ManagerSwitches} from './hire';
import type {SeedAnswer} from './memory';

/** An answer is kept to this many characters: it goes into a memory file, not an essay. */
export const MAX_ANSWER_LENGTH = 2000;

/** What each job does, in one line, for its Workforce row. */
const DOES: Readonly<Record<JobId, string>> = {
    bug: 'Watches Bugsnag for errors worth a fix and prepares the fix.',
    issue: 'Keeps an eye on the issues in your projects and drafts what to do about them.',
    merge: 'Lands the pull requests you hand it and sends fix errands when checks fail.',
    schedule: 'Runs the schedules you turned on, at night or when they say.',
    reviewer: 'Drafts a review for each pull request waiting on yours.',
    correspondent:
        'Drafts replies to messages that have waited for you, and suggests archiving finished email threads.',
    secretary: 'Prepares your meetings and drafts answers to invites.',
    runner: 'Picks up small tasks from your lists and proposes how to do them.',
};

/** What a job reads and what it needs set up, in words. */
const NEEDS: Readonly<Record<JobId, string>> = {
    bug: 'Bugsnag, with a project linked',
    issue: 'GitHub issues in projects that watch them',
    merge: 'The pull requests you hand it',
    schedule: 'The schedules you turned on',
    reviewer: 'GitHub review requests for you, in repositories you have a local project for',
    correspondent: '',
    secretary: '',
    runner: 'Your task lists (the Tasks URL under Integrations) and the projects you have here',
};

export function jobDoes(job: JobId): string {
    return DOES[job];
}

/** "Reads Slack and Gmail through your claude.ai connectors", from `JOB_CONNECTORS` where the job has some. */
export function jobNeeds(job: JobId): string {
    const connectors = jobConnectors(job);
    if (connectors.length > 0) return `${listed(connectors)}, through your claude.ai connectors`;
    return NEEDS[job];
}

function listed(items: readonly string[]): string {
    if (items.length <= 1) return items.join('');
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** The job's three hiring questions with what was typed for each; a blank one is skipped (null). */
export function seedAnswers(job: JobId, answers: readonly (string | null | undefined)[]): SeedAnswer[] {
    return seedQuestions(job).map((question, i) => {
        const typed = answers[i];
        const answer = typeof typed === 'string' ? typed.trim().slice(0, MAX_ANSWER_LENGTH) : '';
        return {question, answer: answer || null};
    });
}

/** Why `job` cannot be hired now, or null: managers come with their switch, and nobody is hired twice. */
export function hireRefusal(job: JobId, hired: readonly JobId[]): string | null {
    const {name} = jobSpec(job);
    if (!isNewJob(job)) return `${name} is hired by its own switch.`;
    if (hired.includes(job)) return `${name} is already hired.`;
    return null;
}

/** Whether hiring now brings the office: no new job is hired yet. */
export function hireBringsOffice(hired: readonly JobId[]): boolean {
    return !officeShown(hired);
}

/** The confirm step's line about the office, for the first new hire only. */
export function officeLine(job: JobId, hired: readonly JobId[]): string | null {
    if (!hireBringsOffice(hired)) return null;
    const {name} = jobSpec(job);
    return `${name} is your first new hire, so the office takes the empty screen's place: ${name}'s desk, the board for notes and a line for them in the sidebar.`;
}

/** Where a manager's switch is, for its link on the Workforce page. */
export type SwitchPlace = 'bugsnag-settings' | 'issue-manager' | 'merge-manager' | 'schedule-manager';

export interface ManagerSwitchInfo {
    readonly place: SwitchPlace;
    /** The link's words: "Bugsnag settings", "Open the Merge manager". */
    readonly link: string;
    /** "Hired: a Bugsnag project is linked", "Off until a schedule is on". */
    readonly line: string;
}

const SWITCHES: Readonly<Record<ManagerJob, {place: SwitchPlace; link: string; on: string; off: string}>> = {
    bug: {
        place: 'bugsnag-settings',
        link: 'Bugsnag settings',
        on: 'Hired: a Bugsnag project is linked',
        off: 'Off until a Bugsnag project is linked',
    },
    issue: {
        place: 'issue-manager',
        link: 'Open the Issue manager',
        on: 'Hired: a project watches its issues',
        off: 'Off until a project watches its issues',
    },
    merge: {
        place: 'merge-manager',
        link: 'Open the Merge manager',
        on: 'Hired: always on',
        off: 'Hired: always on',
    },
    schedule: {
        place: 'schedule-manager',
        link: 'Open the Schedule manager',
        on: 'Hired: a schedule is on',
        off: 'Off until a schedule is on',
    },
};

/** A manager's row: hired or not by its switch, and where that switch is. */
export function managerSwitch(job: ManagerJob, switches: ManagerSwitches): ManagerSwitchInfo {
    const entry = SWITCHES[job];
    return {place: entry.place, link: entry.link, line: managerHired(job, switches) ? entry.on : entry.off};
}

/** The managers' switches as the hired list shows them: a manager in it has its switch on. */
export function switchesOf(hired: readonly JobId[]): ManagerSwitches {
    return {bug: hired.includes('bug'), issue: hired.includes('issue'), schedule: hired.includes('schedule')};
}
