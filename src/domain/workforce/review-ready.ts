/**
 * When the user's own PR is ready to judge. The first reason that holds
 * keeps it off the whiteboard. Colleagues' review requests do not wait on
 * this: they go up once prepared, or without a story after
 * `REQUEST_WAIT_MS`.
 */

export const REQUEST_WAIT_MS = 30 * 60_000;
/** After a push, before she reads the new commits. */
export const PUSH_QUIET_MS = 10 * 60_000;
/** A PR nothing happened on for this long is not prepared by itself. */
export const IDLE_MS = 7 * 24 * 60 * 60_000;

export interface OwnPullRequestFacts {
    readonly isDraft: boolean;
    readonly mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
    /** Null when the head has no checks. */
    readonly checks: 'success' | 'failure' | 'pending' | null;
    readonly openThreads: number;
    readonly changesRequested: boolean;
    /** In one of the Merge manager's lanes. */
    readonly landed: boolean;
    /** A session linked to it is working. */
    readonly sessionWorking: boolean;
    /** Its last commit, epoch ms. */
    readonly lastCommitAt: number;
}

export type NotReady =
    | 'landed'
    | 'session-working'
    | 'draft'
    | 'conflicts'
    | 'checks-failing'
    | 'checks-running'
    | 'changes-requested'
    | 'open-threads'
    | 'just-pushed'
    | 'idle';

/** Why it is not ready; null when it is. `asked`: the user pressed Prepare it, so idle and just pushed do not count. */
export function notReady(pr: OwnPullRequestFacts, now: number, asked = false): NotReady | null {
    if (pr.landed) return 'landed';
    if (pr.sessionWorking) return 'session-working';
    if (pr.isDraft) return 'draft';
    if (pr.mergeable === 'CONFLICTING') return 'conflicts';
    if (pr.checks === 'failure') return 'checks-failing';
    if (pr.checks === 'pending') return 'checks-running';
    if (pr.changesRequested) return 'changes-requested';
    if (pr.openThreads > 0) return 'open-threads';
    if (asked) return null;
    if (now - pr.lastCommitAt < PUSH_QUIET_MS) return 'just-pushed';
    if (now - pr.lastCommitAt > IDLE_MS) return 'idle';
    return null;
}

const WORDS: Record<NotReady, string> = {
    landed: 'landing',
    'session-working': 'session working',
    draft: 'draft',
    conflicts: 'conflict',
    'checks-failing': 'CI failing',
    'checks-running': 'CI running',
    'changes-requested': 'changes requested',
    'open-threads': 'open thread',
    'just-pushed': 'just pushed',
    idle: 'idle for a week',
};

/** "CI running", "conflict": why it is not ready, for one PR. */
export function notReadyWords(reason: NotReady): string {
    return WORDS[reason];
}

/** The board's quiet line: "Not ready yet: 2 CI running · 1 draft"; null when nothing is held. */
export function heldLine(reasons: readonly NotReady[]): string | null {
    const counted = (Object.keys(WORDS) as NotReady[])
        .filter((reason) => reason !== 'landed')
        .map((reason) => ({reason, count: reasons.filter((r) => r === reason).length}))
        .filter(({count}) => count > 0);
    if (counted.length === 0) return null;
    return 'Not ready yet: ' + counted.map(({reason, count}) => `${count} ${WORDS[reason]}`).join(' · ');
}
