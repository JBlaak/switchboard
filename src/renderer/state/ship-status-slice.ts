/**
 * The Ship status page's own state: main's last answer for the project on
 * screen, whether a read is in flight or the last one failed, and the page's
 * switch (Features, Issues, Pull requests), Hide shipped, the unfolded
 * features and the keyboard cursor.
 *
 * It belongs to one project at a time: opening the page on another project
 * starts over (Hide shipped on, Features, nothing unfolded); opening it again
 * on the same one keeps where it was. The answer is asked as the page opens
 * and every minute while it shows (`ui/ship-status/install-ship-status`).
 * Which rows show is `ui/ship-status/ship-rows`.
 *
 * The events are declared here rather than in `events.ts`, like the project
 * page's, so the page's vocabulary stays in one file.
 */
import type {RendererEvent} from './events';
import type {ShipMode, ShipStatusAnswer} from '../../domain/ship/model';

export type ShipStatusEvent =
    /** A read of `projectPath`'s ship status went out. */
    | {type: 'shipStatusAsked'; projectPath: string}
    /** Main answered it. */
    | {type: 'shipStatusAnswered'; projectPath: string; answer: ShipStatusAnswer}
    /** Main could not be asked at all; what shows stays. */
    | {type: 'shipStatusFailed'; projectPath: string}
    /** The switch, or 1/2/3. */
    | {type: 'shipModeChosen'; mode: ShipMode}
    | {type: 'shipHideShippedToggled'}
    /** A feature (by key) unfolded into its pieces, or folded back. */
    | {type: 'shipFeatureFolded'; feature: string; unfolded: boolean}
    /** The keyboard cursor on a row (by row id), or on none. */
    | {type: 'shipCursorMoved'; row: string | null};

export interface ShipStatusState {
    /** The project the rest is about; null before the page first opened. */
    readonly projectPath: string | null;
    readonly answer: ShipStatusAnswer | null;
    readonly loading: boolean;
    /** The last call to main threw. */
    readonly failed: boolean;
    readonly mode: ShipMode;
    readonly hideShipped: boolean;
    readonly unfolded: readonly string[];
    readonly cursor: string | null;
}

export const initialShipStatusState: ShipStatusState = {
    projectPath: null,
    answer: null,
    loading: false,
    failed: false,
    mode: 'features',
    hideShipped: true,
    unfolded: [],
    cursor: null,
};

export function shipStatusReducer(state: ShipStatusState, event: RendererEvent): ShipStatusState {
    switch (event.type) {
        case 'projectOpened':
            if (event.view.kind !== 'ship' || event.projectPath === state.projectPath) return state;
            return {...initialShipStatusState, projectPath: event.projectPath};

        case 'shipStatusAsked':
            return event.projectPath === state.projectPath && !state.loading ? {...state, loading: true} : state;

        case 'shipStatusAnswered':
            if (event.projectPath !== state.projectPath) return state;
            return {...state, answer: event.answer, loading: false, failed: false};

        case 'shipStatusFailed':
            if (event.projectPath !== state.projectPath) return state;
            return {...state, loading: false, failed: true};

        case 'shipModeChosen':
            return state.mode === event.mode ? state : {...state, mode: event.mode, cursor: null};

        case 'shipHideShippedToggled':
            return {...state, hideShipped: !state.hideShipped};

        case 'shipFeatureFolded': {
            const has = state.unfolded.includes(event.feature);
            if (has === event.unfolded) return state;
            const unfolded = event.unfolded
                ? [...state.unfolded, event.feature]
                : state.unfolded.filter((key) => key !== event.feature);
            // Folding a feature with the cursor on one of its pieces puts the cursor on the feature.
            const cursor =
                !event.unfolded && state.cursor?.startsWith(event.feature + '>') ? event.feature : state.cursor;
            return {...state, unfolded, cursor};
        }

        case 'shipCursorMoved':
            return state.cursor === event.row ? state : {...state, cursor: event.row};

        default:
            return state;
    }
}
