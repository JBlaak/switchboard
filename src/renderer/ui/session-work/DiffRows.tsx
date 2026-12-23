/**
 * One file's lines, unified or side by side.
 *
 * Every row is a grid: a narrow first column with the `+` that opens a
 * comment on the line (on a PR's diff), the line numbers, then the code,
 * tinted green for an addition and red for a deletion; a hunk's header spans
 * the row in blue. In the split view each side has its own comment column,
 * numbers and code. Under a line come its review threads, your pending
 * comments on it and the composer (#77), from the file's `FileReview`.
 *
 * Big diffs are drawn a chunk at a time so they never block input: a file
 * starts with a few rows (none, past the first files), and the rest are added
 * frame by frame in transitions, which React interrupts for anything the user
 * does. Each chunk is memoised on its slice of the rows, so growing the file
 * only renders the new chunk, and `content-visibility` lets the browser skip
 * laying out chunks that are scrolled away.
 */
import {memo, startTransition, useEffect, useMemo, useState, useSyncExternalStore} from 'react';
import type {CSSProperties, JSX} from 'react';
import {hunkHeader, lineNumberDigits, splitRows, unifiedRows} from '../../../domain/session-work/diff-layout';
import type {SplitRow, UnifiedRow} from '../../../domain/session-work/diff-layout';
import type {DiffLine, FileDiff} from '../../../domain/session-work/model';
import type {DiffMode} from '../../state/session-work-slice';
import {commentAnchor} from '../../../domain/session-work/diff';
import {noteKey} from './review-notes';
import type {FileReview} from './review-notes';
import {LineNotesView, PlusButton} from './ReviewNotes';
import {
    ensureLanguage,
    highlightSplitRows,
    highlightUnifiedRows,
    isLanguageReady,
    languageFor,
    subscribeLanguages,
} from './support/highlight';

/** Rows per memoised chunk. */
const CHUNK_ROWS = 100;
/** Rows a file the reader sees first draws at once. */
const FIRST_ROWS = 100;
/** Rows added per frame while a file fills in. */
const STEP_ROWS = 400;

/** What the review page's code panel draws on a file's lines; keep the object stable. */
export interface LineMarks {
    /** New-side lines to highlight, both ends included. */
    readonly lines: {readonly startLine: number; readonly endLine: number} | null;
    /** The new-side start of each hunk that says "Changed since you saw it". */
    readonly changedHunks: ReadonlySet<number>;
    /** Leave the hunk headers out: the rows are the file's own text. */
    readonly plain: boolean;
}

export const DiffRows = memo(function DiffRows({
    file,
    mode,
    eager,
    review = null,
    marks = null,
}: {
    file: FileDiff;
    mode: DiffMode;
    /** One of the first files on the page: draw its first rows at once rather than a frame later. */
    eager: boolean;
    /** The threads, pending comments and composer on its lines, and whether they take a `+`; null on a plain diff. */
    review?: FileReview | null;
    /** The code panel's highlight (unified only); null on every other diff. */
    marks?: LineMarks | null;
}): JSX.Element {
    const plain = marks?.plain ?? false;
    const rows = useMemo(() => {
        if (mode === 'split') return splitRows(file);
        const all = unifiedRows(file);
        return plain ? all.filter((row) => row.kind !== 'hunk') : all;
    }, [file, mode, plain]);
    const language = useLanguage(file.path);
    const shown = useProgressiveCount(rows.length, eager ? FIRST_ROWS : 0, mode);
    const style = {'--sw-digits': lineNumberDigits(file)} as CSSProperties;

    const chunks: JSX.Element[] = [];
    for (let start = 0; start < shown; start += CHUNK_ROWS) {
        const end = Math.min(shown, start + CHUNK_ROWS);
        chunks.push(
            mode === 'split' ? (
                <SplitChunk
                    key={start}
                    rows={rows as SplitRow[]}
                    start={start}
                    end={end}
                    language={language}
                    path={file.path}
                    review={review}
                />
            ) : (
                <UnifiedChunk
                    key={start}
                    rows={rows as UnifiedRow[]}
                    start={start}
                    end={end}
                    language={language}
                    path={file.path}
                    review={review}
                    marks={marks}
                />
            ),
        );
    }

    return (
        <div className={'sw-lines is-' + mode} style={style} data-rows={rows.length} data-shown={shown}>
            {chunks}
            {shown < rows.length && <div className="sw-lines-pending" style={{height: (rows.length - shown) * 20}} />}
        </div>
    );
});

/** A chunk's box, which the browser may skip laying out while it is off screen. */
function chunkStyle(rows: number): CSSProperties {
    return {containIntrinsicBlockSize: `auto ${rows * 20}px`};
}

const UnifiedChunk = memo(function UnifiedChunk({
    rows,
    start,
    end,
    language,
    path,
    review,
    marks,
}: {
    rows: readonly UnifiedRow[];
    start: number;
    end: number;
    language: string | null;
    path: string;
    review: FileReview | null;
    marks: LineMarks | null;
}): JSX.Element {
    const html = useMemo(() => highlightUnifiedRows(rows, start, end, language), [rows, start, end, language]);
    const out: JSX.Element[] = [];
    for (let i = start; i < end; i++) {
        const row = rows[i];
        if (row.kind === 'hunk') {
            out.push(
                <HunkRow key={i} text={hunkHeader(row.hunk)} changed={marks?.changedHunks.has(row.hunk.newStart)} />,
            );
            continue;
        }
        const {line} = row;
        const commentable = review?.commentable ?? false;
        out.push(
            <div
                key={i}
                className={'sw-dl is-' + line.kind + (isMarked(line, marks) ? ' is-marked' : '')}
                data-kind={line.kind}
                data-new-line={marks ? (line.newLine ?? undefined) : undefined}
                {...commentTarget(line, commentable)}>
                <span className="sw-dl-act">
                    {commentable && <PlusButton itemId={review!.itemId} path={path} line={line} />}
                </span>
                <span className="sw-dl-num">{line.oldLine ?? ''}</span>
                <span className="sw-dl-num">{line.newLine ?? ''}</span>
                <Code line={line} html={html?.[i - start] ?? null} />
            </div>,
        );
        const notes = review?.notes.get(noteKey(line));
        if (notes) out.push(<LineNotesView key={i + ':notes'} notes={notes} />);
    }
    return (
        <div className="sw-chunk" style={chunkStyle(end - start)}>
            {out}
        </div>
    );
});

const SplitChunk = memo(function SplitChunk({
    rows,
    start,
    end,
    language,
    path,
    review,
}: {
    rows: readonly SplitRow[];
    start: number;
    end: number;
    language: string | null;
    path: string;
    review: FileReview | null;
}): JSX.Element {
    const html = useMemo(() => highlightSplitRows(rows, start, end, language), [rows, start, end, language]);
    const out: JSX.Element[] = [];
    for (let i = start; i < end; i++) {
        const row = rows[i];
        if (row.kind === 'hunk') {
            out.push(<HunkRow key={i} text={hunkHeader(row.hunk)} />);
            continue;
        }
        out.push(
            <div key={i} className="sw-dl is-pair">
                <SplitSide
                    line={row.left}
                    side="left"
                    html={html?.left[i - start] ?? null}
                    path={path}
                    review={review}
                />
                <SplitSide
                    line={row.right}
                    side="right"
                    html={html?.right[i - start] ?? null}
                    path={path}
                    review={review}
                />
            </div>,
        );
        // A context line is both sides of its row: its notes go under it once.
        const keys = [...new Set([row.left, row.right].flatMap((line) => (line ? [noteKey(line)] : [])))];
        for (const key of keys) {
            const notes = review?.notes.get(key);
            if (notes) out.push(<LineNotesView key={i + ':' + key} notes={notes} />);
        }
    }
    return (
        <div className="sw-chunk" style={chunkStyle(end - start)}>
            {out}
        </div>
    );
});

function isMarked(line: DiffLine, marks: LineMarks | null): boolean {
    const lines = marks?.lines;
    return !!lines && line.newLine !== null && line.newLine >= lines.startLine && line.newLine <= lines.endLine;
}

function HunkRow({text, changed = false}: {text: string; changed?: boolean}): JSX.Element {
    return (
        <div className="sw-dl is-hunk" data-kind="hunk">
            <span className="sw-dl-act" />
            <span className="sw-dl-hunk">
                {text}
                {changed && <span className="rs-changed">Changed since you saw it</span>}
            </span>
        </div>
    );
}

/** One side of a split row: a blank cell where that side has no line. */
function SplitSide({
    line,
    side,
    html,
    path,
    review,
}: {
    line: DiffLine | null;
    side: 'left' | 'right';
    html: string | null;
    path: string;
    review: FileReview | null;
}): JSX.Element {
    const kind = line ? line.kind : 'empty';
    const number = line ? (side === 'left' ? line.oldLine : line.newLine) : null;
    const commentable = line !== null && (review?.commentable ?? false);
    return (
        <>
            <span className={'sw-dl-act is-' + kind}>
                {commentable && <PlusButton itemId={review!.itemId} path={path} line={line} />}
            </span>
            <span className={'sw-dl-num is-' + kind}>{number ?? ''}</span>
            {line ? (
                <Code line={line} html={html} side={side} commentable={commentable} />
            ) : (
                <span className="sw-dl-code is-empty" data-side={side} data-kind="empty" />
            )}
        </>
    );
}

/**
 * What makes a line a comment target: it takes the focus on a click, and `c`
 * on it opens the composer (see `SessionWorkPage`) at the anchor it names.
 */
function commentTarget(line: DiffLine, commentable: boolean): Record<string, string | number> {
    if (!commentable) return {};
    const anchor = commentAnchor(line);
    return {tabIndex: -1, 'data-comment-line': anchor.line, 'data-comment-side': anchor.side};
}

function Code({
    line,
    html,
    side,
    commentable = false,
}: {
    line: DiffLine;
    html: string | null;
    side?: 'left' | 'right';
    commentable?: boolean;
}): JSX.Element {
    const sign = line.kind === 'add' ? '+' : line.kind === 'delete' ? '-' : ' ';
    return (
        <span
            className={'sw-dl-code is-' + line.kind}
            data-side={side}
            data-kind={side ? line.kind : undefined}
            {...(side ? commentTarget(line, commentable) : {})}>
            <span className="sw-dl-sign" aria-hidden="true">
                {sign}
            </span>
            {html !== null ? (
                <span className="sw-dl-text" dangerouslySetInnerHTML={{__html: html}} />
            ) : (
                <span className="sw-dl-text">{line.text}</span>
            )}
        </span>
    );
}

/**
 * The language a file is highlighted in, once it is registered: null (plain
 * text) until then, and for files with no known language.
 */
function useLanguage(path: string): string | null {
    const language = languageFor(path);
    const ready = useSyncExternalStore(subscribeLanguages, () => language !== null && isLanguageReady(language));
    useEffect(() => {
        if (language && !ready) void ensureLanguage(language);
    }, [language, ready]);
    return ready ? language : null;
}

/**
 * How many of `total` rows to draw: `initial` at once, then more each frame,
 * in a transition so typing and scrolling come first. Starts over when
 * `resetKey` changes (the layout was switched), so a switch is as quick as a
 * first draw.
 */
function useProgressiveCount(total: number, initial: number, resetKey: string): number {
    const [state, setState] = useState({key: resetKey, shown: initial});
    // Derived, not set while rendering: a step of the old layout can still be
    // pending in its transition, and a reset would drop the new layout's first
    // step with it, leaving the file blank.
    const shown = state.key === resetKey ? state.shown : initial;
    useEffect(() => {
        if (shown >= total) return;
        const frame = requestAnimationFrame(() => {
            startTransition(() => {
                setState((current) => ({
                    key: resetKey,
                    shown: Math.min(total, (current.key === resetKey ? current.shown : initial) + STEP_ROWS),
                }));
            });
        });
        return () => cancelAnimationFrame(frame);
        // On `state`, not only `shown`: a step that lands on the same count still needs the next one.
    }, [state, shown, total, initial, resetKey]);
    return Math.min(shown, total);
}
