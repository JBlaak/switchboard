/**
 * Ship status's back end: everything a project's ladder is drawn from, read
 * and handed to the domain rules (`shipStatusOf`) in one `ShipInput`.
 *
 * **What it reuses.** The open plans, open issues and open PRs are the project
 * page's own reads (`ProjectOverviewService.repositoryReads`), kept and
 * refreshed with the page's, and its plans are read in full through
 * PlanService there, so asking for Ship status next to the project page reads
 * nothing twice. Which issues are being built is which issues a session owns
 * (`IssueSessionService`), asked fresh each time because it is local.
 *
 * **What it reads itself.** The PRs merged in the last `SHIPPED_WINDOW_DAYS`
 * days (one GraphQL search, 1 point) and the repository's deployment
 * environments (REST), both kept for `SHIP_READS_MS` per repository. Answers
 * are built from the kept reads every time, against the clock.
 *
 * **The rungs after Merged.** One per deployment environment that
 * `orderEnvironments` shows; else, for a project whose releases are tagged
 * (its own say, else detected), one `release` rung against its newest tag;
 * else none, and Merged is the top.
 *
 * **Which merged PRs an environment holds.** A PR is on an environment when
 * the newest successful deployment's commit contains its merge commit; on
 * the release rung, when the newest tag does. One compare per environment
 * (and per tag) settles them all: the deployed commit against the newest
 * merge in the window (`commitsAhead`). A merge commit among the commits the
 * newest merge has and the deployment lacks is not deployed; any other is.
 * A PR merged after the deployment (or tag), or without a merge commit,
 * cannot be in it. When there are more commits ahead than one compare reads
 * (300), a PR not among those read is asked about alone (`refContains`).
 * A compare's answer is kept while its deployment and newest merge stay the
 * same; a PR found in an environment stays found there, and a PR not in a
 * deployment is not asked about that deployment again. A compare that could
 * not be made counts as not reached, and is asked again next time.
 *
 * **Stale over empty.** When a refresh fails after a good read, the last good
 * read is used and the answer is marked stale. With nothing kept, the answer
 * says why: no `gh`, signed out, or GitHub could not be reached. No GitHub
 * repository answers `no-repository`, and an ssh project without an agent
 * `remote`, as the project page decides.
 */
import {sameRepository} from '../../domain/project/repo-url';
import {issueMatchKey, type IssueKey} from '../../domain/plan/model';
import {
    SHIPPED_WINDOW_DAYS,
    type EnvironmentReach,
    type LadderSource,
    type MergedPullRequest,
    type ShipInput,
    type ShipStatus,
    type ShipStatusAnswer,
} from '../../domain/ship/model';
import {shipStatusOf as defaultShipStatusOf} from '../../domain/ship/features';
import {orderEnvironments as defaultOrderEnvironments} from '../../domain/ship/environments';
import type {Clock} from '../ports/clock';
import type {DeploymentEnvironment, GitHubCli, ShipReads} from '../ports/github-cli';
import type {IssueSessionService} from './issue-session-service';
import type {ProjectOverviewService, RepositoryReads} from './project-overview-service';

/** How long the merged PRs, the deployments and the newest tag are kept per repository. */
export const SHIP_READS_MS = 5 * 60_000;
/** How many `commitsAhead` answers are kept: a few per environment, across repositories. */
const AHEAD_KEPT = 100;
/** How many compares are out at once. */
const COMPARES_AT_ONCE = 4;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ShipStatusServiceDeps {
    /** The project page's reads, shared with it. */
    reads: Pick<ProjectOverviewService, 'repositoryReads'>;
    /** Which session owns which issue: those issues are being built. */
    owners: Pick<IssueSessionService, 'issueSessions'>;
    github: Pick<GitHubCli, 'available' | ShipReads>;
    /** Whether the project's releases are tagged: its own say, else detected. */
    releasesTagged(projectPath: string): Promise<boolean>;
    clock: Clock;
    /** The rules; the domain's own unless given. */
    shipStatusOf?: (input: ShipInput) => ShipStatus;
    /** Which environments are shown, in ladder order, with their labels; the domain's own unless given. */
    orderEnvironments?: (names: readonly string[]) => {name: string; label: string}[];
}

/** A read kept with when it was made. */
interface Read<T> {
    fetchedAt: number;
    value: T;
}

/** A read as answered: fresh, or the last good one when the refresh failed. */
interface KeptRead<T> extends Read<T> {
    stale: boolean;
}

/** Reads under one name: in flight or fresh, and the last good one. */
class KeptReads<T> {
    private readonly fresh = new Map<string, {at: number; read: Promise<Read<T> | null>}>();
    private readonly last = new Map<string, Read<T>>();

    constructor(
        private readonly clock: Clock,
        private readonly ttl: number,
    ) {}

    /** The read under `key` while it is fresh, else a new one; the last good one when that fails; null with none. */
    public async get(key: string, read: () => Promise<T | null>): Promise<KeptRead<T> | null> {
        const now = this.clock.now();
        let entry = this.fresh.get(key);
        if (!entry || now - entry.at >= this.ttl) {
            const made = {
                at: now,
                read: read()
                    .then((value) => (value === null ? null : {fetchedAt: now, value}))
                    .catch(() => null),
            };
            this.fresh.set(key, made);
            void made.read.then((answer) => {
                if (answer === null && this.fresh.get(key) === made) this.fresh.delete(key);
            });
            entry = made;
        }
        const answer = await entry.read;
        if (answer) {
            this.last.set(key, answer);
            return {...answer, stale: false};
        }
        const last = this.last.get(key);
        return last ? {...last, stale: true} : null;
    }
}

interface ShippedReads {
    merged: MergedPullRequest[];
    environments: DeploymentEnvironment[];
}

export class ShipStatusService {
    private readonly shipped: KeptReads<ShippedReads>;
    /** The newest tags, newest first: empty when the repository has none. */
    private readonly tags: KeptReads<{name: string; at: string}[]>;
    /** `repo|environment|commit`: found in that environment, for good. */
    private readonly reachedFor = new Set<string>();
    /** `repo|ref|commit`: not in that deployment's commit (or tag). */
    private readonly notIn = new Set<string>();
    /** `commitsAhead` answers by `repo|base|head`, the newest `AHEAD_KEPT`. */
    private readonly aheadOf = new Map<string, {shas: Set<string>; complete: boolean}>();
    /** `commitsAhead` reads out now, by `repo|base|head`. */
    private readonly reading = new Map<string, Promise<{shas: Set<string>; complete: boolean} | null>>();
    /** Compares out now, by `repo|ref|commit`. */
    private readonly comparing = new Map<string, Promise<boolean | null>>();
    private readonly shipStatusOf: (input: ShipInput) => ShipStatus;
    private readonly orderEnvironments: (names: readonly string[]) => {name: string; label: string}[];

    constructor(private readonly deps: ShipStatusServiceDeps) {
        this.shipped = new KeptReads(deps.clock, SHIP_READS_MS);
        this.tags = new KeptReads(deps.clock, SHIP_READS_MS);
        this.shipStatusOf = deps.shipStatusOf ?? defaultShipStatusOf;
        this.orderEnvironments = deps.orderEnvironments ?? defaultOrderEnvironments;
    }

    /** The project's ship status, or why there is none. */
    public async status(projectPath: string): Promise<ShipStatusAnswer> {
        const {clock, github} = this.deps;
        const reads = await this.deps.reads.repositoryReads(projectPath);
        if (!reads.ok) return {ok: false, reason: reads.reason};
        const {repository} = reads;

        const shipped = await this.shipped.get(repository, () => this.readShipped(repository));
        if (!shipped) return {ok: false, reason: await this.unavailable()};

        const shown = this.orderEnvironments(shipped.value.environments.map((environment) => environment.name));
        let source: LadderSource = 'none';
        let environments: EnvironmentReach[] = [];
        let fetchedAt = Math.min(reads.fetchedAt, shipped.fetchedAt);
        let stale = reads.stale || shipped.stale;
        const merged = shipped.value.merged;

        if (shown.length > 0) {
            source = 'deployments';
            environments = await this.deploymentReach(repository, shown, shipped.value.environments, merged);
        } else if (await this.deps.releasesTagged(projectPath).catch(() => false)) {
            const tags = await this.tags.get(repository, () => github.recentTags(repository));
            if (!tags) return {ok: false, reason: await this.unavailable()};
            source = 'tags';
            fetchedAt = Math.min(fetchedAt, tags.fetchedAt);
            stale = stale || tags.stale;
            environments = [await this.tagReach(repository, tags.value, merged)];
        }

        const owners = await this.deps.owners.issueSessions(repository).catch(() => ({}));
        const input: ShipInput = {
            repository,
            now: clock.now(),
            source,
            plans: reads.plans.filter((source) => source.state === 'open').map((source) => source.plan),
            looseIssues: looseIssues(reads, repository),
            openPullRequests: reads.pullRequests.filter((pr) => pr.state === 'open'),
            mergedPullRequests: merged,
            building: Object.keys(owners)
                .map(issueKeyOf)
                .filter((key): key is IssueKey => key !== null),
            environments,
        };
        return {ok: true, status: this.shipStatusOf(input), fetchedAt, stale};
    }

    /** The merged PRs and the deployments; null when either could not be read. */
    private async readShipped(repository: string): Promise<ShippedReads | null> {
        const {github, clock} = this.deps;
        const since = new Date(clock.now() - SHIPPED_WINDOW_DAYS * DAY_MS).toISOString();
        const [merged, environments] = await Promise.all([
            github.mergedPullRequests(repository, since),
            github.deploymentEnvironments(repository),
        ]);
        return merged && environments ? {merged, environments} : null;
    }

    /** One reach per shown environment, in ladder order. */
    private async deploymentReach(
        repository: string,
        shown: readonly {name: string; label: string}[],
        environments: readonly DeploymentEnvironment[],
        merged: readonly MergedPullRequest[],
    ): Promise<EnvironmentReach[]> {
        return Promise.all(
            shown.map(async ({name, label}): Promise<EnvironmentReach> => {
                const environment = environments.find((candidate) => candidate.name === name);
                const success = environment?.latestSuccess ?? null;
                const failed =
                    environment && (environment.latest.state === 'failure' || environment.latest.state === 'error');
                return {
                    name,
                    label,
                    latestSuccessAt: success?.at ?? null,
                    failedAt: failed ? environment.latest.at : null,
                    reached: success ? await this.reached(repository, name, success.sha, success.at, merged) : [],
                };
            }),
        );
    }

    /**
     * The release rung, against the newest tag. Each reached PR is dated by the
     * first of the recent tags made after it merged, which is the release it
     * went out in when releases are tagged from the default branch.
     */
    private async tagReach(
        repository: string,
        tags: readonly {name: string; at: string}[],
        merged: readonly MergedPullRequest[],
    ): Promise<EnvironmentReach> {
        const tag = tags[0] ?? null;
        const reached = tag ? await this.reached(repository, 'release', tag.name, tag.at, merged) : [];
        return {
            name: 'release',
            label: 'Released',
            latestSuccessAt: tag?.at ?? null,
            failedAt: null,
            reached,
            reachedAt: releaseDates(tags, merged, reached),
        };
    }

    /** The numbers of the merged PRs that `ref` (made at `refAt`) contains, in `merged`'s order. */
    private async reached(
        repository: string,
        environment: string,
        ref: string,
        refAt: string,
        merged: readonly MergedPullRequest[],
    ): Promise<number[]> {
        const madeAt = Date.parse(refAt);
        const repo = repository.toLowerCase();
        // Merged after the deployment or tag was made, or without a merge commit: it cannot be in it.
        const candidates = merged.filter(
            (pr) => pr.mergeCommit && !(Number.isFinite(madeAt) && Date.parse(pr.mergedAt) > madeAt),
        );
        const known = (commit: string): boolean | null =>
            this.reachedFor.has(`${repo}|${environment}|${commit}`)
                ? true
                : this.notIn.has(`${repo}|${ref}|${commit}`)
                  ? false
                  : null;

        // One compare for all of them: the commits the newest merge has that the deployment lacks.
        const head = merged.find((pr) => pr.mergeCommit)?.mergeCommit ?? null;
        const unknown = candidates.some((pr) => known(pr.mergeCommit as string) === null);
        const ahead = unknown && head ? await this.ahead(repository, ref, head) : null;

        const asks = candidates.map((pr) => async () => {
            const commit = pr.mergeCommit as string;
            const settled = known(commit);
            if (settled !== null) return settled;
            if (!ahead) return false;
            if (ahead.shas.has(commit.toLowerCase())) {
                this.notIn.add(`${repo}|${ref}|${commit}`);
                return false;
            }
            if (ahead.complete) {
                this.reachedFor.add(`${repo}|${environment}|${commit}`);
                return true;
            }
            // More commits ahead than were read: this one may be among the rest.
            return this.contains(repository, environment, ref, pr);
        });
        const answers = await inTurns(asks, COMPARES_AT_ONCE);
        const reached = new Set(candidates.filter((_, at) => answers[at]).map((pr) => pr.number));
        return merged.filter((pr) => reached.has(pr.number)).map((pr) => pr.number);
    }

    /** `commitsAhead` of `base` and `head`, kept while both stay the same; a failed read is not kept. */
    private async ahead(
        repository: string,
        base: string,
        head: string,
    ): Promise<{shas: Set<string>; complete: boolean} | null> {
        const key = `${repository.toLowerCase()}|${base}|${head}`;
        const kept = this.aheadOf.get(key);
        if (kept) return kept;
        let read = this.reading.get(key);
        if (!read) {
            read = this.deps.github
                .commitsAhead(repository, base, head)
                .then((answer) =>
                    answer
                        ? {shas: new Set(answer.shas.map((sha) => sha.toLowerCase())), complete: answer.complete}
                        : null,
                )
                .catch(() => null)
                .finally(() => this.reading.delete(key));
            this.reading.set(key, read);
        }
        const answer = await read;
        if (answer) {
            this.aheadOf.set(key, answer);
            // Oldest out first: a deployment or merge that moved on is not asked about again.
            for (const old of this.aheadOf.keys()) {
                if (this.aheadOf.size <= AHEAD_KEPT) break;
                this.aheadOf.delete(old);
            }
        }
        return answer;
    }

    /** Whether `ref` contains `pr`'s merge commit, from what is known when that settles it. */
    private async contains(
        repository: string,
        environment: string,
        ref: string,
        pr: MergedPullRequest,
    ): Promise<boolean> {
        const commit = pr.mergeCommit;
        if (!commit) return false;
        const repo = repository.toLowerCase();
        const found = `${repo}|${environment}|${commit}`;
        if (this.reachedFor.has(found)) return true;
        const absent = `${repo}|${ref}|${commit}`;
        if (this.notIn.has(absent)) return false;

        let compare = this.comparing.get(absent);
        if (!compare) {
            compare = this.deps.github
                .refContains(repository, ref, commit)
                .catch(() => null)
                .finally(() => this.comparing.delete(absent));
            this.comparing.set(absent, compare);
        }
        const contained = await compare;
        if (contained === true) this.reachedFor.add(found);
        else if (contained === false) this.notIn.add(absent);
        return contained === true;
    }

    /** Why `gh` could not answer: it is missing, signed out, or GitHub was not reached. */
    private async unavailable(): Promise<'no-gh' | 'signed-out' | 'unreachable'> {
        const availability = await this.deps.github.available().catch(() => 'ok' as const);
        return availability === 'missing' ? 'no-gh' : availability === 'unauthenticated' ? 'signed-out' : 'unreachable';
    }
}

/**
 * The open issues in no plan: not a plan read, not in one, without sub-issues
 * (a plan of its own) and without a parent in this repository (in a plan,
 * read or not), as the project page groups them.
 */
function looseIssues(reads: Extract<RepositoryReads, {ok: true}>, repository: string): ShipInput['looseIssues'] {
    const inPlans = new Set<string>();
    for (const {plan} of reads.plans) {
        inPlans.add(issueMatchKey(plan));
        for (const issue of plan.issues) inPlans.add(issueMatchKey(issue));
    }
    return reads.issues.filter(
        (issue) =>
            issue.state === 'open' &&
            !inPlans.has(issueMatchKey(issue)) &&
            issue.subIssues === 0 &&
            !(issue.parent && sameRepository(issue.parent.repository, repository)),
    );
}

/** For each reached PR, when the first of `tags` made at or after its merge was made. */
export function releaseDates(
    tags: readonly {name: string; at: string}[],
    merged: readonly MergedPullRequest[],
    reached: readonly number[],
): Record<number, string> {
    const oldestFirst = tags
        .map((tag) => ({at: tag.at, time: Date.parse(tag.at)}))
        .filter((tag) => Number.isFinite(tag.time))
        .sort((a, b) => a.time - b.time);
    const dates: Record<number, string> = {};
    for (const pr of merged) {
        if (!reached.includes(pr.number)) continue;
        const mergedTime = Date.parse(pr.mergedAt);
        const release = oldestFirst.find((tag) => tag.time >= mergedTime);
        if (release) dates[pr.number] = release.at;
    }
    return dates;
}

/** `owner/repo#n` as an issue key; null when it is not one. */
function issueKeyOf(key: string): IssueKey | null {
    const hash = key.lastIndexOf('#');
    const number = Number(key.slice(hash + 1));
    if (hash <= 0 || !Number.isSafeInteger(number) || number < 1) return null;
    return {repository: key.slice(0, hash), number};
}

/** Run `asks` with at most `width` out at once; their answers in order. */
async function inTurns<T>(asks: readonly (() => Promise<T>)[], width: number): Promise<T[]> {
    const answers: T[] = new Array(asks.length);
    let next = 0;
    const worker = async () => {
        while (next < asks.length) {
            const at = next++;
            answers[at] = await asks[at]();
        }
    };
    await Promise.all(Array.from({length: Math.min(width, asks.length)}, worker));
    return answers;
}
