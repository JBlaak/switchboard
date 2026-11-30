/**
 * Land it and Unland (#436): what the four places that offer them do.
 *
 * Landing asks main (`mergeManagerLand`), which refuses a PR that is not the
 * user's own, open and ready; its answer brings the toast ("Landed #432 · 2nd
 * in switchboard's lane", with Undo) or says why not. Main pushes the lanes
 * after either (`mergeManagerChanged`), which turns every place's button into
 * the PR's stage.
 *
 * A land from a Land it button launches the rocket once main took it: from the
 * button, or, for a session's PR, only from the session's row in the sidebar.
 * A session landing its own PR through the `land` tool launches it from its row
 * too.
 */
import {dispatch, getState} from '../../state/app-store';
import {sessionMap} from '../../state/session-store';
import {landOffer, sessionLandCandidate} from '../../../domain/merge-manager/land-it';
import type {LinkedPr} from '../../../domain/session/links';
import {failureReason} from './failure-reason';
import {launchRocket} from '../../lib/motion/rocket';
import {sidebarContent} from '../../lib/dom';

/** Hand a PR to the Merge manager; a land from a button (`from`) launches the rocket from it once it is landed. */
export async function landPullRequest(repository: string, number: number, from?: Element): Promise<void> {
    // Where the button is now: once landed it turns into the PR's stage.
    const r = from?.getBoundingClientRect();
    dispatch({type: 'landStarted', repository, number, action: 'land'});
    try {
        const result = await window.api.mergeManagerLand(repository, number);
        if (result.ok && r) launchRocket(r.left + r.width / 2, r.top + r.height / 2);
        dispatch({
            type: 'landFinished',
            repository,
            number,
            action: 'land',
            result: result.ok
                ? {ok: true, landed: result.landed}
                : {ok: false, reason: failureReason(result, 'GitHub did not say why')},
        });
    } catch (err) {
        dispatch({type: 'landFinished', repository, number, action: 'land', result: failed(err)});
    }
}

/**
 * The session's sidebar row, when it is in sight (not in a collapsed group, a
 * hidden sidebar, or scrolled away): where a session's rocket takes off.
 */
export function sessionRowInSight(sessionId: string): Element | null {
    const row = sidebarContent.querySelector(`.session-item[data-session-id="${CSS.escape(sessionId)}"]`);
    if (!row) return null;
    const r = row.getBoundingClientRect();
    const list = sidebarContent.getBoundingClientRect();
    const middle = r.top + r.height / 2;
    return r.width > 0 && r.height > 0 && middle > list.top && middle < list.bottom ? row : null;
}

/** Launch the rocket from the session's row, when the row is in sight; otherwise none. */
export function launchRocketFromRow(sessionId: string): void {
    const r = sessionRowInSight(sessionId)?.getBoundingClientRect();
    if (r) launchRocket(r.left + r.width / 2, r.top + r.height / 2);
}

/** Take a landed PR back out of its lane. Running CI and errands are left alone. */
export async function unlandPullRequest(repository: string, number: number): Promise<void> {
    dispatch({type: 'landStarted', repository, number, action: 'unland'});
    try {
        const result = await window.api.mergeManagerUnland(repository, number);
        dispatch({
            type: 'landFinished',
            repository,
            number,
            action: 'unland',
            result: result.ok
                ? {ok: true, landed: null}
                : {ok: false, reason: failureReason(result, 'GitHub did not say why')},
        });
    } catch (err) {
        dispatch({type: 'landFinished', repository, number, action: 'unland', result: failed(err)});
    }
}

/** The toast's Undo: unland the PR it landed, and put the toast away. */
export function undoLand(): void {
    const toast = getState().mergeManager.toast;
    if (toast?.kind !== 'landed') return;
    dispatch({type: 'landToastClosed', id: toast.id});
    void unlandPullRequest(toast.repository, toast.number);
}

export function closeLandToast(id: number): void {
    dispatch({type: 'landToastClosed', id});
}

/** Ask main for a session's PRs as `gh` reads them, for its Land it; none when main could not say. */
export async function loadSessionPullRequests(sessionId: string): Promise<readonly LinkedPr[]> {
    let pullRequests: LinkedPr[];
    try {
        const links = await window.api.getSessionLinks(sessionId);
        pullRequests = links.filter((link): link is LinkedPr => link.kind === 'pr');
    } catch {
        return getState().mergeManager.sessionPullRequests[sessionId] ?? [];
    }
    dispatch({type: 'sessionPullRequestsLoaded', sessionId, pullRequests});
    return pullRequests;
}

/**
 * L on a sidebar row: land the session's newest open PR. Its PRs are read
 * first when they have not been, so a draft or a teammate's PR says why it
 * does not land rather than asking main.
 */
export async function landSessionPullRequest(sessionId: string): Promise<void> {
    const known = getState().mergeManager.sessionPullRequests[sessionId];
    const prs = known ?? (await loadSessionPullRequests(sessionId));
    const candidate = sessionLandCandidate(prs);
    if (!candidate) {
        // `gh` could not say: the transcript's newest PR, which main judges.
        const newest = sessionMap.get(sessionId)?.pullRequests?.at(-1);
        if (newest?.repository) return landPullRequest(newest.repository, newest.number);
        return refuse(0, 'this session has no pull request to land');
    }
    const offer = landOffer(candidate, getState().mergeManager.state);
    switch (offer?.kind) {
        case 'land':
            return landPullRequest(candidate.repository, candidate.number);
        case 'draft':
            return refuse(candidate.number, offer.hint);
        case 'landed':
            // Already landed: the toast says where it stands.
            dispatch({
                type: 'landFinished',
                repository: candidate.repository,
                number: candidate.number,
                action: 'land',
                result: {ok: true, landed: offer.landed},
            });
            return;
        default:
            return refuse(
                candidate.number,
                candidate.mine ? `#${candidate.number} is ${candidate.state}` : 'only your own pull requests land',
            );
    }
}

function refuse(number: number, reason: string): void {
    dispatch({type: 'landFinished', repository: '', number, action: 'land', result: {ok: false, reason}});
}

function failed(err: unknown): {ok: false; reason: string} {
    return {ok: false, reason: err instanceof Error ? err.message : String(err)};
}
