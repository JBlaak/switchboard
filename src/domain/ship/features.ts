/**
 * A project's ship status: its features, each with its pieces on the ladder.
 *
 * The features are:
 * - every open plan (a map when it is a wayfinder map), its pieces being its
 *   issues in the plan's drawing order, those closed as not planned left out;
 * - every loose issue, one piece each;
 * - every issue closed by a merged PR that is neither in a plan nor loose any
 *   more (loose issues are read open only), named after that PR;
 * - every open or merged PR that is no piece's PR and closes none of the
 *   issues above: a loose PR, one piece, the PR itself.
 *
 * A feature stands where its slowest unfinished piece stands, at the top when
 * every piece is done. It is stopped when any piece is, done when all are.
 * Its Now sentence is what holds it back (the slowest stopped piece, with its
 * number when the feature has more than one), the slowest piece's in a plan
 * still moving ("Slowest: #218 planned"), or its newest piece's when done.
 *
 * Order: stopped features first, then the rest by rung, low first, then the
 * done ones by when they shipped, newest first; ties go to the newest number.
 */
import {layOutPlan} from '../plan/layout';
import {issueKeyString, sameIssue, STANDALONE_PLAN_LABEL, type IssueKey, type Plan} from '../plan/model';
import type {RepositoryIssue} from '../project/overview';
import {sameRepository} from '../project/repo-url';
import {ladderOf, RELEASE_ENVIRONMENT, RELEASE_LABEL} from './ladder';
import type {EnvironmentReach, MergedPullRequest, ShipFeature, ShipInput, ShipPiece, ShipStatus} from './model';
import {issueStage, pieceOf, pullRequestStage, type IssueFacts, type PieceStage} from './pieces';

function lowerFirst(text: string): string {
    return text.charAt(0).toLowerCase() + text.slice(1);
}

function matchKey(issue: IssueKey): string {
    return issueKeyString(issue).toLowerCase();
}

/** The rungs after Merged the pieces are marked against, in step with the ladder. */
function reachesOf(input: ShipInput): EnvironmentReach[] {
    if (input.source === 'none') return [];
    if (input.source === 'tags') {
        const release = input.environments.find((environment) => environment.name === RELEASE_ENVIRONMENT);
        return [
            release ?? {
                name: RELEASE_ENVIRONMENT,
                label: RELEASE_LABEL,
                latestSuccessAt: null,
                failedAt: null,
                reached: [],
            },
        ];
    }
    return [...input.environments];
}

function featureOf(
    base: Pick<ShipFeature, 'key' | 'kind' | 'repository' | 'number' | 'title'>,
    pieces: ShipPiece[],
    top: number,
): ShipFeature {
    if (pieces.length === 0) {
        return {...base, pieces, at: 0, state: 'moving', now: 'No issues yet', shippedAt: null};
    }
    const slowest = (candidates: ShipPiece[]) => [...candidates].sort((a, b) => a.at - b.at || a.number - b.number)[0];
    const many = pieces.length > 1;
    const stopped = pieces.filter((piece) => piece.state === 'stopped');
    const unfinished = pieces.filter((piece) => piece.state !== 'done');

    if (unfinished.length === 0) {
        const time = (piece: ShipPiece) => (piece.shippedAt ? Date.parse(piece.shippedAt) || 0 : 0);
        const newest = [...pieces].sort((a, b) => time(b) - time(a) || b.number - a.number)[0];
        const shipped = pieces.map((piece) => piece.shippedAt).filter((at): at is string => at !== null);
        const shippedAt = shipped.length ? shipped.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)) : null;
        return {...base, pieces, at: top, state: 'done', now: newest.now, shippedAt};
    }

    const holder = slowest(unfinished);
    if (stopped.length > 0) {
        const first = slowest(stopped);
        const now = many ? '#' + first.number + ' ' + lowerFirst(first.now) : first.now;
        return {...base, pieces, at: holder.at, state: 'stopped', now, shippedAt: null};
    }
    const now = many ? 'Slowest: #' + holder.number + ' ' + lowerFirst(holder.now) : holder.now;
    return {...base, pieces, at: holder.at, state: 'moving', now, shippedAt: null};
}

function compareFeatures(a: ShipFeature, b: ShipFeature): number {
    const group = (feature: ShipFeature) => (feature.state === 'stopped' ? 0 : feature.state === 'moving' ? 1 : 2);
    const byGroup = group(a) - group(b);
    if (byGroup !== 0) return byGroup;
    if (a.state === 'done') {
        const time = (feature: ShipFeature) => (feature.shippedAt ? Date.parse(feature.shippedAt) || 0 : 0);
        return time(b) - time(a) || b.number - a.number;
    }
    return a.at - b.at || b.number - a.number;
}

export function shipStatusOf(input: ShipInput): ShipStatus {
    const reaches = reachesOf(input);
    const ladder = ladderOf(input.source, reaches);
    const top = ladder.length - 1;
    const repository = input.repository;

    const openPullRequests = input.openPullRequests.filter((pr) => pr.state === 'open');
    const inRepository = (issue: IssueKey) => sameRepository(issue.repository, repository);
    const closesIssue = (pr: {closes: readonly IssueKey[]}, issue: IssueKey) =>
        pr.closes.some((closed) => sameIssue(closed, issue));
    const mergedByNumber = new Map<number, MergedPullRequest>();
    for (const pr of input.mergedPullRequests) mergedByNumber.set(pr.number, pr);

    /** Issues that are pieces, and the PRs pieces carry. */
    const pieceIssues = new Set<string>();
    const usedPullRequests = new Set<number>();

    const piece = (subject: Parameters<typeof pieceOf>[0]): ShipPiece => {
        const made = pieceOf(subject, reaches);
        if (made.pullRequest !== null) usedPullRequests.add(made.pullRequest);
        return made;
    };

    const issueFacts = (
        issue: IssueKey & {state: 'open' | 'closed'; closedAs: IssueFacts['closedAs']; updatedAt: string},
        extra: {
            planned: boolean;
            locked: boolean;
            blockedBy: number | null;
            claimed: boolean;
            planPullRequests: readonly {number: number; state: 'open' | 'merged' | 'closed'}[];
        },
    ): IssueFacts => {
        const planOpen = new Set(extra.planPullRequests.filter((pr) => pr.state === 'open').map((pr) => pr.number));
        const merged = new Map<number, {number: number; mergedAt: string | null}>();
        for (const pr of input.mergedPullRequests) {
            if (closesIssue(pr, issue)) merged.set(pr.number, {number: pr.number, mergedAt: pr.mergedAt});
        }
        for (const pr of extra.planPullRequests) {
            if (pr.state === 'merged' && !merged.has(pr.number)) {
                merged.set(pr.number, {number: pr.number, mergedAt: mergedByNumber.get(pr.number)?.mergedAt ?? null});
            }
        }
        return {
            state: issue.state,
            closedAs: issue.closedAs,
            updatedAt: issue.updatedAt,
            planned: extra.planned,
            locked: extra.locked,
            blockedBy: extra.blockedBy,
            session: input.building.some((building) => sameIssue(building, issue)),
            claimed: extra.claimed,
            openPullRequests: openPullRequests.filter((pr) => closesIssue(pr, issue) || planOpen.has(pr.number)),
            mergedPullRequests: [...merged.values()],
        };
    };

    const features: ShipFeature[] = [];

    // Plans and maps.
    for (const plan of input.plans) {
        pieceIssues.add(matchKey(plan));
        for (const issue of plan.issues) pieceIssues.add(matchKey(issue));
    }
    for (const plan of input.plans) {
        features.push(planFeature(plan));
    }

    function planFeature(plan: Plan): ShipFeature {
        const layout = layOutPlan(plan);
        const byKey = new Map(plan.issues.map((issue) => [issueKeyString(issue), issue]));
        const everyIssue = [...plan.issues, ...plan.outside];
        const ordered = layout.levels.flat().map((key) => byKey.get(issueKeyString(key))!);
        const pieces: ShipPiece[] = [];
        for (const issue of ordered) {
            const locked = layout.stateOf(issue) === 'locked';
            const blocker = locked
                ? issue.blockedBy
                      .map((key) => everyIssue.find((other) => sameIssue(other, key)))
                      .find((other) => other !== undefined && other.state === 'open' && !sameIssue(other, issue))
                : undefined;
            const stage = issueStage(
                issueFacts(issue, {
                    planned: true,
                    locked,
                    blockedBy: blocker ? blocker.number : null,
                    claimed: plan.wayfinder === true && issue.claimed === true,
                    planPullRequests: issue.pullRequests,
                }),
            );
            if (stage === null) continue;
            pieces.push(
                piece({kind: 'issue', repository: issue.repository, number: issue.number, title: issue.title, stage}),
            );
        }
        return featureOf(
            {
                key: issueKeyString(plan),
                kind: plan.wayfinder ? 'map' : 'plan',
                repository: plan.repository,
                number: plan.number,
                title: plan.title,
            },
            pieces,
            top,
        );
    }

    // Loose issues.
    for (const issue of input.looseIssues) {
        if (issue.state !== 'open' || pieceIssues.has(matchKey(issue))) continue;
        pieceIssues.add(matchKey(issue));
        features.push(looseIssueFeature(issue));
    }

    function looseIssueFeature(issue: RepositoryIssue): ShipFeature {
        const labelled = issue.labels.some((label) => label.name.toLowerCase() === STANDALONE_PLAN_LABEL);
        const stage = issueStage(
            issueFacts(
                {...issue, closedAs: null},
                {planned: labelled, locked: false, blockedBy: null, claimed: false, planPullRequests: []},
            ),
        )!;
        const made = piece({
            kind: 'issue',
            repository: issue.repository,
            number: issue.number,
            title: issue.title,
            stage,
        });
        return featureOf(
            {key: made.key, kind: 'issue', repository: issue.repository, number: issue.number, title: issue.title},
            [made],
            top,
        );
    }

    // Closed issues known only from the merged PRs that closed them.
    const closedByMerge = new Map<string, {issue: IssueKey; pullRequests: MergedPullRequest[]}>();
    for (const pr of input.mergedPullRequests) {
        for (const issue of pr.closes) {
            if (!inRepository(issue) || pieceIssues.has(matchKey(issue))) continue;
            const entry = closedByMerge.get(matchKey(issue)) ?? {issue, pullRequests: []};
            entry.pullRequests.push(pr);
            closedByMerge.set(matchKey(issue), entry);
        }
    }
    for (const {issue, pullRequests} of closedByMerge.values()) {
        pieceIssues.add(matchKey(issue));
        const newest = [...pullRequests].sort(
            (a, b) => (Date.parse(b.mergedAt) || 0) - (Date.parse(a.mergedAt) || 0) || b.number - a.number,
        )[0];
        const stage: PieceStage = {
            kind: 'merged',
            pullRequest: newest.number,
            mergedAt: newest.mergedAt,
            fallbackAt: newest.mergedAt,
        };
        const made = piece({
            kind: 'issue',
            repository: issue.repository,
            number: issue.number,
            title: newest.title,
            stage,
        });
        features.push(
            featureOf(
                {key: made.key, kind: 'issue', repository: issue.repository, number: issue.number, title: newest.title},
                [made],
                top,
            ),
        );
    }

    // Loose PRs: no piece's PR, closing no piece's issue.
    const loose = (pr: {number: number; closes: readonly IssueKey[]}) =>
        !usedPullRequests.has(pr.number) && !pr.closes.some((issue) => pieceIssues.has(matchKey(issue)));
    const loosePullRequestFeature = (
        pr: {repository: string; number: number; title: string},
        stage: PieceStage,
    ): ShipFeature => {
        const made = pieceOf(
            {kind: 'pull-request', repository: pr.repository, number: pr.number, title: pr.title, stage},
            reaches,
        );
        return featureOf(
            {key: made.key, kind: 'pull-request', repository: pr.repository, number: pr.number, title: pr.title},
            [made],
            top,
        );
    };
    for (const pr of openPullRequests) {
        if (!loose(pr)) continue;
        features.push(loosePullRequestFeature(pr, pullRequestStage(pr)));
    }
    for (const pr of input.mergedPullRequests) {
        if (!loose(pr)) continue;
        features.push(
            loosePullRequestFeature(pr, {
                kind: 'merged',
                pullRequest: pr.number,
                mergedAt: pr.mergedAt,
                fallbackAt: pr.mergedAt,
            }),
        );
    }

    return {repository, source: input.source, ladder, features: features.sort(compareFeatures)};
}
