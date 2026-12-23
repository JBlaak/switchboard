/**
 * Done today: what each worker finished since local midnight, for the board's
 * second view. Pure, so it is tested in node.
 *
 * It joins what the app already keeps in different places:
 *
 * - the notes answered today, with the draft that went out (or did not);
 * - the work a yes started (Paz's errands): working, done with his closing
 *   note and draft pull request, or stopped. One that ended today shows even
 *   when its yes was yesterday;
 * - the pull requests that merged today, as Pax's;
 * - the scheduled runs that ended today, as Pa's, with their report.
 *
 * Grouped by worker, the hires before the managers. In a group what was put
 * away (dropped, dismissed, no longer needed, taken over) goes last.
 */
import {isArchiveNote} from './board';
import {asReplyDraft} from './correspondent';
import {isMemoryNote, startOfDay} from './notes';
import {isStoryNote} from './review-story';
import {secretaryDraft} from './secretary';
import {mergedToday} from '../merge-manager/page';
import {durationText} from '../merge-manager/times';
import {runTime} from '../schedule/shelf';
import type {JobId} from './catalogue';
import type {Note} from './notes';
import type {WorkforceView, WorkView} from './view';
import type {LandedView, MergeManagerState} from '../merge-manager/model';
import type {ScheduleManagerFacts, ScheduleRun} from '../schedule/manager';

/** `done` it went out or finished, `working` still going, `trouble` it went wrong, `away` put away unsent. */
export type DoneTone = 'done' | 'working' | 'trouble' | 'away';

export type DoneSource =
    | {readonly kind: 'note'; readonly note: Note; readonly work: WorkView | null}
    | {readonly kind: 'work'; readonly work: WorkView}
    | {readonly kind: 'merged'; readonly pr: LandedView}
    | {readonly kind: 'run'; readonly run: ScheduleRun};

export interface DoneItem {
    readonly id: string;
    readonly worker: JobId;
    readonly at: number;
    readonly title: string;
    /** One line under the title; empty when there is nothing more to say. */
    readonly line: string;
    /** "Reply sent", "Merged", "Dropped". */
    readonly outcome: string;
    readonly tone: DoneTone;
    readonly source: DoneSource;
}

export interface DoneGroup {
    readonly worker: JobId;
    readonly name: string;
    /** "2 finished, 1 put away". */
    readonly summary: string;
    readonly items: readonly DoneItem[];
}

export interface DoneInput {
    readonly view: Pick<WorkforceView, 'workers' | 'doneToday' | 'work'>;
    readonly merge: MergeManagerState;
    readonly schedule: ScheduleManagerFacts | null;
    readonly now: number;
}

export function doneGroups({view, merge, schedule, now}: DoneInput): DoneGroup[] {
    const today = startOfDay(now);
    const work = view.work ?? [];
    const noted = new Set(view.doneToday.map((note) => note.id));
    const items: DoneItem[] = [
        ...view.doneToday.map((note) => noteItem(note, work.find((entry) => entry.noteId === note.id) ?? null)),
        ...work.filter((entry) => entry.noteId === null || !noted.has(entry.noteId)).map(workItem),
        ...mergedToday(merge, today).map(mergedItem),
        ...(schedule?.recentRuns ?? [])
            .filter((run) => run.status !== 'running' && runTime(run) >= today && runTime(run) <= now)
            .map((run) => runItem(run, schedule!)),
    ];
    return [...view.workers]
        .sort((a, b) => Number(a.manager) - Number(b.manager))
        .map((worker) => ({
            worker: worker.job,
            name: worker.name,
            items: items
                .filter((item) => item.worker === worker.job)
                .sort((a, b) => Number(a.tone === 'away') - Number(b.tone === 'away') || b.at - a.at),
        }))
        .filter((group) => group.items.length > 0)
        .map((group) => ({...group, summary: groupSummary(group.items)}));
}

/** "Nothing recorded today from Patrick and Patience."; null when everyone has something, or nobody has. */
export function nothingFrom(workers: WorkforceView['workers'], groups: readonly DoneGroup[]): string | null {
    const names = workers.filter((w) => !groups.some((g) => g.worker === w.job)).map((w) => w.name);
    if (names.length === 0 || groups.length === 0) return null;
    const last = names[names.length - 1]!;
    const said = names.length === 1 ? last : `${names.slice(0, -1).join(', ')} and ${last}`;
    return `Nothing recorded today from ${said}.`;
}

function groupSummary(items: readonly DoneItem[]): string {
    const count = (tone: DoneTone): number => items.filter((item) => item.tone === tone).length;
    return (
        [
            ['done', 'finished'],
            ['working', 'working'],
            ['trouble', 'went wrong'],
            ['away', 'put away'],
        ] as const
    )
        .filter(([tone]) => count(tone) > 0)
        .map(([tone, words]) => `${count(tone)} ${words}`)
        .join(', ');
}

// ── A note ──

function noteItem(note: Note, work: WorkView | null): DoneItem {
    const {draft} = note;
    const sent = note.outcome === 'sent';
    const base = {
        id: note.id,
        worker: note.worker,
        title: isStoryNote(draft) ? `#${draft.number} ${draft.prTitle}` : note.title,
        source: {kind: 'note', note, work} as const,
    };
    if (sent && work) return {...base, at: work.endedAt ?? note.answeredAt ?? work.startedAt, ...workEnd(work)};
    return {
        ...base,
        at: note.answeredAt ?? note.createdAt,
        line: note.outcome === 'dropped' && note.reason ? `Your reason: ${note.reason}` : note.detail,
        outcome: noteOutcome(note),
        tone: sent ? 'done' : 'away',
    };
}

/** How a note ended, in the worker's own terms. */
export function noteOutcome(note: Note): string {
    switch (note.outcome) {
        case 'dropped':
            return isMemoryNote(note) ? 'Only this once' : 'Dropped';
        case 'taken-over':
            return 'Taken over';
        case 'stale':
            return 'No longer needed';
        case 'dismissed':
            return 'Dismissed';
        default:
            return sentOutcome(note);
    }
}

const ANSWERED = {accepted: 'Accepted', declined: 'Declined', tentative: 'Answered maybe'} as const;

function sentOutcome(note: Note): string {
    if (isMemoryNote(note)) return 'Remembered';
    switch (note.worker) {
        case 'reviewer':
            return isStoryNote(note.draft) && note.draft.owner === 'own' ? 'Landed' : 'Review posted';
        case 'correspondent':
            return isArchiveNote(note) ? 'Archived' : 'Reply sent';
        case 'secretary': {
            const parsed = secretaryDraft(note.draft);
            if (!parsed) return 'Done';
            return parsed.kind === 'prep' ? 'Read' : ANSWERED[parsed.response];
        }
        case 'runner':
            return 'Started';
        default:
            return 'Done';
    }
}

// ── The work a yes started ──

function workItem(work: WorkView): DoneItem {
    return {
        id: `work:${work.id}`,
        worker: work.worker,
        at: work.endedAt ?? work.startedAt,
        title: work.title,
        ...workEnd(work),
        source: {kind: 'work', work},
    };
}

function workEnd(work: WorkView): Pick<DoneItem, 'line' | 'outcome' | 'tone'> {
    const line = work.said ?? '';
    switch (work.state) {
        case 'running':
            return {line: `Started at ${clockOf(work.startedAt)}`, outcome: 'Working', tone: 'working'};
        case 'stopped':
            return {line, outcome: 'Stopped', tone: 'trouble'};
        default:
            return {line, outcome: work.nothing ? 'Nothing needed' : 'Done', tone: 'done'};
    }
}

// ── The managers ──

function mergedItem(pr: LandedView): DoneItem {
    const at = pr.stage.kind === 'merged' ? pr.stage.at : pr.landedAt;
    return {
        id: `merged:${pr.key}`,
        worker: 'merge',
        at,
        title: `#${pr.number} ${pr.title}`,
        line: `${pr.repository.slice(pr.repository.indexOf('/') + 1)}, ${durationText(at - pr.landedAt)} from landed to merged`,
        outcome: 'Merged',
        tone: 'done',
        source: {kind: 'merged', pr},
    };
}

const RUN_ENDS: Record<Exclude<ScheduleRun['status'], 'running'>, readonly [outcome: string, tone: DoneTone]> = {
    done: ['Done', 'done'],
    failed: ['Failed', 'trouble'],
    limit: ['Limit hit', 'trouble'],
    missed: ['Missed', 'trouble'],
    skipped: ['Skipped', 'away'],
};

function runItem(run: ScheduleRun, facts: ScheduleManagerFacts): DoneItem {
    const [outcome, tone] = run.status === 'running' ? (['Working', 'working'] as const) : RUN_ENDS[run.status];
    return {
        id: `run:${run.id}`,
        worker: 'schedule',
        at: runTime(run),
        title: facts.schedules.find((entry) => entry.key === run.scheduleKey)?.settings.name || 'Scheduled run',
        line: run.reason ?? (run.report ? firstLine(run.report) : ''),
        outcome,
        tone,
        source: {kind: 'run', run},
    };
}

function firstLine(text: string): string {
    const line = text.split('\n').find((entry) => entry.trim()) ?? '';
    return line.replace(/^[#>*\-\s]+/, '').replace(/[*`]/g, '');
}

function clockOf(at: number): string {
    const date = new Date(at);
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

// ── Where to look further ──

/** What a done item opens, the first one with O. */
export type DoneLink =
    | {readonly kind: 'review'; readonly label: string; readonly noteId: string}
    | {readonly kind: 'url'; readonly label: string; readonly url: string}
    | {readonly kind: 'session'; readonly label: string; readonly sessionId: string}
    | {readonly kind: 'merge'; readonly label: string; readonly key: string}
    | {readonly kind: 'schedule'; readonly label: string; readonly key: string};

export function doneLinks(item: DoneItem): DoneLink[] {
    const {source} = item;
    switch (source.kind) {
        case 'merged':
            return [
                {kind: 'url', label: 'Open on GitHub', url: source.pr.url},
                {kind: 'merge', label: 'Open the Merge manager', key: source.pr.key},
            ];
        case 'run':
            return [{kind: 'schedule', label: 'Open the schedule', key: source.run.scheduleKey}];
        case 'work':
            return [...urlLink(source.work.link, null), session(source.work.sessionId)];
        case 'note': {
            const {note, work} = source;
            const sessionId = work?.sessionId ?? note.sessionId;
            const story = isStoryNote(note.draft);
            return [
                ...(story ? [{kind: 'review', label: 'Open the review page', noteId: note.id} as const] : []),
                ...urlLink(work?.link ?? note.sentLink, note),
                ...(sessionId && !story ? [session(sessionId)] : []),
            ];
        }
    }
}

function session(sessionId: string): DoneLink {
    return {kind: 'session', label: 'Open the session', sessionId};
}

function urlLink(url: string | null, note: Note | null): DoneLink[] {
    if (!url) return [];
    let label = 'Open what was sent';
    if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(url)) label = 'Open the pull request';
    else if (url.startsWith('https://github.com/')) label = 'Open on GitHub';
    else if (note?.worker === 'secretary') label = 'Open in Calendar';
    else if (note?.worker === 'correspondent') {
        label = asReplyDraft(note.draft)?.service === 'slack' ? 'Open in Slack' : 'Open in Gmail';
    }
    return [{kind: 'url', label, url}];
}
