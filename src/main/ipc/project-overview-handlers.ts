/**
 * The project page (#172): everything it shows that main knows, in one answer.
 * Reads, but for Clean, which removes the superfluous worktrees; the GitHub
 * part is kept for 30 s in main (its plans for 5 minutes, unless an explicit
 * reload forgets them first). Asked with `plans: false`, the answer comes
 * without the plans, which take longest.
 *
 * Ship status answers from the same reads, plus the merged PRs and the
 * deployments, kept for 5 minutes.
 */
import {INVOKE} from '../../ipc/channels';
import type {Container} from '../composition-root';
import type {IpcRegistrar} from './support/registrar';

export function registerProjectOverviewHandlers(ipc: IpcRegistrar, app: Container): void {
    ipc.handle(
        INVOKE.projectOverview,
        (projectPath: string, options?: {closed?: unknown; merged?: unknown; plans?: unknown}) =>
            app.projectOverview.overview(String(projectPath), {
                closed: options?.closed === true,
                merged: options?.merged === true,
                plans: options?.plans !== false,
            }),
    );
    ipc.handle(INVOKE.projectForgetPlans, (projectPath: string) =>
        app.projectOverview.forgetPlans(String(projectPath)),
    );
    ipc.handle(INVOKE.projectShipStatus, (projectPath: string) => app.shipStatus.status(String(projectPath)));
    ipc.handle(INVOKE.projectCleanWorktrees, (projectPath: string) =>
        app.projectOverview.cleanWorktrees(String(projectPath)),
    );
}
