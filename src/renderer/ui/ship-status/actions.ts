/**
 * What the Ship status page does: asking main for the project's ship status,
 * the switch, Hide shipped, folding a feature, the cursor, and opening a
 * row's issue or pull request on GitHub. The components call these, never
 * `window.api` or the store.
 */
import {dispatch, getState} from '../../state/app-store';
import type {ShipMode} from '../../../domain/ship/model';
import {openIssueOnGitHub, openPullRequest} from '../project-page/actions';
import type {ShipLink} from './ship-rows';

/** Ask main for `projectPath`'s ship status and keep the answer. A failed call keeps what the page had. */
export async function loadShipStatus(projectPath: string): Promise<void> {
    dispatch({type: 'shipStatusAsked', projectPath});
    try {
        const answer = await window.api.projectShipStatus(projectPath);
        dispatch({type: 'shipStatusAnswered', projectPath, answer});
    } catch {
        dispatch({type: 'shipStatusFailed', projectPath});
    }
}

export function chooseShipMode(mode: ShipMode): void {
    dispatch({type: 'shipModeChosen', mode});
}

export function toggleHideShipped(): void {
    dispatch({type: 'shipHideShippedToggled'});
}

/** The caret, → or ←: a feature unfolded into its pieces, or folded back. */
export function foldShipFeature(feature: string, unfolded: boolean): void {
    dispatch({type: 'shipFeatureFolded', feature, unfolded});
}

export function moveShipCursor(row: string | null): void {
    if (getState().shipStatus.cursor !== row) dispatch({type: 'shipCursorMoved', row});
}

/** A row's title or ↵: its issue or pull request on GitHub. */
export function openShipLink(link: ShipLink): void {
    const key = {repository: link.repository, number: link.number};
    if (link.kind === 'pull-request') openPullRequest(key);
    else openIssueOnGitHub(key);
}
