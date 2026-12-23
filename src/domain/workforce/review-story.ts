/**
 * The review story: what Patricia prepares of one PR at one head commit, for
 * the user to judge it from. Pure: its shape, reading it from a run's answer,
 * and the words the whiteboard note shows of it.
 *
 * - **Answers** (`StoryAnswer`): why, what, fit, risk and right always; how,
 *   ruled out and before/after only when there is something to say.
 * - **Decisions**: at most `MAX_DECISIONS` questions only the user can
 *   answer. Kept apart from **findings**, the bugs she found and a second
 *   agent could not disprove.
 * - Every piece of code is an **anchor**, lines of a file at the head. A
 *   story with an anchor that is not there is refused (`anchorProblems`).
 * - A decision's or finding's id comes from what it says, so what the user
 *   answered stays with that question when a story is told again.
 * - A behaviour counts as proven only when a test is named (`proof`).
 */
import {contentHash} from '../agent/config-copy';

export const MAX_DECISIONS = 5;
export const MAX_DIAGRAM_BOXES = 12;

/** Lines of a file at the story's head, 1-based, both ends included. */
export interface Anchor {
    readonly path: string;
    readonly startLine: number;
    readonly endLine: number;
}

export const STORY_QUESTIONS = ['why', 'what', 'how', 'fit', 'risk', 'right', 'ruled', 'before-after'] as const;
export type StoryQuestion = (typeof STORY_QUESTIONS)[number];
/** The ones every story answers; the others only when there is something to say. */
export const REQUIRED_QUESTIONS: readonly StoryQuestion[] = ['why', 'what', 'fit', 'risk', 'right'];

export interface StoryDetail {
    readonly text: string;
    readonly anchors: readonly Anchor[];
}

export interface StoryAnswer {
    readonly question: StoryQuestion;
    readonly answer: string;
    /** For `why`: the ask in the asker's own words. */
    readonly quote: string | null;
    readonly details: readonly StoryDetail[];
}

export type Proof = 'tested' | 'partly' | 'not-tested';

/** One behaviour and what shows it. */
export interface Behaviour {
    readonly text: string;
    readonly proof: Proof;
    /** The test that shows it; `tested` without one is read as `not-tested`. */
    readonly test: string | null;
}

/** A question only the user can answer. */
export interface Decision {
    readonly id: string;
    readonly question: string;
    readonly why: string;
    readonly anchors: readonly Anchor[];
}

export type Severity = 'bug' | 'security' | 'spec' | 'performance' | 'minor';

/** A problem she found that the second agent could not disprove. */
export interface Finding {
    readonly id: string;
    readonly severity: Severity;
    readonly claim: string;
    readonly fix: string;
    /** What the second agent checked. */
    readonly checked: string;
    readonly anchor: Anchor;
}

export interface DiagramBox {
    readonly id: string;
    readonly label: string;
    readonly sub: string | null;
    readonly change: 'new' | 'changed' | 'same' | 'outside';
    readonly anchor: Anchor;
}

/** The modules a change touches and what leans on what; Switchboard lays it out. */
export interface ModuleDiagram {
    readonly caption: string;
    readonly boxes: readonly DiagramBox[];
    readonly edges: readonly {readonly from: string; readonly to: string; readonly label: string | null}[];
}

export interface ReviewStory {
    /** One sentence of what the PR does. */
    readonly headline: string;
    /** "Nothing for you: …" on a small or mechanical PR; such a story may leave out its answers. */
    readonly quick: string | null;
    readonly answers: readonly StoryAnswer[];
    readonly behaviours: readonly Behaviour[];
    readonly decisions: readonly Decision[];
    readonly findings: readonly Finding[];
    readonly diagram: ModuleDiagram | null;
}

/** Whose PR it is: the user's own is landed, a colleague's is reviewed. */
export type StoryOwner = 'own' | 'colleague';

/** A picture of a screen before and after; a side is null when it was not there. */
export interface BeforeAfter {
    readonly name: string;
    /** File names in the story's screenshot folder, served by main. */
    readonly before: string | null;
    readonly after: string | null;
}

/** Why a PR has a note but no story. */
export type NotPrepared = 'external' | 'out-of-share' | 'failed' | 'no-project' | 'idle';

/** What a Reviewer note carries. The page reads the rest by the note's id. */
export interface StoryNote {
    readonly kind: 'story';
    readonly owner: StoryOwner;
    readonly repository: string;
    readonly number: number;
    readonly prTitle: string;
    readonly url: string;
    readonly author: string | null;
    readonly headSha: string;
    readonly baseSha: string | null;
    readonly checks: 'success' | 'failure' | 'pending' | null;
    /** PRs stacked on this one. */
    readonly above: number;
    readonly worktree: string | null;
    readonly story: ReviewStory | null;
    readonly notPrepared: {readonly why: NotPrepared; readonly detail: string | null} | null;
    readonly screenshots: readonly BeforeAfter[];
}

export function isStoryNote(draft: unknown): draft is StoryNote {
    if (typeof draft !== 'object' || draft === null) return false;
    const d = draft as Partial<StoryNote>;
    return (
        d.kind === 'story' &&
        (d.owner === 'own' || d.owner === 'colleague') &&
        typeof d.repository === 'string' &&
        typeof d.number === 'number' &&
        typeof d.headSha === 'string' &&
        (d.story === null || typeof d.story === 'object')
    );
}

// ── The note's words ──

/** What the note asks: "Land it?" of the user's own PR, "Approve?" of a colleague's. */
export function storyAsk(note: Pick<StoryNote, 'owner'>): string {
    return note.owner === 'own' ? 'Land it?' : 'Approve?';
}

/** "Planner #191 · yours", "Planner #191 · by jane". */
export function storyWhere(note: Pick<StoryNote, 'owner' | 'repository' | 'number' | 'author'>): string {
    const repo = note.repository.slice(note.repository.indexOf('/') + 1);
    const who = note.owner === 'own' ? 'yours' : note.author ? `by ${note.author}` : null;
    return [`${repo} #${note.number}`, who].filter(Boolean).join(' · ');
}

const NOT_PREPARED: Record<NotPrepared, string> = {
    external: 'External author, not prepared',
    'out-of-share': 'Not prepared: her share of the week is used up',
    failed: 'Not prepared: her run failed',
    'no-project': 'Not prepared: no local project for it',
    idle: 'Not prepared: nothing happened on it for 7 days',
};

/** The note's one sentence. */
export function storyBrief(note: Pick<StoryNote, 'story' | 'notPrepared' | 'prTitle'>): string {
    if (note.story) return note.story.quick ?? note.story.headline;
    return note.notPrepared ? NOT_PREPARED[note.notPrepared.why] : note.prTitle;
}

/** "2 decisions for you · 1 possible bug · CI green · 3 more above it". */
export function storyCounts(
    note: Pick<StoryNote, 'story' | 'checks' | 'above'>,
    openDecisions = note.story?.decisions.length ?? 0,
): string {
    const parts: string[] = [];
    if (openDecisions > 0) parts.push(`${openDecisions} ${openDecisions === 1 ? 'decision' : 'decisions'} for you`);
    const findings = note.story?.findings.length ?? 0;
    if (findings > 0) parts.push(`${findings} possible ${findings === 1 ? 'bug' : 'bugs'}`);
    if (note.checks) parts.push({success: 'CI green', failure: 'CI failing', pending: 'CI running'}[note.checks]);
    if (note.above > 0) parts.push(`${note.above} more above it`);
    return parts.join(' · ');
}

// ── Reading a run's answer ──

export type StoryParse = {readonly ok: true; readonly story: ReviewStory} | {readonly error: string};

/** The story in a run's final text: its last ```json block, else the whole text as JSON. */
export function parseStory(text: string | null): StoryParse {
    if (!text) return {error: 'The run said nothing.'};
    const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)\n```/g)].map((match) => match[1]!);
    let value: unknown;
    try {
        value = JSON.parse(blocks.at(-1) ?? text.trim());
    } catch {
        return {error: 'The answer held no readable JSON.'};
    }
    return readStory(value);
}

export function readStory(value: unknown): StoryParse {
    const raw = record(value);
    if (!raw) return {error: 'The story is not an object.'};
    const headline = str(raw.headline);
    if (!headline) return {error: 'The story has no headline.'};
    const quick = str(raw.quick);
    const answers = list(raw.answers).flatMap(readAnswer);
    const missing = REQUIRED_QUESTIONS.filter((question) => !answers.some((a) => a.question === question));
    if (!quick && missing.length > 0) return {error: `The story does not answer: ${missing.join(', ')}.`};
    const decisions = list(raw.decisions).flatMap(readDecision);
    const findings = list(raw.findings).flatMap(readFinding);
    return {
        ok: true,
        story: {
            headline,
            // Something left to decide or fix is never "nothing for you".
            quick: decisions.length + findings.length > 0 ? null : quick,
            answers: STORY_QUESTIONS.flatMap((q) => answers.filter((a) => a.question === q).slice(0, 1)),
            behaviours: list(raw.behaviours).flatMap(readBehaviour),
            decisions: withIds(decisions, 'd').slice(0, MAX_DECISIONS),
            findings: withIds(findings, 'f'),
            diagram: readDiagram(raw.diagram),
        },
    };
}

/** Every anchor of a story, for checking against the head. */
export function storyAnchors(story: ReviewStory): Anchor[] {
    return [
        ...story.answers.flatMap((a) => a.details.flatMap((d) => d.anchors)),
        ...story.decisions.flatMap((d) => d.anchors),
        ...story.findings.map((f) => f.anchor),
        ...(story.diagram?.boxes.map((b) => b.anchor) ?? []),
    ];
}

/** The anchors that are not in the head; `lineCount` answers null for a file that is not there. */
export function anchorProblems(story: ReviewStory, lineCount: (path: string) => number | null): string[] {
    const problems = new Set<string>();
    for (const anchor of storyAnchors(story)) {
        const lines = lineCount(anchor.path);
        if (lines === null) problems.add(`${anchor.path} is not a file at the head`);
        else if (anchor.endLine > lines) {
            problems.add(`${anchor.path}:${anchor.startLine}-${anchor.endLine} is past its end (${lines} lines)`);
        }
    }
    return [...problems];
}

function record(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

function str(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function list(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

/**
 * Ids the page keys the user's answers on: made of all an item says, never
 * hers or its place. A story told again at the same head numbers from one
 * again, and an answer must not go over to another question.
 */
function withIds<T extends {readonly id: string}>(items: readonly T[], prefix: string): T[] {
    const seen = new Set<string>();
    return items.map((item) => {
        let id = `${prefix}-${contentHash(JSON.stringify({...item, id: null, checked: null}))}`;
        while (seen.has(id)) id += '-';
        seen.add(id);
        return {...item, id};
    });
}

function readAnchor(value: unknown): Anchor[] {
    const raw = record(value);
    const path = str(raw?.path)?.replace(/^\/+/, '');
    const startLine = raw?.startLine;
    const endLine = raw?.endLine ?? startLine;
    if (!path || path.split('/').includes('..')) return [];
    if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)) return [];
    if ((startLine as number) < 1 || (endLine as number) < (startLine as number)) return [];
    return [{path, startLine: startLine as number, endLine: endLine as number}];
}

function readAnswer(value: unknown): StoryAnswer[] {
    const raw = record(value);
    const answer = str(raw?.answer);
    const question = STORY_QUESTIONS.find((q) => q === raw?.question);
    if (!raw || !answer || !question) return [];
    const details = list(raw.details).flatMap((entry): StoryDetail[] => {
        const text = str(record(entry)?.text);
        return text ? [{text, anchors: list(record(entry)!.anchors).flatMap(readAnchor)}] : [];
    });
    return [{question, answer, quote: str(raw.quote), details}];
}

function readBehaviour(value: unknown): Behaviour[] {
    const raw = record(value);
    const text = str(raw?.text);
    if (!raw || !text) return [];
    const test = str(raw.test);
    const said: Proof = raw.proof === 'tested' || raw.proof === 'partly' ? raw.proof : 'not-tested';
    return [{text, test, proof: test ? said : 'not-tested'}];
}

function readDecision(value: unknown): Decision[] {
    const raw = record(value);
    const question = str(raw?.question);
    if (!raw || !question) return [];
    return [{id: '', question, why: str(raw.why) ?? '', anchors: list(raw.anchors).flatMap(readAnchor)}];
}

const SEVERITIES: readonly Severity[] = ['bug', 'security', 'spec', 'performance', 'minor'];

function readFinding(value: unknown): Finding[] {
    const raw = record(value);
    const claim = str(raw?.claim);
    const [anchor] = readAnchor(raw?.anchor);
    if (!raw || !claim || !anchor) return [];
    return [
        {
            id: '',
            severity: SEVERITIES.find((s) => s === raw.severity) ?? 'minor',
            claim,
            fix: str(raw.fix) ?? '',
            checked: str(raw.checked) ?? '',
            anchor,
        },
    ];
}

function readDiagram(value: unknown): ModuleDiagram | null {
    const raw = record(value);
    if (!raw) return null;
    const ids = new Set<string>();
    const boxes = list(raw.boxes).flatMap((entry): DiagramBox[] => {
        const box = record(entry);
        const id = str(box?.id);
        const label = str(box?.label);
        const [anchor] = readAnchor(box?.anchor);
        if (!box || !id || !label || !anchor || ids.has(id) || ids.size >= MAX_DIAGRAM_BOXES) return [];
        ids.add(id);
        const change = (['new', 'changed', 'outside'] as const).find((c) => c === box.change) ?? 'same';
        return [{id, label, sub: str(box.sub), change, anchor}];
    });
    if (boxes.length < 2) return null;
    const edges = list(raw.edges).flatMap((entry) => {
        const edge = record(entry);
        const from = str(edge?.from);
        const to = str(edge?.to);
        return from && to && from !== to && ids.has(from) && ids.has(to) ? [{from, to, label: str(edge!.label)}] : [];
    });
    return {caption: str(raw.caption) ?? '', boxes, edges};
}
