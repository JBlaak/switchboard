/**
 * The workforce's launch-time work (#568): read its view, which main has had
 * since before the window opened; every change after is pushed
 * (`workforceChanged`). Nothing shows it yet: the office, the board and the
 * sidebar line come later, and only once a new job is hired.
 */
import {dispatch} from '../../state/app-store';

export function installWorkforce(): void {
    void window.api
        .workforceView()
        .then((view) => dispatch({type: 'workforceChanged', view}))
        .catch(() => {
            // Main answers on its next change.
        });
}
