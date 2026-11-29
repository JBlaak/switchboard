/**
 * The warnings above a plan's diagram (D5) in words, and the short issue
 * references they use. The Mac's plan view and the phone's Plans tab both say
 * them, so they read the same on either.
 */
import {sameRepository} from '../project/repo-url';
import type {IssueKey, Plan, PlanWarning} from './model';

/** `#12`, or `owner/repo#12` for an issue in another repository. */
export function shortRef(plan: IssueKey, issue: IssueKey): string {
    return sameRepository(issue.repository, plan.repository)
        ? '#' + issue.number
        : issue.repository + '#' + issue.number;
}

/** A warning above the diagram (D5): a bold lead and the rest. */
export function warningText(plan: Plan, warning: PlanWarning): {title: string; text: string} {
    if (warning.kind === 'no-links') {
        return {
            title: 'No dependency links.',
            text: `None of these ${plan.issues.length} issues has a native “Blocked by” link, so they all sit on Level 1.`,
        };
    }
    const ref = shortRef(plan, warning.issue);
    return {title: `${ref} closed without a PR.`, text: `No PR says “Closes ${ref}”.`};
}
