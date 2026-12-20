/**
 * What Settings › Workforce (#579) does outside its page: hire a new job
 * with its hiring answers, read and set the workforce cap, and leave the
 * panel for a desk or for where a manager's switch is.
 *
 * Main pushes the new view after a hire (`workforceChanged`); a call here
 * resolves to main's refusal in words, or null when it went through.
 */
import {chooseSettingsCategory, closeSettings} from './actions';
import {openDesk, openManagerOwnPage} from '../workforce/desk-actions';
import type {JobId} from '../../../domain/workforce/catalogue';
import type {SwitchPlace} from '../../../domain/workforce/hiring';

function refused(err: unknown): string {
    return (err as Error).message || 'That did not go through.';
}

/** Hire `worker` with what was typed for its three questions (blank: skipped). */
export async function hireWorker(worker: JobId, answers: readonly string[]): Promise<string | null> {
    try {
        const result = await window.api.workforceHire(
            worker,
            answers.map((answer) => (answer.trim() ? answer : null)),
        );
        return 'error' in result ? result.error : null;
    } catch (err) {
        return refused(err);
    }
}

/** The workforce cap in percent of the week, null for none; undefined when it could not be read. */
export async function workforceCap(): Promise<number | null | undefined> {
    try {
        return await window.api.workforceCap();
    } catch {
        return undefined;
    }
}

export async function setWorkforceCap(cap: number | null): Promise<string | null> {
    try {
        const result = await window.api.workforceSetCap(cap);
        return 'error' in result ? result.error : null;
    } catch (err) {
        return refused(err);
    }
}

/** Leave the panel for a hired worker's desk. */
export function openDeskFromSettings(worker: JobId): void {
    closeSettings();
    openDesk(worker, 'office');
}

/** Where a manager's switch is: another settings page, or the manager's own page. */
export function openSwitchPlace(place: SwitchPlace): void {
    if (place === 'bugsnag-settings') {
        chooseSettingsCategory('integrations');
        return;
    }
    closeSettings();
    openManagerOwnPage(place === 'issue-manager' ? 'issue' : place === 'merge-manager' ? 'merge' : 'schedule');
}
