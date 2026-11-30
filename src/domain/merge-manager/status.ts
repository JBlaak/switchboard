/**
 * The Merge manager's page by status: every one of the user's PRs, landed or
 * not, in one of four sections, the one that asks for the user first.
 *
 * | Section    | Status            | Landed PRs                              | Not landed PRs                  |
 * |------------|-------------------|-----------------------------------------|---------------------------------|
 * | Needs you  | Needs you         | Needs you (any reason)                  | Changes asked, Checks failing   |
 * | Moving     | Merging           | The head, being updated or merged       | –                               |
 * |            | Checks running    | The head, its checks running            | Checks running (approved)       |
 * |            | Fixing            | Fixing                                  | –                               |
 * | Waiting    | Ready to land     | –                                       | Approved and green              |
 * |            | In line           | Waiting, Held                           | –                               |
 * |            | Waiting on review | –                                       | In review, No review asked      |
 * | Drafts     | Draft             | –                                       | Draft                           |
 *
 * A conflict is no section of its own: the lane and a fix errand solve it, so
 * it is a flag on the PR where its other state puts it (`ConflictFlag`): a
 * landed PR waiting that a test rebase found will conflict (`will`), a not
 * landed PR GitHub says conflicts with its base (`now`). Only an errand that
 * gives up on one asks the user, and that is Needs you.
 *
 * Drafts starts folded. Merged today stays its own section under them.
 *
 * Within a section: by status in the table's order; within a status landed
 * PRs first, by repository and then their lane order (as `pageLanes` gives
 * them), then the not landed ones newest first.
 *
 * Pure, so the tests hold it still.
 */
import {notLandedKey, notLandedStatus, type NotLandedStatus, type OpenPullRequest} from './not-landed';
import type {PageLane, PageRow} from './page';

export type StatusGroupId = 'needsYou' | 'moving' | 'waiting' | 'drafts';

/** Where a PR is, finer than its section: what its row says and is coloured by. */
export type StatusId = 'needsYou' | 'merging' | 'checks' | 'fixing' | 'ready' | 'line' | 'review' | 'drafts';

/** The colour a section, a status (and its rows' marks) is drawn in. */
export type StatusTone = 'orange' | 'blue' | 'yellow' | 'purple' | 'green' | 'grey';

/** A PR's conflict, on top of its status: GitHub says it conflicts `now`, or a test rebase found it `will`. */
export type ConflictFlag = 'now' | 'will' | null;

export interface StatusGroupInfo {
    readonly id: StatusGroupId;
    /** "Needs you", "Moving", … */
    readonly name: string;
    readonly tone: StatusTone;
    /** Starts folded (Drafts). */
    readonly folded: boolean;
    /** One line beside its name: what being in it means. */
    readonly blurb: string;
}

export interface StatusInfo {
    readonly id: StatusId;
    readonly group: StatusGroupId;
    /** "Checks running", "Ready to land", … */
    readonly name: string;
    readonly tone: StatusTone;
}

/** Every section, in the page's order. */
export const STATUS_GROUPS: readonly StatusGroupInfo[] = [
    {
        id: 'needsYou',
        name: 'Needs you',
        tone: 'orange',
        folded: false,
        blurb: 'Only you can settle these. Landed ones keep their place in the lane until you do.',
    },
    {
        id: 'moving',
        name: 'Moving',
        tone: 'blue',
        folded: false,
        blurb: 'Checks running, being fixed or merging. Nothing to do.',
    },
    {
        id: 'waiting',
        name: 'Ready to land, in line and in review',
        tone: 'grey',
        folded: false,
        blurb: 'Waiting for you to land them, for their turn, or for a reviewer.',
    },
    {id: 'drafts', name: 'Drafts', tone: 'grey', folded: true, blurb: 'Not landed, still drafts.'},
];

/** Every status, in the page's order. */
export const STATUSES: readonly StatusInfo[] = [
    {id: 'needsYou', group: 'needsYou', name: 'Needs you', tone: 'orange'},
    {id: 'merging', group: 'moving', name: 'Merging', tone: 'purple'},
    {id: 'checks', group: 'moving', name: 'Checks running', tone: 'blue'},
    {id: 'fixing', group: 'moving', name: 'Fixing', tone: 'yellow'},
    {id: 'ready', group: 'waiting', name: 'Ready to land', tone: 'green'},
    {id: 'line', group: 'waiting', name: 'In line', tone: 'grey'},
    {id: 'review', group: 'waiting', name: 'Waiting on review', tone: 'grey'},
    {id: 'drafts', group: 'drafts', name: 'Drafts', tone: 'grey'},
];

/** A status's facts. */
export function statusInfo(id: StatusId): StatusInfo {
    return STATUSES.find((status) => status.id === id)!;
}

/** The section a status is in. */
export function groupOfStatus(id: StatusId): StatusGroupId {
    return statusInfo(id).group;
}

/** One row of a section: a landed PR (a lane's row) or a not landed one, with its status and conflict. */
export type StatusItem = (
    | {readonly kind: 'lane'; readonly key: string; readonly row: PageRow}
    | {readonly kind: 'notLanded'; readonly key: string; readonly pr: OpenPullRequest}
) & {readonly status: StatusId; readonly conflict: ConflictFlag};

export interface StatusGroup extends StatusGroupInfo {
    readonly items: readonly StatusItem[];
}

/** The status a landed PR is at. */
export function landedStatus(row: PageRow): StatusId {
    const {stage} = row;
    switch (stage.kind) {
        case 'needsYou':
            return 'needsYou';
        case 'waiting':
        case 'held':
            return 'line';
        case 'head':
            return stage.step === 'checks' ? 'checks' : 'merging';
        case 'fixing':
            return 'fixing';
        case 'merged':
            // Never on the page (`pageLanes` leaves merged PRs out); the nearest status.
            return 'merging';
    }
}

/** A landed PR's conflict: one waiting that a test rebase found will conflict. */
export function landedConflict(row: PageRow): ConflictFlag {
    return row.stage.kind === 'waiting' && row.stage.willConflict ? 'will' : null;
}

/** What stands between a not landed PR and landing, its conflict aside: `notLandedStatus` as if it merged cleanly. */
export function notLandedStatusBesideConflict(pr: OpenPullRequest): Exclude<NotLandedStatus, 'conflicts'> {
    const status = notLandedStatus(pr.mergeable === 'CONFLICTING' ? {...pr, mergeable: 'MERGEABLE'} : pr);
    return status as Exclude<NotLandedStatus, 'conflicts'>;
}

/** The status a not landed PR is at, by `notLandedStatusBesideConflict`. */
export function notLandedStatusId(pr: OpenPullRequest): StatusId {
    switch (notLandedStatusBesideConflict(pr)) {
        case 'changesAsked':
        case 'checksFailing':
            return 'needsYou';
        case 'checksRunning':
            return 'checks';
        case 'ready':
            return 'ready';
        case 'inReview':
        case 'noReview':
            return 'review';
        case 'draft':
            return 'drafts';
    }
}

/** A not landed PR's conflict: GitHub says it conflicts with its base. */
export function notLandedConflict(pr: OpenPullRequest): ConflictFlag {
    return pr.mergeable === 'CONFLICTING' ? 'now' : null;
}

/**
 * The sections with anything in them, in `STATUS_GROUPS`' order. `notLanded`
 * is every not landed PR (already without the landed ones, as `notLanded`
 * gives them).
 */
export function statusGroups(lanes: readonly PageLane[], notLanded: readonly OpenPullRequest[]): StatusGroup[] {
    const byStatus = new Map<StatusId, StatusItem[]>(STATUSES.map((status) => [status.id, []]));
    for (const lane of lanes) {
        for (const row of lane.rows) {
            byStatus
                .get(landedStatus(row))!
                .push({kind: 'lane', key: row.key, row, status: landedStatus(row), conflict: landedConflict(row)});
        }
    }
    const newestFirst = [...notLanded].sort((a, b) => b.createdAt - a.createdAt || b.number - a.number);
    for (const pr of newestFirst) {
        const status = notLandedStatusId(pr);
        byStatus.get(status)!.push({kind: 'notLanded', key: notLandedKey(pr), pr, status, conflict: notLandedConflict(pr)});
    }
    return STATUS_GROUPS.map((group) => ({
        ...group,
        items: STATUSES.filter((status) => status.group === group.id).flatMap((status) => byStatus.get(status.id)!),
    })).filter((group) => group.items.length > 0);
}

/** J/K's order: every item's key, top to bottom through the sections. */
export function statusKeys(groups: readonly StatusGroup[]): string[] {
    return groups.flatMap((group) => group.items.map((item) => item.key));
}

/** One repository's not landed PRs counted by status, in `STATUSES`' order, for "+ 1 ready to land · 2 waiting on review". */
export interface StatusCount {
    readonly id: StatusId;
    readonly name: string;
    readonly count: number;
}

/** `repository` (`owner/repo`, any case)'s not landed items in `groups`, counted by status; empty for none. */
export function notLandedCounts(groups: readonly StatusGroup[], repository: string): StatusCount[] {
    const id = repository.toLowerCase();
    const items = groups.flatMap((group) => group.items);
    return STATUSES.map((status) => ({
        id: status.id,
        name: status.name,
        count: items.filter(
            (item) =>
                item.status === status.id && item.kind === 'notLanded' && item.pr.repository.toLowerCase() === id,
        ).length,
    })).filter((count) => count.count > 0);
}
