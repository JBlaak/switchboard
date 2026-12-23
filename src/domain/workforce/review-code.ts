/**
 * The code beside a story: a file of the PR as the diff view draws it, the
 * hunks an anchor touches, and a few lines or the whole of a file as rows
 * that are all unchanged.
 */
import {collapseReason, parseUnifiedDiff} from '../session-work/diff';
import type {DiffHunk, DiffLine, FileDiff} from '../session-work/model';
import type {ReviewFile} from './review-page';
import type {Anchor} from './review-story';

export interface LineRange {
    readonly startLine: number;
    readonly endLine: number;
}

/** Unchanged lines shown around the ones an anchor points at. */
export const LINES_AROUND = 4;

const STATUS = {added: 'added', modified: 'modified', removed: 'deleted', renamed: 'renamed'} as const;

/** GitHub's patch has hunks only: read it under a header of our own, and take the rest from the file. */
export function reviewFileDiff(file: ReviewFile): FileDiff {
    const hunks = file.patch ? (parseUnifiedDiff(`--- a/file\n+++ b/file\n${file.patch}`)[0]?.hunks ?? []) : [];
    const diff: FileDiff = {
        path: file.path,
        status: STATUS[file.status],
        additions: file.additions,
        deletions: file.deletions,
        hunks,
        binary: false,
    };
    if (file.previousPath) diff.oldPath = file.previousPath;
    const reason = collapseReason(diff);
    if (reason) diff.collapsedReason = reason;
    return diff;
}

/** The hunks that show one of these lines; empty when the PR left them alone. */
export function hunksAt(diff: Pick<FileDiff, 'hunks'>, range: LineRange): DiffHunk[] {
    return diff.hunks.filter((hunk) =>
        hunk.lines.some(
            (line) => line.newLine !== null && line.newLine >= range.startLine && line.newLine <= range.endLine,
        ),
    );
}

/** A file's text as one run of unchanged rows, or only the lines around `range`. */
export function plainLines(path: string, text: string, range: LineRange | null = null): FileDiff {
    const all = text.replace(/\r\n/g, '\n').split('\n');
    if (all.at(-1) === '') all.pop();
    const from = range ? Math.max(1, range.startLine - LINES_AROUND) : 1;
    const to = range ? Math.min(all.length, range.endLine + LINES_AROUND) : all.length;
    const lines: DiffLine[] = [];
    for (let n = from; n <= to; n++) lines.push({kind: 'context', text: all[n - 1]!, oldLine: n, newLine: n});
    const hunk = {oldStart: from, oldLines: lines.length, newStart: from, newLines: lines.length, section: '', lines};
    return {
        path,
        status: 'modified',
        additions: 0,
        deletions: 0,
        hunks: lines.length > 0 ? [hunk] : [],
        binary: false,
    };
}

/** "OrderSync.php:41–58"; the whole path is in its tooltip. */
export function anchorLabel(anchor: Anchor): string {
    return `${anchor.path.slice(anchor.path.lastIndexOf('/') + 1)}:${rangeLabel(anchor)}`;
}

/** "41–58", "41". */
export function rangeLabel(range: LineRange): string {
    return range.startLine === range.endLine ? String(range.startLine) : `${range.startLine}–${range.endLine}`;
}

/** A click on a line picks it; with shift it stretches the picked lines to it. */
export function pickLine(picked: LineRange | null, line: number, extend: boolean): LineRange {
    if (!extend || !picked) return {startLine: line, endLine: line};
    return {startLine: Math.min(picked.startLine, line), endLine: Math.max(picked.endLine, line)};
}

/**
 * ↑ or ↓ in the code: the line before or after the picked ones, or with shift
 * the picked lines and that one. The first or last shown when none is picked.
 */
export function stepLine(
    shown: Pick<FileDiff, 'hunks'>,
    picked: LineRange | null,
    step: 1 | -1,
    extend: boolean,
): LineRange | null {
    const lines = shown.hunks.flatMap((hunk) => hunk.lines.flatMap((line) => line.newLine ?? []));
    const next =
        step === 1
            ? lines.find((line) => !picked || line > picked.endLine)
            : lines.filter((line) => !picked || line < picked.startLine).at(-1);
    return next === undefined ? picked : pickLine(picked, next, extend);
}
