/**
 * Landed PRs merged (`pullRequestsMerged`): main has already dropped what it
 * kept of their repositories' PRs, issues and plans, so each open view that
 * shows them asks again now and gets GitHub's answer, instead of showing the
 * PR open until its own poll comes round (a minute, five for pinned plans).
 *
 * The Merge manager, the sidebar's PR dots and the managers' pages are
 * pushed by main; the session tray asks on each open and main marked its
 * links stale. What is left are the views that only poll.
 */
import {overviewRequest} from '../../state/project-page-slice';
import type {RendererState} from '../../state/root';
import {loadProjectOverview} from '../../ui/project-page/actions';
import {loadPlanView} from '../../ui/session-work/plan/load';
import {reloadPinnedPlans} from '../../ui/session-list/pinned-plan-progress';

export function refreshAfterMerge(repositories: readonly string[], state: RendererState): void {
    const merged = new Set(repositories.map((repository) => repository.toLowerCase()));

    // The project page, when it shows one of those repositories (or does not know its own yet).
    const page = overviewRequest(state);
    const pageRepository = state.projectPage.overview?.repository ?? null;
    if (page && (pageRepository === null || merged.has(pageRepository.toLowerCase())))
        void loadProjectOverview(page.projectPath, page.closed, page.merged);

    // The open plan view, the Session work page's Plan tab or a plan on its own: its issues may have closed.
    const plan = state.plan.view;
    if (plan) void loadPlanView(plan);

    reloadPinnedPlans(repositories);
}
