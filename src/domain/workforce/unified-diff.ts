/**
 * Unified diffs for worker memory (#571): make one between two texts, read
 * one back, and apply it to a file.
 *
 * Applying is forgiving about line numbers, since a diff the user edited (or
 * one made before a hand edit) may have them off: each hunk goes where its
 * context and removed lines are found, nearest to where its header says.
 * It is strict about content: a hunk whose lines are no longer in the file
 * does not apply, so nothing is changed by guesswork.
 */

export type DiffOp = ' ' | '-' | '+';

export interface DiffLine {
    readonly op: DiffOp;
    readonly text: string;
}

export interface DiffHunk {
    /** The old file's first line this hunk covers, 1-based, as its header says; null for a bare `@@`. */
    readonly oldStart: number | null;
    readonly oldCount: number | null;
    readonly lines: readonly DiffLine[];
}

export type DiffParse = {readonly ok: true; readonly hunks: readonly DiffHunk[]} | {readonly error: string};
export type DiffApply = {readonly ok: true; readonly text: string} | {readonly error: string};

/** A text's lines, without the final newline's empty line. */
export function splitLines(text: string): string[] {
    if (text === '') return [];
    return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
}

/** Lines back into a text, ending in a newline. */
export function joinLines(lines: readonly string[]): string {
    return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Read a one-file unified diff. File headers (`---`/`+++`, `diff …`) before the first hunk are skipped. */
export function parseUnifiedDiff(text: string): DiffParse {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    const hunks: {oldStart: number | null; oldCount: number | null; lines: DiffLine[]}[] = [];
    let current: (typeof hunks)[number] | null = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith('@@')) {
            const header = HUNK_HEADER.exec(line);
            current = {
                oldStart: header ? Number(header[1]) : null,
                oldCount: header ? (header[2] === undefined ? 1 : Number(header[2])) : null,
                lines: [],
            };
            hunks.push(current);
            continue;
        }
        if (!current) continue;
        if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
            return {error: 'A memory change covers one file only.'};
        }
        if (line.startsWith('\\')) continue;
        if (line === '') current.lines.push({op: ' ', text: ''});
        else if (line[0] === ' ' || line[0] === '-' || line[0] === '+') {
            current.lines.push({op: line[0] as DiffOp, text: line.slice(1)});
        } else return {error: `That is not a unified diff: "${line.slice(0, 60)}".`};
    }
    const changing = hunks.filter((hunk) => hunk.lines.some((line) => line.op !== ' '));
    if (changing.length === 0) return {error: 'That diff changes nothing.'};
    return {ok: true, hunks: changing};
}

/** The lines a diff adds, in order. */
export function addedLines(hunks: readonly DiffHunk[]): string[] {
    return hunks.flatMap((hunk) => hunk.lines.filter((line) => line.op === '+').map((line) => line.text));
}

/** The lines a diff removes, in order. */
export function removedLines(hunks: readonly DiffHunk[]): string[] {
    return hunks.flatMap((hunk) => hunk.lines.filter((line) => line.op === '-').map((line) => line.text));
}

function matchesAt(lines: readonly string[], at: number, want: readonly string[]): boolean {
    if (at + want.length > lines.length) return false;
    return want.every((line, i) => lines[at + i].trimEnd() === line.trimEnd());
}

/** Apply a unified diff to `original`. */
export function applyUnifiedDiff(original: string, diff: string): DiffApply {
    const parsed = parseUnifiedDiff(diff);
    if ('error' in parsed) return parsed;
    const lines = splitLines(original);
    let cursor = 0;
    let delta = 0;
    for (const hunk of parsed.hunks) {
        const before = hunk.lines.filter((line) => line.op !== '+').map((line) => line.text);
        const after = hunk.lines.filter((line) => line.op !== '-').map((line) => line.text);
        let at: number;
        if (before.length === 0) {
            // Only additions: after the header's line (`-5,0` adds after line 5), or at the end.
            const stated = hunk.oldStart === null ? lines.length - delta : hunk.oldStart;
            at = Math.min(Math.max(stated + delta, cursor), lines.length);
        } else {
            const expected = (hunk.oldStart === null ? cursor : hunk.oldStart - 1 + delta) || 0;
            let best = -1;
            for (let i = cursor; i + before.length <= lines.length; i++) {
                if (matchesAt(lines, i, before) && (best < 0 || Math.abs(i - expected) < Math.abs(best - expected))) {
                    best = i;
                }
            }
            if (best < 0) return {error: 'The change no longer fits the file: it was edited since.'};
            at = best;
        }
        lines.splice(at, before.length, ...after);
        cursor = at + after.length;
        delta += after.length - before.length;
    }
    return {ok: true, text: joinLines(lines)};
}

interface Op {
    readonly op: DiffOp;
    readonly text: string;
}

/** The line edits from `a` to `b`, by longest common subsequence. */
function lineOps(a: readonly string[], b: readonly string[]): Op[] {
    const n = a.length;
    const m = b.length;
    if (n * m > 4_000_000) {
        return [...a.map((text) => ({op: '-' as const, text})), ...b.map((text) => ({op: '+' as const, text}))];
    }
    const lcs: Uint32Array[] = Array.from({length: n + 1}, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
    }
    const ops: Op[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            ops.push({op: ' ', text: a[i]});
            i++;
            j++;
        } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
            ops.push({op: '-', text: a[i++]});
        } else {
            ops.push({op: '+', text: b[j++]});
        }
    }
    while (i < n) ops.push({op: '-', text: a[i++]});
    while (j < m) ops.push({op: '+', text: b[j++]});
    return ops;
}

/** A unified diff from `before` to `after` for `file`, `context` lines around each change; '' when they are the same. */
export function unifiedDiff(file: string, before: string, after: string, context = 3): string {
    const ops = lineOps(splitLines(before), splitLines(after));
    const changes = ops.flatMap((op, index) => (op.op === ' ' ? [] : [index]));
    if (changes.length === 0) return '';
    const out = [`--- a/${file}`, `+++ b/${file}`];
    let c = 0;
    while (c < changes.length) {
        const start = Math.max(0, changes[c] - context);
        let end = changes[c];
        while (c + 1 < changes.length && changes[c + 1] - end <= context * 2 + 1) end = changes[++c];
        c++;
        const stop = Math.min(ops.length, end + context + 1);
        let oldBefore = 0;
        let newBefore = 0;
        for (let k = 0; k < start; k++) {
            if (ops[k].op !== '+') oldBefore++;
            if (ops[k].op !== '-') newBefore++;
        }
        const slice = ops.slice(start, stop);
        const oldCount = slice.filter((op) => op.op !== '+').length;
        const newCount = slice.filter((op) => op.op !== '-').length;
        const oldStart = oldCount === 0 ? oldBefore : oldBefore + 1;
        const newStart = newCount === 0 ? newBefore : newBefore + 1;
        out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
        for (const op of slice) out.push(`${op.op}${op.text}`);
    }
    return `${out.join('\n')}\n`;
}
