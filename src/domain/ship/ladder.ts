/**
 * The ship ladder: the rungs every piece of work climbs, left to right.
 *
 * Seven rungs are always there: Idea, Planned, Building, PR, Checks, Approved
 * and Merged. After Merged comes one rung per deployment environment, low to
 * high, for a project that deploys through GitHub Deployments; a single
 * "Released" rung for a project that tags its releases; or nothing, and Merged
 * is then the top.
 */
import type {LadderSource, Rung} from './model';

export const IDEA = 0;
export const PLANNED = 1;
export const BUILDING = 2;
export const PR = 3;
export const CHECKS = 4;
export const APPROVED = 5;
export const MERGED = 6;
/** The index of the first rung after Merged. */
export const FIRST_ENVIRONMENT = 7;

/** The environment name of the tags ladder's one rung. */
export const RELEASE_ENVIRONMENT = 'release';
export const RELEASE_LABEL = 'Released';

const FIXED: readonly Rung[] = [
    {kind: 'idea', label: 'Idea'},
    {kind: 'planned', label: 'Planned'},
    {kind: 'building', label: 'Building'},
    {kind: 'pr', label: 'PR'},
    {kind: 'checks', label: 'Checks'},
    {kind: 'approved', label: 'Approved'},
    {kind: 'merged', label: 'Merged'},
];

export function ladderOf(source: LadderSource, environments: readonly {name: string; label: string}[]): Rung[] {
    if (source === 'none') return [...FIXED];
    if (source === 'tags') {
        return [...FIXED, {kind: 'environment', label: RELEASE_LABEL, environment: RELEASE_ENVIRONMENT}];
    }
    return [
        ...FIXED,
        ...environments.map((environment): Rung => ({
            kind: 'environment',
            label: environment.label,
            environment: environment.name,
        })),
    ];
}
