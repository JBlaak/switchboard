/**
 * Pinned plans' progress, for their rows in the session list: a row follows
 * its plan while it is on screen. The plan's stored copy shows at once (see
 * `stored-plans`), main is asked for the plan then, and again every
 * `PINNED_PLAN_POLL_MS` while any row follows one. Each live read is
 * recorded, answered or failed, for the row's freshness (`pinned-plan-freshness`).
 */
import {dispatch} from '../../state/app-store';
import {issueKeyString} from '../../../domain/plan/model';
import type {IssueKey} from '../../../domain/plan/model';
import {storePlans, storedPlan} from '../session-work/plan/stored-plans';
import {setWatchedInterval} from '../../lib/watched-interval';
import {PINNED_PLAN_POLL_MS} from './pinned-plan-freshness';

/** `owner/repo#n` → the plan and how many rows follow it. */
const followed = new Map<string, {issue: IssueKey; rows: number}>();
/** Plans being asked for right now, so a poll never stacks on a slow answer. */
const asking = new Set<string>();
let stopPoll: (() => void) | null = null;

/** Follow a pinned plan's progress while its row is on screen. Answers the unfollow. */
export function followPinnedPlan(issue: IssueKey): () => void {
    const planKey = issueKeyString(issue);
    const known = followed.get(planKey);
    if (known) {
        known.rows++;
    } else {
        followed.set(planKey, {issue: {repository: issue.repository, number: issue.number}, rows: 1});
        const stored = storedPlan(issue);
        if (stored) dispatch({type: 'planProgressLoaded', plans: [stored]});
        void load(issue);
    }
    stopPoll ??= setWatchedInterval(() => {
        for (const {issue: next} of followed.values()) void load(next);
    }, PINNED_PLAN_POLL_MS);

    return () => {
        const entry = followed.get(planKey);
        if (entry && --entry.rows === 0) followed.delete(planKey);
        if (followed.size === 0 && stopPoll) {
            stopPoll();
            stopPoll = null;
        }
    };
}

/** Ask again now for the followed plans in these repositories (`owner/repo`, any case): a PR in one merged. */
export function reloadPinnedPlans(repositories: readonly string[]): void {
    const merged = new Set(repositories.map((repository) => repository.toLowerCase()));
    for (const {issue} of followed.values()) if (merged.has(issue.repository.toLowerCase())) void load(issue);
}

async function load(issue: IssueKey): Promise<void> {
    const planKey = issueKeyString(issue);
    if (asking.has(planKey)) return;
    asking.add(planKey);
    try {
        const plan = await window.api.plan(issue.repository, issue.number);
        if (!plan) {
            dispatch({type: 'planProgressFailed', plan: issue});
            return;
        }
        dispatch({type: 'planProgressLoaded', plans: [plan], fetchedAt: Date.now()});
        storePlans([plan]);
    } catch {
        // The last progress stays on screen, marked; the next poll asks again.
        dispatch({type: 'planProgressFailed', plan: issue});
    } finally {
        asking.delete(planKey);
    }
}
