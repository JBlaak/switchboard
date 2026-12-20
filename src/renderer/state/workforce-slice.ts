/**
 * The workforce in the renderer (#568): the view main last pushed. Nothing
 * shows any of it before `officeShown`, except that the workers' sessions
 * are kept out of the session list (`isWorkerSession`), which with nobody
 * hired holds none.
 */
import {EMPTY_WORKFORCE_VIEW} from '../../domain/workforce/view';
import type {BreakState} from '../../domain/workforce/break';
import type {WorkforceView} from '../../domain/workforce/view';
import type {RendererEvent} from './events';

/** `workforceChanged`, what main pushes, is a push event in `events.ts`. */
export interface WorkforceState {
    readonly view: WorkforceView;
    /** The workers' sessions, as a set for the session list. */
    readonly workerSessions: ReadonlySet<string>;
}

export const initialWorkforceState: WorkforceState = {
    view: EMPTY_WORKFORCE_VIEW,
    workerSessions: new Set(),
};

export function workforceReducer(state: WorkforceState, event: RendererEvent): WorkforceState {
    if (event.type !== 'workforceChanged') return state;
    const same =
        event.view.workerSessions.length === state.workerSessions.size &&
        event.view.workerSessions.every((id) => state.workerSessions.has(id));
    return {view: event.view, workerSessions: same ? state.workerSessions : new Set(event.view.workerSessions)};
}

/** A fork re-keyed a session: a worker's stays the worker's under its new id until main pushes again. */
export function rekeyWorkforce(state: WorkforceState, oldId: string, newId: string): WorkforceState {
    if (!state.workerSessions.has(oldId)) return state;
    const workerSessions = new Set(state.workerSessions);
    workerSessions.delete(oldId);
    workerSessions.add(newId);
    return {...state, workerSessions};
}

/** Whether a worker runs this session, so the session list leaves it out. */
export function isWorkerSession(state: WorkforceState, sessionId: string): boolean {
    return state.workerSessions.has(sessionId);
}

/** Whether a push changed which sessions are workers', so the list has to be laid out again. */
export function workerSessionsChanged(previous: WorkforceState, state: WorkforceState): boolean {
    return previous.workerSessions !== state.workerSessions;
}

/** The workers' break (#570): on, why and until when; never on before the office shows. */
export function workforceBreak(state: WorkforceState): BreakState {
    return state.view.break;
}
