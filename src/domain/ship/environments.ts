/**
 * Which of a repository's deployment environments become rungs, in which
 * order, under which label.
 *
 * Ephemeral environments are left out: a PR preview (`pr-123`, `app-pr-7`),
 * anything named `preview…` or `review-app…`, and any name with a `/` in it
 * (a branch). The rest go low to high: development and test ones first, then
 * staging-like ones, then any name we do not know (alphabetically), and
 * production last. Two spellings that differ only in case are one
 * environment; the first spelling wins. A label is the name in sentence case
 * with dashes and underscores as spaces: "github-pages" is "Github pages".
 */

const LOW = ['dev', 'development', 'test', 'testing', 'qa'];
const MIDDLE = ['staging', 'stage', 'acceptance', 'uat', 'beta'];
const PRODUCTION = ['production', 'prod', 'live'];

/** Low first; an unknown name sits between staging and production. */
function rankOf(name: string): [number, number] {
    const lower = name.toLowerCase();
    if (LOW.includes(lower)) return [0, LOW.indexOf(lower)];
    if (MIDDLE.includes(lower)) return [1, MIDDLE.indexOf(lower)];
    if (PRODUCTION.includes(lower)) return [3, PRODUCTION.indexOf(lower)];
    return [2, 0];
}

/** A production environment: what "Live since" is said of. */
export function isProduction(name: string): boolean {
    return PRODUCTION.includes(name.toLowerCase());
}

export function isEphemeral(name: string): boolean {
    const lower = name.toLowerCase();
    return lower.includes('/') || /pr-\d+/.test(lower) || lower.startsWith('preview') || lower.startsWith('review-app');
}

export function environmentLabel(name: string): string {
    const words = name.replace(/[-_]+/g, ' ').trim().toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

export function orderEnvironments(names: readonly string[]): {name: string; label: string}[] {
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const name of names) {
        const lower = name.toLowerCase();
        if (name.trim() === '' || seen.has(lower) || isEphemeral(name)) continue;
        seen.add(lower);
        kept.push(name);
    }
    kept.sort((a, b) => {
        const [groupA, placeA] = rankOf(a);
        const [groupB, placeB] = rankOf(b);
        return groupA - groupB || placeA - placeB || a.toLowerCase().localeCompare(b.toLowerCase());
    });
    return kept.map((name) => ({name, label: environmentLabel(name)}));
}
