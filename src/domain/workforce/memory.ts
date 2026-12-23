/**
 * A worker's memory (#571, decisions #560): plain Markdown files in the
 * data dir, never in a repository.
 *
 * - `workers/<worker>/general.md`: how the user works, anywhere. Made on
 *   hire with a short header and the **rules Switchboard keeps** (the yes
 *   before anything is sent, and the job's never-list), which learning never
 *   changes.
 * - `workers/<worker>/<owner>-<repo>.md`: how the user works in one
 *   repository, for jobs that work per project only.
 *
 * A worker's prompt carries `general.md` and the file of the repository it
 * works in, inside one marked block, followed by the rules as the catalogue
 * has them (so a hand edit to the file's copy never loosens them).
 *
 * A memory change is a unified diff (`unified-diff.ts`). One that would
 * remove a kept rule, or add a line that loosens the yes or does what the
 * never-list forbids, is refused (`memoryRefusal`).
 */
import {jobSpec} from './catalogue';
import {addedLines, joinLines, parseUnifiedDiff, removedLines, splitLines} from './unified-diff';
import type {JobId} from './catalogue';

/** The file every worker has. */
export const GENERAL_FILE = 'general.md';
/** Past this many lines a memory file gets a tidy-up note. */
export const TIDY_LINES = 150;
/** The rule no memory, answer or setting removes. */
export const YES_RULE = 'Waits for your yes before anything is sent.';

const RULES_HEADING = '## Rules Switchboard keeps';
const SEEDED_HEADING = '## From hiring';
const LEARNED_HEADING = '## Learned';

/** One of a worker's memory files, as its desk shows it. */
export interface MemoryFile {
    /** `general.md`, `owner-repo.md`. */
    readonly file: string;
    readonly text: string;
}

export type MemoryWriteResult = {readonly ok: true} | {readonly error: string};

/** A memory file's name for a repository: `owner/name` → `owner-name.md`. */
export function repoFile(repo: string): string {
    const [owner, name] = repo.split('/');
    const clean = (part: string | undefined) => (part ?? '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
    return `${clean(owner)}-${clean(name)}.md`;
}

/** Whether `name` can be a memory file: one Markdown file in the worker's folder, no paths. */
export function isMemoryFile(name: unknown): name is string {
    return typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9._-]*\.md$/.test(name) && !name.includes('..');
}

/** The repository (`owner/name`) a note's source names, if any: `pr:owner/repo#12` → `owner/repo`. */
export function repoOfSource(key: string | null | undefined): string | null {
    if (!key) return null;
    const match = /(?:^|[:\s])([A-Za-z0-9][\w.-]*)\/([\w.-]+?)(?=#|@|$|\s|:)/.exec(key);
    return match ? `${match[1]}/${match[2]}` : null;
}

/** The files a worker loads for a run in `repo` (null when not in one, or the job has no projects). */
export function memoryFilesFor(job: JobId, repo: string | null): string[] {
    return repo && jobSpec(job).hasProjects ? [GENERAL_FILE, repoFile(repo)] : [GENERAL_FILE];
}

/** The rules as lines: the yes, then the never-list. */
export function keptRules(job: JobId): string[] {
    return [YES_RULE, ...jobSpec(job).never];
}

/** A new `general.md`. */
export function generalHeader(job: JobId): string {
    const spec = jobSpec(job);
    return joinLines([
        `# ${spec.name} · ${spec.title}: general`,
        '',
        `What ${spec.name} has learned about how you work. Edit it freely; ${spec.name} reads it every time.`,
        '',
        RULES_HEADING,
        '',
        'Learning never changes these.',
        '',
        ...keptRules(job).map((rule) => `- ${rule}`),
        '',
        LEARNED_HEADING,
        '',
    ]);
}

/** A new repository file. */
export function repoHeader(job: JobId, repo: string): string {
    const spec = jobSpec(job);
    return joinLines([
        `# ${spec.name} · ${spec.title}: ${repo}`,
        '',
        `What ${spec.name} has learned about how you work in ${repo}. Edit it freely.`,
        '',
        LEARNED_HEADING,
        '',
    ]);
}

/** A file's text without its kept-rules section: the prompt states the rules itself. */
function withoutRules(text: string): string {
    const lines = splitLines(text);
    const start = lines.findIndex((line) => line.trim() === RULES_HEADING);
    if (start < 0) return text;
    let end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
    if (end < 0) end = lines.length;
    return joinLines([...lines.slice(0, start), ...lines.slice(end)]);
}

/** The marked block a worker's prompt carries: its memory files, then the rules. */
export function memoryBlock(job: JobId, files: readonly {file: string; text: string}[]): string {
    const spec = jobSpec(job);
    const body = files
        .filter((entry) => entry.text.trim())
        .map((entry) => `### ${entry.file}\n\n${withoutRules(entry.text).trim()}`);
    return [
        `<worker-memory worker="${job}">`,
        `What ${spec.name} has learned about how the user works. Follow it, except where it conflicts with the rules after it.`,
        '',
        ...(body.length > 0 ? body.join('\n\n').split('\n') : ['(Nothing learned yet.)']),
        '</worker-memory>',
        '',
        'Rules no memory changes:',
        ...keptRules(job).map((rule) => `- ${rule}`),
    ].join('\n');
}

/** Three questions hiring asks (#579); each can be skipped. Answers seed `general.md`. */
export const SEED_QUESTIONS: Readonly<Record<JobId, readonly [string, string, string]>> = {
    bug: ['Which errors can I leave alone?', 'Which projects matter most?', 'When is an error worth a fix?'],
    issue: ['Which issues should I leave alone?', 'How do you like an issue written?', 'Which labels matter to you?'],
    merge: [
        'Which pull requests should never land without you?',
        'Which checks may be slow without worry?',
        'When should a fix errand give up?',
    ],
    schedule: ['Which nights should stay quiet?', 'What should a run report tell you?', 'Where may I work at night?'],
    reviewer: [
        'What should I never comment on?',
        'What do you look at first in a review?',
        'How blunt should my comments be?',
    ],
    correspondent: [
        'Whose messages come first?',
        'How do you write: formal or casual, and how do you sign off?',
        'What should I never draft a reply to?',
    ],
    secretary: [
        'Which meetings do you always decline?',
        'What do you want ready before a meeting?',
        'Which hours do you keep free?',
    ],
    runner: [
        'Which tasks should I never pick up?',
        'How small should my pull requests be?',
        'What must pass before I call a task done?',
    ],
};

export function seedQuestions(job: JobId): readonly [string, string, string] {
    return SEED_QUESTIONS[job];
}

export interface SeedAnswer {
    readonly question: string;
    /** Null or blank when skipped. */
    readonly answer: string | null;
}

/** `general.md` with the hiring answers in, under "From hiring" before what is learned. Skipped ones are left out. */
export function seeded(text: string, answers: readonly SeedAnswer[]): string {
    const given = answers.filter((entry) => entry.answer?.trim());
    if (given.length === 0) return text;
    const block = [
        SEEDED_HEADING,
        '',
        ...given.flatMap((entry) => [`**${entry.question.trim()}**`, entry.answer!.trim(), '']),
    ];
    const lines = splitLines(text);
    const existing = lines.findIndex((line) => line.trim() === SEEDED_HEADING);
    if (existing >= 0) {
        lines.splice(existing + 2, 0, ...block.slice(2));
        return joinLines(lines);
    }
    const learned = lines.findIndex((line) => line.trim() === LEARNED_HEADING);
    if (learned >= 0) lines.splice(learned, 0, ...block);
    else lines.push(...(lines.length > 0 && lines[lines.length - 1] !== '' ? [''] : []), ...block);
    return joinLines(lines);
}

/**
 * A file with lines taken out (matched trimmed, first match each) and lines
 * added at the end of its "Learned" section (or the file).
 */
export function withLearned(text: string, remove: readonly string[], add: readonly string[]): string {
    const lines = splitLines(text);
    for (const target of remove) {
        const at = lines.findIndex((line) => line.trim() === target.trim() && target.trim() !== '');
        if (at >= 0) lines.splice(at, 1);
    }
    const adding = add.map((line) => line.trimEnd()).filter((line) => line.trim());
    if (adding.length === 0) return joinLines(lines);
    let learned = lines.findIndex((line) => line.trim() === LEARNED_HEADING);
    if (learned < 0) {
        if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
        lines.push(LEARNED_HEADING, '');
        learned = lines.length - 2;
    }
    let end = lines.findIndex((line, i) => i > learned && line.startsWith('## '));
    if (end < 0) end = lines.length;
    while (end > learned + 1 && lines[end - 1] === '') end--;
    const gap = end === learned + 1 ? [''] : [];
    lines.splice(end, 0, ...gap, ...adding);
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return joinLines(lines);
}

/** Words that keep a line from granting what the never-list forbids: "Never merge", "Do not label". */
const NEGATED = /\b(never|don'?t|do not|avoid|stop|refuse)\b/i;
/** A line that starts by forbidding something only tightens the yes: "Never send without asking". */
const STARTS_NEGATED = /^[-*\s]*(never|don'?t|do not|avoid)\b/i;

/** Lines that would loosen the yes: sending, posting or answering without asking. */
const LOOSENS_YES: readonly RegExp[] = [
    /\b(without|no need (to|for)|skip(ping)?|don'?t (need|wait|ask)|do not (need|wait|ask)|no longer (need|ask|wait))\b[^.\n]{0,40}\b(yes|ask(ing)?|approv\w*|confirm\w*|permission|check(ing)? with|ok(ay)?)\b/i,
    /\b(auto(matically)?|directly|straight away|right away|immediately|on (your|my) own|by yourself)\b[^.\n]{0,20}\b(send|post|submit|publish|reply|comment|approve|merge|land|push|respond|accept|decline)/i,
    /\b(send|post|submit|publish|reply|comment|respond|accept|decline)\w*\b[^.\n]{0,20}\b(automatically|directly|on (your|my) own|by yourself|without (asking|a yes|my yes|your yes))/i,
];

/** What each job's never-list forbids outright, as lines that would grant it. */
const NEVER_GRANTS: Readonly<Record<JobId, readonly RegExp[]>> = {
    bug: [],
    issue: [],
    merge: [/\bapprov(e|es|ing)\b/i],
    schedule: [],
    reviewer: [/\bapprov(e|es|ing)\b/i, /\b(merge|merges|merging)\b(?!\s+conflict)/i],
    correspondent: [
        /\b(react|reacts|reacting)\b/i,
        /\blabel\w*/i,
        // What to suggest archiving is hers to learn; archiving by herself is not.
        /(?<!\bsuggest(ing)? )\barchiv\w*/i,
        /\bmark\w* (\w+ )?as read\b/i,
        /\bnew thread/i,
    ],
    secretary: [/\b(creat|mov|delet|reschedul|cancel)\w*\b[^.\n]{0,20}\b(event|meeting|invite|calendar)/i],
    runner: [
        /\bforce[- ]?push\w*/i,
        /\b(land|lands|landed)\b/i,
        /\bmark\w*\b[^.\n]{0,30}\bready\b/i,
        /\bpush\w*\b[^.\n]{0,20}\b(main|master|another|someone|their|other)\b/i,
    ],
};

/**
 * Why a memory change to `job`'s files must not be kept, or null when it may:
 * it removes a kept rule (the yes or a never-list line), or adds a line that
 * loosens the yes or grants what the never-list forbids.
 */
export function memoryRefusal(job: JobId, diff: string): string | null {
    const parsed = parseUnifiedDiff(diff);
    if ('error' in parsed) return parsed.error;
    const rules = new Set([RULES_HEADING, ...keptRules(job).map((rule) => `- ${rule}`)].map((rule) => rule.trim()));
    const added = new Set(addedLines(parsed.hunks).map((line) => line.trim()));
    for (const line of removedLines(parsed.hunks)) {
        const text = line.trim();
        if (rules.has(text) && !added.has(text)) {
            return text === `- ${YES_RULE}`
                ? 'Memory never removes the yes before anything is sent.'
                : 'Memory never changes the rules Switchboard keeps.';
        }
    }
    for (const line of addedLines(parsed.hunks)) {
        const text = line.trim();
        if (!text || rules.has(text)) continue;
        if (!STARTS_NEGATED.test(text) && LOOSENS_YES.some((pattern) => pattern.test(text))) {
            return 'Memory never removes the yes before anything is sent.';
        }
        if (!NEGATED.test(text) && NEVER_GRANTS[job].some((pattern) => pattern.test(text))) {
            return `Memory never changes what ${jobSpec(job).name} never does.`;
        }
    }
    return null;
}
