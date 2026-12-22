/**
 * Which PRs are landed (#434), and what landing, unlanding and a poll do to
 * them.
 *
 * - **Land** takes an open, non-draft PR: the user's own, or someone else's
 *   in a repository the user can push to. Someone else's is landed at the
 *   commit it is at (`Contributor`): what they push later is Held until it is
 *   approved, or the PR is unlanded and landed again. In a queue lane it
 *   means the `automerge:opt-in` label; in a Switchboard lane, joining the
 *   lane. Either way `autorebase:opt-in` goes: the head is updated by its
 *   lane, nothing else is.
 * - **Unland** takes it back: the queue's labels off in a queue lane, out of
 *   the lane in a Switchboard lane. `autorebase:opt-in` is not put back, and
 *   running CI and errands are left alone.
 * - **A poll** (`syncLane`) folds one repository's lane read in: in a queue
 *   lane every PR of the user's carrying a queue label is landed, wherever
 *   the label was added (someone else's only when it was landed here), and
 *   one that lost them all is unlanded; a landed PR
 *   that was closed without merging unlands itself; each PR's stage is read
 *   again (`stages.ts`). A merged PR keeps its stage, and is dropped
 *   `MERGED_KEPT_MS` after it merged.
 */
import {QUEUE_LABELS} from '../project/merge-queue';
import {byLandOrder, hasLabel, queueLaneStage, switchboardLaneStages} from './stages';
import {landedKey} from './model';
import type {
    Contributor,
    LandedFacts,
    LandedPullRequest,
    LandedView,
    LaneKind,
    LanePullRequestRead,
    LaneRead,
    LaneView,
    MergeManagerState,
    SetAside,
    TrunkRules,
} from './model';

/** How long a merged PR stays in its lane, for the Merge manager's page and the hand-off summary. */
export const MERGED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** The labels that put a PR in a queue lane. */
const QUEUE_LANE_LABELS = [QUEUE_LABELS.optIn, QUEUE_LABELS.next, QUEUE_LABELS.failed];

// ── Land and unland ──

/** Why a PR cannot be landed, or null when it can. */
export function landRefusal(
    read: LanePullRequestRead,
    {viewer, canPush}: Pick<LaneRead, 'viewer' | 'canPush'>,
    {ownOnly = false}: LandOptions = {},
): string | null {
    const mine = isMine(read, viewer);
    if (!mine && ownOnly) return 'Only the user can land someone else’s pull request, with Land it in Switchboard';
    if (read.state !== 'open') return `#${read.number} is ${read.state}`;
    if (read.draft) return 'Mark it ready for review first';
    if (!mine && !canPush) return `You need write access to ${read.repository} to land someone else’s pull request`;
    return null;
}

/** How a land is judged: `ownOnly` for a session's `land` tool, which never lands what someone else wrote. */
export interface LandOptions {
    readonly ownOnly?: boolean;
}

/** Who opened the PR and the commit landed of it, when it is not the user's own. */
function contributorOf(read: LanePullRequestRead, viewer: string): Contributor | null {
    if (isMine(read, viewer)) return null;
    return {login: read.author ?? 'ghost', fork: read.fork, acceptedOid: read.headOid};
}

/**
 * The commit of a contributor's PR that may merge, after a read. A head an
 * allowed reviewer approved is accepted, and so is the user's own update of
 * the accepted one: a merge commit GitHub made and signed, so it holds nothing
 * but that commit and the base. Any other new head leaves it where it was.
 */
export function acceptHead(contributor: Contributor, read: LanePullRequestRead, viewer: string): Contributor {
    if (read.headOid === contributor.acceptedOid) return contributor;
    const updated =
        read.headUpdate !== null &&
        read.headUpdate.from === contributor.acceptedOid &&
        read.headUpdate.by.toLowerCase() === viewer.toLowerCase();
    return updated || read.headApprovedBy.length > 0 ? {...contributor, acceptedOid: read.headOid} : contributor;
}

/** The label writes landing takes. */
export function landLabels(read: LanePullRequestRead, kind: LaneKind): {add: string[]; remove: string[]} {
    const add = kind === 'queue' && !hasLabel(read, QUEUE_LABELS.optIn) ? [QUEUE_LABELS.optIn] : [];
    const remove = hasLabel(read, QUEUE_LABELS.rebaseOptIn) ? [QUEUE_LABELS.rebaseOptIn] : [];
    return {add, remove};
}

/** The labels unlanding takes off: the queue's own, in a queue lane; nothing in a Switchboard lane. */
export function unlandLabels(read: LanePullRequestRead, kind: LaneKind): string[] {
    return kind === 'queue' ? QUEUE_LANE_LABELS.filter((label) => hasLabel(read, label)) : [];
}

/** A PR just landed, waiting until the next pass places it. */
export function landed(read: LanePullRequestRead, kind: LaneKind, now: number, viewer: string): LandedPullRequest {
    const contributor = contributorOf(read, viewer);
    return {
        key: landedKey(read.repository, read.number),
        repository: read.repository,
        number: read.number,
        title: read.title,
        url: read.url,
        headRef: read.headRef,
        lane: kind,
        landedAt: now,
        stage: {kind: 'waiting', willConflict: read.mergeState === 'dirty', position: null},
        setAside: null,
        errand: null,
        ...(contributor ? {contributor} : {}),
    };
}

/** Set a PR aside on the commit it is at, or clear its set-aside (null). */
export function setAside(pr: LandedPullRequest, aside: SetAside | null): LandedPullRequest {
    return {...pr, setAside: aside};
}

// ── A poll ──

/** One repository's lane after a poll: every landed PR in it, and the keys that left. */
export interface LaneSync {
    landed: LandedPullRequest[];
    removed: string[];
}

/**
 * Fold a lane read into the repository's landed PRs (`known`, any order).
 * A landed PR the read left out keeps what it had; a merged one is not read
 * again and keeps its stage. `conflicts` is what test rebases found of
 * waiting PRs in a Switchboard lane (#435), by key; `checksToCome` the PRs
 * there whose checks GitHub may not list yet.
 */
export function syncLane(
    known: readonly LandedPullRequest[],
    read: LaneRead,
    kind: LaneKind,
    now: number,
    conflicts?: ReadonlyMap<string, boolean>,
    checksToCome?: ReadonlySet<string>,
): LaneSync {
    const reads = new Map(read.pullRequests.map((pr) => [landedKey(pr.repository, pr.number), pr]));
    const removed: string[] = [];
    const kept: LandedPullRequest[] = [];
    const byKey = new Map(known.map((pr) => [pr.key, pr]));

    // In a queue lane, the user's PRs carrying a queue label are landed, however the label got there.
    if (kind === 'queue') {
        for (const [key, pr] of reads) {
            if (byKey.has(key) || pr.state !== 'open' || pr.draft) continue;
            if (!isMine(pr, read.viewer) || !QUEUE_LANE_LABELS.some((label) => hasLabel(pr, label))) continue;
            byKey.set(key, landed(pr, kind, now, read.viewer));
        }
    }

    for (const pr of byKey.values()) {
        const fresh = reads.get(pr.key);
        if (pr.stage.kind === 'merged' || !fresh) {
            kept.push(pr);
            continue;
        }
        if (fresh.state === 'closed') removed.push(pr.key);
        else if (kind === 'queue' && fresh.state === 'open' && !QUEUE_LANE_LABELS.some((l) => hasLabel(fresh, l))) {
            removed.push(pr.key);
        } else {
            const stacked = fresh.baseRef && fresh.baseRef !== read.trunk && fresh.baseOid;
            kept.push({
                ...pr,
                title: fresh.title,
                url: fresh.url,
                headRef: fresh.headRef,
                lane: kind,
                ...(stacked ? {stackBaseTip: fresh.baseOid} : {}),
                ...(pr.contributor ? {contributor: acceptHead(pr.contributor, fresh, read.viewer)} : {}),
            });
        }
    }

    const staged =
        kind === 'queue'
            ? stageQueueLane(kept, reads, now)
            : stageSwitchboardLane(kept, reads, read, now, conflicts, checksToCome);
    return {landed: staged, removed};
}

function stageQueueLane(
    prs: readonly LandedPullRequest[],
    reads: ReadonlyMap<string, LanePullRequestRead>,
    now: number,
): LandedPullRequest[] {
    return prs.map((pr) => {
        const fresh = reads.get(pr.key);
        if (pr.stage.kind === 'merged' || !fresh) return pr;
        const aside = pr.setAside && pr.setAside.headOid === fresh.headOid ? pr.setAside : null;
        return {...pr, stage: queueLaneStage(fresh, aside, now, pr.contributor), setAside: aside};
    });
}

function stageSwitchboardLane(
    prs: readonly LandedPullRequest[],
    reads: ReadonlyMap<string, LanePullRequestRead>,
    read: LaneRead,
    now: number,
    conflicts: ReadonlyMap<string, boolean> | undefined,
    checksToCome: ReadonlySet<string> | undefined,
): LandedPullRequest[] {
    const entries = prs
        .filter((pr) => pr.stage.kind !== 'merged' && reads.has(pr.key))
        .map((pr) => ({landed: pr, read: reads.get(pr.key)!}));
    const outcomes = new Map(
        switchboardLaneStages(entries, {trunk: read.trunk, rules: read.rules, now, conflicts, checksToCome}).map(
            (o) => [o.key, o],
        ),
    );
    return prs.map((pr) => {
        const outcome = outcomes.get(pr.key);
        return outcome ? {...pr, stage: outcome.stage, setAside: outcome.setAside} : pr;
    });
}

/** The merged PRs whose time in their lane is up. */
export function expiredMerged(prs: readonly LandedPullRequest[], now: number): string[] {
    return prs.filter((pr) => pr.stage.kind === 'merged' && now - pr.stage.at >= MERGED_KEPT_MS).map((pr) => pr.key);
}

function isMine(pr: LanePullRequestRead, viewer: string): boolean {
    return pr.author !== null && pr.author.toLowerCase() === viewer.toLowerCase();
}

// ── What the renderer is shown ──

/** What a lane view carries beyond the landed PRs (#439), as the service last read it. */
export interface LaneExtras {
    /** Each landed PR's facts, by key. */
    readonly facts?: ReadonlyMap<string, LandedFacts>;
}

/**
 * Every lane with a landed PR, by repository, each in land order with its
 * merged PRs last, and the PRs that need you counted. `rules` are the
 * repositories' trunk rules as last read; `extras` what the page shows besides.
 */
export function mergeManagerState(
    prs: readonly LandedPullRequest[],
    rules: ReadonlyMap<string, TrunkRules>,
    extras: LaneExtras = {},
): MergeManagerState {
    const byRepository = new Map<string, LandedPullRequest[]>();
    for (const pr of prs) {
        const repository = pr.repository.toLowerCase();
        byRepository.set(repository, [...(byRepository.get(repository) ?? []), pr]);
    }
    const lanes = [...byRepository.values()]
        .map((lane) => laneView(lane, rules, extras))
        .sort((a, b) => a.repository.localeCompare(b.repository));
    return {lanes, needsYou: prs.filter((pr) => pr.stage.kind === 'needsYou').length};
}

function laneView(
    prs: readonly LandedPullRequest[],
    rules: ReadonlyMap<string, TrunkRules>,
    extras: LaneExtras,
): LaneView {
    const ordered = prs.map((pr) => ({landed: pr})).sort(byLandOrder);
    const open = ordered.filter(({landed}) => landed.stage.kind !== 'merged');
    const done = ordered.filter(({landed}) => landed.stage.kind === 'merged');
    const kind = (open[0] ?? ordered[0]).landed.lane;
    const repository = ordered[0].landed.repository;
    let next = open.some(({landed}) => landed.stage.kind === 'head') ? 2 : 1;
    const place = (pr: LandedPullRequest): number | null => {
        if (pr.stage.kind === 'head') return 1;
        if (pr.stage.kind !== 'waiting') return null;
        return kind === 'queue' ? pr.stage.position : next++;
    };
    const placed = (pr: LandedPullRequest): LandedView => {
        const facts = pr.stage.kind === 'merged' ? undefined : extras.facts?.get(pr.key);
        return {...pr, place: place(pr), ...(facts ? {facts} : {})};
    };
    return {
        repository,
        kind,
        approvalLostOnPush:
            kind === 'switchboard' && (rules.get(repository.toLowerCase())?.approvalLostOnPush ?? false),
        pullRequests: [...open, ...done].map(({landed}) => placed(landed)),
    };
}

/** A landed PR as its lane shows it, place and all; null when it is not landed. */
export function landedView(state: MergeManagerState, key: string): LandedView | null {
    for (const lane of state.lanes) {
        const found = lane.pullRequests.find((pr) => pr.key === key);
        if (found) return found;
    }
    return null;
}
