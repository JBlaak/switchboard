/**
 * How fast the background polls run, by power source and attention.
 *
 * On mains power every poll runs at its own pace all the time, the window
 * hidden, minimised or in the background included: the user answers mail
 * while Switchboard keeps the PRs and lanes fresh behind it, and GitHub's
 * GraphQL budget is kept by its own hold, not by slowing down here.
 *
 * On battery a poll keeps its pace while the window is watched (focused,
 * shown, not minimised) and slows to five times its interval while it is not.
 * It never stops outright: the Merge manager's lanes still move, just every
 * five minutes instead of every minute.
 *
 * Attention brings what it looks at up to date: focusing the window, opening
 * a screen or switching to a session refreshes the polls behind what shows,
 * at most once per `ATTENTION_MIN_GAP_MS` each, so ⌘-tabbing back and forth
 * does not spend the budget.
 *
 * On a workforce break (#570, only once the office shows) every poll stops,
 * attention included, except the Merge manager's: its lanes and fix errands
 * keep landing (`BREAK_EXEMPT`). When the break ends each poll runs at once
 * if its interval passed meanwhile, otherwise it waits out the rest.
 *
 * On vacation only the hires' own polls stop (`VACATION_PAUSED`): it can last
 * for weeks while the user works on, and their sessions' pull requests, tasks
 * and queue places are not the hires' work.
 */

/** How much slower a poll runs on battery while nobody watches the window. */
export const UNWATCHED_ON_BATTERY_FACTOR = 5;

/** The least time since a poll's last run before attention runs it again. */
export const ATTENTION_MIN_GAP_MS = 20_000;

/**
 * The inbox asks Bugsnag three paginated questions per project plus git and
 * `gh` per watched project: flipping between the Issue and Bug managers must
 * not ask them all every 20 s.
 */
export const INBOX_ATTENTION_MIN_GAP_MS = 120_000;

export interface PollConditions {
    /** Drawing from the battery, not mains power. */
    readonly onBattery: boolean;
    /** The main window is focused, shown and not minimised. */
    readonly watched: boolean;
    /** The workforce is on a break (#570); absent is no break. */
    readonly onBreak?: boolean;
    /** That break is a vacation. */
    readonly onVacation?: boolean;
}

/** The interval a poll with this base interval runs at under these conditions. */
export function pollInterval(baseMs: number, conditions: PollConditions): number {
    if (conditions.onBattery && !conditions.watched) return baseMs * UNWATCHED_ON_BATTERY_FACTOR;
    return baseMs;
}

/** The main process's background polls, by the name attention refreshes them under. */
export type PollerName =
    | 'pr-watch'
    | 'merge-queue'
    | 'merge-manager'
    | 'inbox'
    | 'issue-manager'
    | 'bug-fix'
    | 'tasks'
    | 'session-work'
    | 'pull-request-page'
    | 'vm-schedules'
    | 'workers';

/** The polls a break leaves running: the Merge manager's lanes, its remote reads and fix errands. */
export const BREAK_EXEMPT: readonly PollerName[] = ['merge-manager'];

/** The polls a vacation stops: the sources of the hires that are away. */
export const VACATION_PAUSED: readonly PollerName[] = ['inbox', 'issue-manager', 'bug-fix', 'workers'];

/** Whether `name` is stopped under these conditions: on a break and not exempt, or a hire's on vacation. */
export function pausedOnBreak(name: PollerName, conditions: PollConditions): boolean {
    if (conditions.onBreak !== true) return false;
    return conditions.onVacation === true ? VACATION_PAUSED.includes(name) : !BREAK_EXEMPT.includes(name);
}

/** The least time since `name` last ran before attention runs it again. */
export function attentionGap(name: PollerName): number {
    return name === 'inbox' ? INBOX_ATTENTION_MIN_GAP_MS : ATTENTION_MIN_GAP_MS;
}

/** What the main area shows, as far as the polls behind it go. */
export type ScreenKind =
    'session' | 'sessionWork' | 'pullRequest' | 'mergeManager' | 'issueManager' | 'bugs' | 'tasks' | 'other';

const SCREEN_KINDS: readonly ScreenKind[] = [
    'session',
    'sessionWork',
    'pullRequest',
    'mergeManager',
    'issueManager',
    'bugs',
    'tasks',
    'other',
];

export interface OnScreen {
    readonly screen: ScreenKind;
    /** The session (or PR page) shown, where the screen is one's. */
    readonly sessionId: string | null;
}

export const NOTHING_ON_SCREEN: OnScreen = {screen: 'other', sessionId: null};

/** The sidebar is always there: its PR dots, queue places and Landing shelf. */
export const ALWAYS_ON_SCREEN: readonly PollerName[] = ['pr-watch', 'merge-queue', 'merge-manager'];

/** The polls behind what a screen shows: what opening it refreshes. */
export function pollersOnScreen(onScreen: OnScreen): PollerName[] {
    switch (onScreen.screen) {
        // The session's PR status: its row, header and tray.
        case 'session':
            return ['pr-watch'];
        case 'sessionWork':
            return ['session-work', 'pr-watch'];
        case 'pullRequest':
            return ['pull-request-page'];
        case 'mergeManager':
            return ['merge-manager'];
        case 'issueManager':
            return ['inbox', 'issue-manager'];
        case 'bugs':
            return ['inbox', 'bug-fix'];
        case 'tasks':
            return ['tasks'];
        case 'other':
            return [];
    }
}

/** What focusing the window refreshes: the sidebar's polls and the screen's. */
export function pollersOnFocus(onScreen: OnScreen): PollerName[] {
    return [...new Set([...ALWAYS_ON_SCREEN, ...pollersOnScreen(onScreen)])];
}

/** Whether two screens are the same one: a switch to another session is a new screen. */
export function sameScreen(a: OnScreen, b: OnScreen): boolean {
    return a.screen === b.screen && a.sessionId === b.sessionId;
}

/** An `OnScreen` from across IPC, or null when it is not one. */
export function asOnScreen(value: unknown): OnScreen | null {
    if (!value || typeof value !== 'object') return null;
    const {screen, sessionId} = value as Record<string, unknown>;
    if (typeof screen !== 'string' || !SCREEN_KINDS.includes(screen as ScreenKind)) return null;
    if (sessionId !== null && typeof sessionId !== 'string') return null;
    return {screen: screen as ScreenKind, sessionId};
}
