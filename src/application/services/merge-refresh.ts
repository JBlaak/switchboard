/**
 * What a merge means for everything else that shows PRs and issues.
 *
 * Main keeps GitHub's answers in several places, each for its own view and
 * on its own clock: the project page's PRs and issues (30 s) and plans
 * (5 min), the plans (30 s), the tray's links (60 s), the CI watch's
 * sidebar dots (polled every minute) and the managers' follows (every two
 * minutes). None of them hears the Merge manager, so after a merge each view
 * went on showing the PR open until its own cache ran out and its next poll
 * came round.
 *
 * When landed PRs merge, this drops what is kept for their repositories,
 * has the CI watch and the managers read again now, and tells the renderer,
 * whose open views then ask again: they find the caches empty and read
 * GitHub afresh.
 */
import type {LandedTransitions} from '../../domain/merge-manager/transitions';
import type {RendererGateway} from '../ports/renderer-gateway';

export interface MergeRefreshDeps {
    overview: {forgetRepository(repository: string): void};
    plans: {forgetRepository(repository: string): void};
    links: {pullRequestsMerged(urls: readonly string[]): void};
    /** Re-reads that run now rather than on their own clock: the CI watch, the Issue and Bug managers. */
    pollNow: ReadonlyArray<() => Promise<void> | void>;
    renderer: Pick<RendererGateway, 'pullRequestsMerged'>;
}

/** The follower for `onTransitions`: does nothing unless something merged. */
export function refreshAfterMerge(deps: MergeRefreshDeps): (transitions: LandedTransitions) => void {
    return (transitions) => {
        if (transitions.merged.length === 0) return;
        const repositories = [
            ...new Map(transitions.merged.map((pr) => [pr.repository.toLowerCase(), pr.repository])).values(),
        ];
        for (const repository of repositories) {
            deps.overview.forgetRepository(repository);
            deps.plans.forgetRepository(repository);
        }
        deps.links.pullRequestsMerged(transitions.merged.map((pr) => pr.url));
        for (const poll of deps.pollNow) void Promise.resolve(poll()).catch(() => undefined);
        deps.renderer.pullRequestsMerged(repositories);
    };
}
