/**
 * The code beside the story. Clicking a reference opens it on just those
 * lines, highlighted; **Hunk** shows what the PR did around them, and
 * **Whole file** the file at the story's head with the lines in view. A file
 * opened from All changed files starts on its hunks.
 *
 * A click on a line picks it (⇧ click up to there), as ↑ and ↓ do while the
 * code has the focus, and the foot raises or asks about the picked lines.
 */
import {useEffect, useMemo, useRef, useState} from 'react';
import {DiffRows} from '../session-work/DiffRows';
import {LineCounts} from '../session-work/LineCounts';
import {
    hunksAt,
    pickLine,
    plainLines,
    rangeLabel,
    reviewFileDiff,
    stepLine,
} from '../../../domain/workforce/review-code';
import {reviewApi} from './review-api';
import {AskBox} from './AskBox';
import type {JSX, KeyboardEvent, MouseEvent} from 'react';
import type {LineMarks} from '../session-work/DiffRows';
import type {FileDiff} from '../../../domain/session-work/model';
import type {LineRange} from '../../../domain/workforce/review-code';
import type {Raise, ReviewFile} from '../../../domain/workforce/review-page';
import type {Anchor} from '../../../domain/workforce/review-story';
import type {CodeTarget} from '../../../domain/workforce/review-view';

type Zoom = 'lines' | 'hunk' | 'file';

export interface CodePanelProps {
    noteId: string;
    /** The story's head, so a new story reads the file again. */
    headSha: string;
    target: CodeTarget;
    /** The lines the foot is about. */
    picked: LineRange | null;
    /** The raise of these lines being written. */
    writing: Raise | null;
    /** The PR's files; null when GitHub could not be read or has not answered. */
    files: readonly ReviewFile[] | null;
    /** Nothing can be raised now (an act waits, or the page is not read yet). */
    locked: boolean;
    raiseLabel: string;
    onPick(lines: LineRange | null): void;
    onWrite(raise: Raise): void;
    onCancel(raise: Raise): void;
    onRaise(raise: Raise): Promise<string | null>;
    onExplain(anchor: Anchor, question: string): Promise<{answer: string} | {error: string}>;
    onClose(): void;
}

export function CodePanel({
    noteId,
    headSha,
    target,
    picked,
    writing,
    files,
    locked,
    raiseLabel,
    onPick,
    onWrite,
    onCancel,
    onRaise,
    onExplain,
    onClose,
}: CodePanelProps): JSX.Element {
    const {path, anchor} = target;
    const [zoom, setZoom] = useState<Zoom>(anchor ? 'lines' : 'hunk');
    const text = useFileText(noteId, headSha, path);
    const body = useRef<HTMLDivElement>(null);

    const file = files?.find((entry) => entry.path === path) ?? null;
    const diff = useMemo(() => (file ? reviewFileDiff(file) : null), [file]);
    const shown = useMemo((): FileDiff | null => {
        if (zoom === 'hunk') {
            if (!diff) return null;
            return anchor ? {...diff, hunks: hunksAt(diff, anchor)} : diff;
        }
        if (typeof text === 'string') return plainLines(path, text, zoom === 'lines' ? anchor : null);
        // The file could not be read: the lines may still be in the diff.
        return zoom === 'lines' && text === null && diff && anchor ? {...diff, hunks: hunksAt(diff, anchor)} : null;
    }, [zoom, diff, anchor, text, path]);
    const marks = useMemo(
        (): LineMarks => ({
            lines: picked,
            changedHunks: new Set(file?.changedSinceSeen),
            plain: zoom !== 'hunk' && typeof text === 'string',
        }),
        [picked, file, zoom, text],
    );
    useMarkedInView(body, `${zoom}:${shown !== null}`);

    const pick = (e: MouseEvent): void => {
        // A drag that selects text is not a pick.
        if (window.getSelection()?.toString()) return;
        const line = (e.target as Element).closest<HTMLElement>('[data-new-line]')?.dataset.newLine;
        if (line) onPick(pickLine(picked, Number(line), e.shiftKey));
    };
    const step = (e: KeyboardEvent): void => {
        if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.metaKey || e.ctrlKey || e.altKey || !shown) return;
        e.preventDefault();
        const by = e.key === 'ArrowDown' ? 1 : -1;
        const next = stepLine(shown, picked, by, e.shiftKey);
        onPick(next);
        const line = by === 1 ? next?.endLine : next?.startLine;
        body.current?.querySelector(`[data-new-line="${line}"]`)?.scrollIntoView({block: 'nearest'});
    };

    const zooms: {value: Zoom; label: string; off: string | null}[] = [
        ...(anchor ? [{value: 'lines' as const, label: 'Lines', off: null}] : []),
        {
            value: 'hunk',
            label: anchor ? 'Hunk' : 'Changes',
            off:
                anchor && files && (!diff || hunksAt(diff, anchor).length === 0)
                    ? 'This PR does not change these lines'
                    : null,
        },
        {value: 'file', label: 'Whole file', off: file?.status === 'removed' ? 'This PR removes the file' : null},
    ];
    const name = path.slice(path.lastIndexOf('/') + 1);

    return (
        <aside className="rs-panel" aria-label={`Code: ${name}`}>
            <header className="rs-panel-head">
                <div className="rs-panel-name">
                    <h2>{name}</h2>
                    <span title={path}>{path}</span>
                </div>
                {file && <LineCounts stats={file} />}
                <button type="button" className="land-toast-close" aria-label="Close the code (Esc)" onClick={onClose}>
                    ✕
                </button>
            </header>
            <div className="rs-panel-bar">
                <div className="sw-seg" role="group" aria-label="How much code">
                    {zooms.map(({value, label, off}) => (
                        <button
                            key={value}
                            type="button"
                            className="sw-seg-btn"
                            aria-pressed={zoom === value}
                            aria-disabled={off !== null}
                            title={off ?? undefined}
                            onClick={() => off === null && setZoom(value)}>
                            {label}
                        </button>
                    ))}
                </div>
            </div>
            <div
                ref={body}
                className={'rs-code' + (marks.plain ? ' is-plain' : '')}
                role="group"
                tabIndex={0}
                aria-label={`Lines of ${name}. Up and down arrow pick a line, with shift more of them`}
                aria-describedby="rs-panel-picked"
                onKeyDown={step}
                onMouseDown={(e) => {
                    if (!e.shiftKey) return;
                    // The browser would select the text up to here, and a selection is not a pick.
                    e.preventDefault();
                    window.getSelection()?.removeAllRanges();
                }}
                onClick={pick}>
                {shown && shown.hunks.length > 0 ? (
                    <DiffRows key={zoom} file={shown} mode="unified" eager marks={marks} />
                ) : (
                    <p className="rs-quiet">{emptyText(zoom, text, files, file)}</p>
                )}
            </div>
            <PanelFoot
                // A pick starts its box afresh.
                key={`${headSha} ${picked ? rangeLabel(picked) : ''}`}
                picked={picked && {path, startLine: picked.startLine, endLine: picked.endLine}}
                headSha={headSha}
                writing={writing}
                locked={locked}
                raiseLabel={raiseLabel}
                onWrite={onWrite}
                onCancel={onCancel}
                onRaise={onRaise}
                onExplain={onExplain}
            />
        </aside>
    );
}

function emptyText(
    zoom: Zoom,
    text: string | null | undefined,
    files: readonly ReviewFile[] | null,
    file: ReviewFile | null,
): string {
    if (zoom === 'hunk') {
        if (!files) return 'The changes could not be read from GitHub.';
        if (!file) return 'This PR does not change this file.';
        return file.patch === null
            ? 'GitHub shows no diff for this file: it is binary or too large.'
            : 'No changes here.';
    }
    if (text === undefined) return 'Reading the file…';
    return text === null ? 'The file could not be read.' : 'The file is empty.';
}

function PanelFoot({
    picked,
    headSha,
    writing,
    locked,
    raiseLabel,
    onWrite,
    onCancel,
    onRaise,
    onExplain,
}: {
    picked: Anchor | null;
    headSha: string;
    writing: Raise | null;
    locked: boolean;
    raiseLabel: string;
    onWrite(raise: Raise): void;
    onCancel(raise: Raise): void;
    onRaise(raise: Raise): Promise<string | null>;
    onExplain(anchor: Anchor, question: string): Promise<{answer: string} | {error: string}>;
}): JSX.Element {
    const [explaining, setExplaining] = useState(false);
    /** Raise it was pressed here, so its box takes the focus. */
    const [pressed, setPressed] = useState(false);
    const [raised, setRaised] = useState(false);
    if (!picked) {
        return (
            <footer className="rs-panel-foot rs-quiet">
                <span id="rs-panel-picked" role="status">
                    Click a line, or press ↓ in the code, to raise it or ask about it.
                </span>
            </footer>
        );
    }
    const lines = `${picked.startLine === picked.endLine ? 'Line' : 'Lines'} ${rangeLabel(picked)}`;
    return (
        <footer className="rs-panel-foot">
            <div className="rs-panel-picked">
                <span id="rs-panel-picked" role="status">
                    {lines} {raised ? 'raised' : ''}
                </span>
                <span className="rs-quiet">click or ↑ ↓, ⇧ for more</span>
                <button
                    type="button"
                    className="sw-btn sw-btn-small"
                    aria-disabled={locked || writing !== null}
                    aria-expanded={writing !== null}
                    onClick={() => {
                        if (locked || writing) return;
                        setPressed(true);
                        onWrite({id: crypto.randomUUID(), about: null, anchor: picked, body: '', headSha});
                    }}>
                    Raise it
                </button>
                <button
                    type="button"
                    className="sw-btn sw-btn-small"
                    aria-expanded={explaining}
                    onClick={() => setExplaining(!explaining)}>
                    Explain
                </button>
            </div>
            {writing && (
                <AskBox
                    key={writing.id}
                    kind="raise"
                    label={raiseLabel}
                    typed={{text: writing.body, set: (body) => onWrite({...writing, body})}}
                    focus={pressed}
                    onClose={() => onCancel(writing)}
                    onSend={async (body) => {
                        const refused = await onRaise({...writing, body});
                        if (refused === null) setRaised(true);
                        return refused === null ? null : {error: refused};
                    }}
                />
            )}
            {explaining && (
                <AskBox
                    kind="explain"
                    label="Ask Patricia about these lines"
                    onClose={() => setExplaining(false)}
                    onSend={(question) => onExplain(picked, question)}
                />
            )}
        </footer>
    );
}

/** The file at the story's head: undefined while it is read, null when it could not be. */
function useFileText(noteId: string, headSha: string, path: string): string | null | undefined {
    const [read, setRead] = useState<{key: string; text: string | null} | null>(null);
    const key = `${noteId} ${headSha} ${path}`;
    useEffect(() => {
        let gone = false;
        void reviewApi()
            .reviewFileText(noteId, path)
            .catch(() => null)
            .then((text) => {
                if (!gone) setRead({key, text: text ?? null});
            });
        return () => {
            gone = true;
        };
    }, [key, noteId, path]);
    return read?.key === key ? read.text : undefined;
}

/** Bring the first highlighted line into view when what is shown changes; a long file draws it a few frames in. */
function useMarkedInView(body: {readonly current: HTMLElement | null}, shown: string): void {
    useEffect(() => {
        let frame = 0;
        let tries = 0;
        const look = (): void => {
            const marked = body.current?.querySelector('.is-marked');
            if (marked) marked.scrollIntoView({block: 'center'});
            else if (++tries < 120) frame = requestAnimationFrame(look);
        };
        frame = requestAnimationFrame(look);
        return () => cancelAnimationFrame(frame);
    }, [body, shown]);
}
