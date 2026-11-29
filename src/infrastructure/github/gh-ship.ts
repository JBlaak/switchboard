/**
 * Ship status's GitHub reads: the pull requests merged lately, and the
 * repository's deployment environments.
 *
 * **Merged pull requests** are one GraphQL search, `is:merged merged:>=DATE`,
 * the 50 most recently updated, each with its merge commit and the first five
 * issues it closes. A search is exact about the window where `pullRequests(states:
 * MERGED)` would have to be read and cut by date; both cost 1 point (dry run,
 * 2026-11-29). The answer is sorted newest merge first here.
 *
 * **Deployments** are REST (`gh api`), which GraphQL has no cheaper form of:
 * the newest 100 deployments, grouped by environment. For each environment
 * its newest deployment's newest status is asked (`statuses?per_page=1`);
 * when that is not a success, older deployments of the environment are asked
 * in turn, newest first and at most `SUCCESS_LOOKBACK` more, for the newest
 * one that succeeded. An environment whose newest deployment is older than
 * `ENVIRONMENT_WINDOW_DAYS` is left out: it is no longer deployed to.
 *
 * **Commits ahead** are GitHub's compare of a deployed commit (or tag) with
 * the newest merge: the commits the merge has that the deployment lacks, so
 * one compare tells which merged PRs are deployed. `--jq` keeps only the
 * status, the total and the shas: a compare's answer carries every file's
 * patch, which across weeks of merges is large and slow to send. Up to
 * `COMPARE_PAGES` pages of 100 commits are read.
 *
 * Kept apart from `gh-cli.ts`, like `gh-tags.ts`, so the mapping and the walk
 * can be tested from recorded responses.
 */
import type {CommitsAhead, DeploymentEnvironment} from '../../application/ports/github-cli';
import type {IssueKey} from '../../domain/plan/model';
import type {MergedPullRequest} from '../../domain/ship/model';

/** How many merged pull requests one read answers. */
export const MERGED_PER_READ = 50;
/** How many older deployments are asked for their status, after the newest one, looking for a success. */
export const SUCCESS_LOOKBACK = 5;
/** An environment not deployed to for longer than this is left out. */
export const ENVIRONMENT_WINDOW_DAYS = 90;

export const MERGED_PULL_REQUESTS_QUERY = `query($search: String!) {
  search(query: $search, type: ISSUE, first: ${MERGED_PER_READ}) {
    nodes {
      ... on PullRequest {
        number
        title
        mergedAt
        mergeCommit { oid }
        closingIssuesReferences(first: 5) { nodes { number repository { nameWithOwner } } }
      }
    }
  }
}`;

/** The search for `repo`'s PRs merged on or after `sinceIso`'s day, most recently updated first. */
export function mergedSearch(repo: string, sinceIso: string): string {
    return `repo:${repo} is:pr is:merged merged:>=${sinceIso.slice(0, 10)} sort:updated-desc`;
}

/** The merged PRs in `MERGED_PULL_REQUESTS_QUERY`'s data, newest merge first; null without a search. */
export function toMergedPullRequests(data: any, repository: string): MergedPullRequest[] | null {
    const nodes = data?.search?.nodes;
    if (!Array.isArray(nodes)) return null;
    const merged: MergedPullRequest[] = [];
    for (const node of nodes) {
        if (typeof node?.number !== 'number' || typeof node.mergedAt !== 'string') continue;
        const oid = node.mergeCommit?.oid;
        merged.push({
            repository,
            number: node.number,
            title: typeof node.title === 'string' ? node.title : '',
            mergedAt: node.mergedAt,
            mergeCommit: typeof oid === 'string' && oid ? oid : null,
            closes: (node.closingIssuesReferences?.nodes ?? [])
                .filter((issue: any) => issue && typeof issue.number === 'number')
                .map((issue: any): IssueKey => ({
                    repository:
                        typeof issue.repository?.nameWithOwner === 'string'
                            ? issue.repository.nameWithOwner
                            : repository,
                    number: issue.number,
                })),
        });
    }
    return merged.sort((a, b) => b.mergedAt.localeCompare(a.mergedAt) || b.number - a.number);
}

/** The REST paths the deployments read asks. */
export const deploymentPaths = {
    deployments: (repo: string) => `repos/${repo}/deployments?per_page=100`,
    newestStatus: (repo: string, id: number) => `repos/${repo}/deployments/${id}/statuses?per_page=1`,
};

/** One deployment as the list answers it. */
export interface Deployment {
    id: number;
    sha: string;
    environment: string;
    createdAt: string;
}

/** The deployments in a `deployments` answer, as listed (newest first); null when it is not a list. */
export function toDeployments(body: any): Deployment[] | null {
    if (!Array.isArray(body)) return null;
    const deployments: Deployment[] = [];
    for (const item of body) {
        if (
            typeof item?.id === 'number' &&
            typeof item.sha === 'string' &&
            typeof item.environment === 'string' &&
            typeof item.created_at === 'string'
        )
            deployments.push({id: item.id, sha: item.sha, environment: item.environment, createdAt: item.created_at});
    }
    return deployments;
}

/** The newest status in a `statuses?per_page=1` answer: `{state: null}` without one, null when it is not a list. */
export function toNewestStatus(body: any): {state: string | null; at: string | null} | null {
    if (!Array.isArray(body)) return null;
    const status = body[0];
    if (!status || typeof status.state !== 'string') return {state: null, at: null};
    return {state: status.state, at: typeof status.created_at === 'string' ? status.created_at : null};
}

/**
 * The deployments by environment, newest first in each, environments in the
 * order of their newest deployment; an environment whose newest deployment
 * was made more than `ENVIRONMENT_WINDOW_DAYS` before `now` is left out.
 */
export function byEnvironment(deployments: readonly Deployment[], now: number): Map<string, Deployment[]> {
    const sorted = [...deployments].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
    const groups = new Map<string, Deployment[]>();
    for (const deployment of sorted) {
        const group = groups.get(deployment.environment) ?? [];
        group.push(deployment);
        groups.set(deployment.environment, group);
    }
    const window = ENVIRONMENT_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    for (const [name, group] of groups) {
        const newest = Date.parse(group[0].createdAt);
        if (!Number.isFinite(newest) || now - newest > window) groups.delete(name);
    }
    return groups;
}

/**
 * `repo`'s deployment environments, asked through `getJson` (a REST read
 * answering its JSON, or null when it failed). Null when the deployments or
 * any newest deployment's status could not be read; an older deployment's
 * status that could not be read only ends the walk back.
 */
export async function readDeploymentEnvironments(
    repo: string,
    getJson: (path: string) => Promise<any | null>,
    now: number,
): Promise<DeploymentEnvironment[] | null> {
    const deployments = toDeployments(await getJson(deploymentPaths.deployments(repo)));
    if (!deployments) return null;
    const groups = byEnvironment(deployments, now);
    const read = await Promise.all([...groups].map(([name, group]) => readEnvironment(repo, name, group, getJson)));
    return read.some((environment) => environment === null) ? null : (read as DeploymentEnvironment[]);
}

async function readEnvironment(
    repo: string,
    name: string,
    group: readonly Deployment[],
    getJson: (path: string) => Promise<any | null>,
): Promise<DeploymentEnvironment | null> {
    const newest = group[0];
    const status = toNewestStatus(await getJson(deploymentPaths.newestStatus(repo, newest.id)));
    if (!status) return null;
    const latest = {sha: newest.sha, state: status.state ?? 'pending', at: status.at ?? newest.createdAt};
    if (status.state === 'success') return {name, latest, latestSuccess: {sha: newest.sha, at: latest.at}};

    for (const older of group.slice(1, 1 + SUCCESS_LOOKBACK)) {
        const olderStatus = toNewestStatus(await getJson(deploymentPaths.newestStatus(repo, older.id)));
        if (!olderStatus) break;
        if (olderStatus.state === 'success')
            return {name, latest, latestSuccess: {sha: older.sha, at: olderStatus.at ?? older.createdAt}};
    }
    return {name, latest, latestSuccess: null};
}

/** How many pages of 100 commits a compare reads at most. */
export const COMPARE_PAGES = 3;
/** What `--jq` keeps of a compare page. */
export const COMPARE_JQ = '{status, total: .total_commits, shas: [.commits[].sha]}';

/** The REST path of one page of the compare of `base` with `head`. */
export function comparePath(repo: string, base: string, head: string, page: number): string {
    return `repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=100&page=${page}`;
}

/** One compare page as `COMPARE_JQ` shapes it; null when it is not one. */
export function toComparePage(body: any): {status: string; total: number; shas: string[]} | null {
    if (typeof body?.status !== 'string' || typeof body.total !== 'number' || !Array.isArray(body.shas)) return null;
    return {status: body.status, total: body.total, shas: body.shas.filter((sha: unknown) => typeof sha === 'string')};
}

/**
 * The commits `head` has that `base` lacks, asked through `getJq` (a REST
 * read with `COMPARE_JQ` applied, answering its JSON or null). `identical`
 * and `behind` have none; `ahead` and `diverged` list them, page by page,
 * until the total is read or `COMPARE_PAGES` pages were. Null when a page
 * could not be read.
 */
export async function readCommitsAhead(
    repo: string,
    base: string,
    head: string,
    getJq: (path: string) => Promise<any | null>,
): Promise<CommitsAhead | null> {
    const shas: string[] = [];
    for (let page = 1; page <= COMPARE_PAGES; page++) {
        const read = toComparePage(await getJq(comparePath(repo, base, head, page)));
        if (!read) return null;
        if (read.status === 'identical' || read.status === 'behind') return {shas: [], complete: true};
        shas.push(...read.shas);
        if (shas.length >= read.total || read.shas.length === 0) return {shas, complete: shas.length >= read.total};
    }
    return {shas, complete: false};
}
