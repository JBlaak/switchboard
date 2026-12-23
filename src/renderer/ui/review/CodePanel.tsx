/**
 * The code beside the story. Clicking a reference opens it on just those
 * lines, highlighted; **Hunk** shows what the PR did around them, and
 * **Whole file** the file at the story's head with the lines in view. A file
 * opened from All changed files starts on its hunks.
 *
 * A click on a line picks it (⇧ click up to there), and the foot raises or
 * asks about the picked lines.
 */
import {useEffect, useMemo, useRef, useState} from 'react';
import {DiffRows} from '../session-work/DiffRows';
import {LineCounts} from '../session-work/LineCounts';
import {hunksAt, pickLine, plainLines, rangeLabel, reviewFileDiff} from '../../../domain/workforce/review-code';
import {reviewApi} from './review-api';
import {AskBox} from './AskBox';
import type {JSX, MouseEvent} from 'react';
import type {LineMarks} from '../session-work/DiffRows';
import type {FileDiff} from '../../../domain/session-work/model';
import type {LineRange} from '../../../domain/workforce/review-code';
import type {ReviewFile} from '../../../domain/workforce/review-page';
import type {Anchor} from '../../../domain/workforce/review-story';
import type {CodeTarget} from '../../../domain/workforce/review-view';

type Zoom = 'lines' | 'hunk' | 'file';

export interface CodePanelProps {
    noteId: string;
    /** The story's head, so a new story reads the file again. */
    headSha: string;
    target: CodeTarget;
    /** The PR's files; null when GitHub could not be read or has not answered. */
    files: readonly ReviewFile[] | null;
    /** Nothing can be raised now (an act waits, or the page is not read yet). */
    locked: boolean;
    raiseLabel: string;
    onRaise(anchor: Anchor, body: string): Promise<string | null>;
    onExplain(anchor: Anchor, question: string): Promise<{answer: string} | {error: string}>;
    onClose(): void;
}

export function CodePanel({
    noteId,
    headSha,
    target,
    files,
    locked,
    raiseLabel,
    onRaise,
    onExplain,
    onClose,
}: CodePanelProps): JSX.Element {
    const {path, anchor} = target;
    const [zoom, setZoom] = useState<Zoom>(anchor ? 'lines' : 'hunk');
    const [picked, setPicked] = useState<LineRange | null>(anchor);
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
        if (line) setPicked((was) => pickLine(was, Number(line), e.shiftKey));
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
            <div ref={body} className={'rs-code' + (marks.plain ? ' is-plain' : '')} onClick={pick}>
                {shown && shown.hunks.length > 0 ? (
                    <DiffRows key={zoom} file={shown} mode="unified" eager marks={marks} />
                ) : (
                    <p className="rs-quiet">{emptyText(zoom, text, files, file)}</p>
                )}
            </div>
            <PanelFoot
                // A pick starts its box afresh.
                key={picked ? rangeLabel(picked) : ''}
                picked={picked && {path, ...picked}}
                locked={locked}
                raiseLabel={raiseLabel}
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
    locked,
    raiseLabel,
    onRaise,
    onExplain,
}: {
    picked: Anchor | null;
    locked: boolean;
    raiseLabel: string;
    onRaise(anchor: Anchor, body: string): Promise<string | null>;
    onExplain(anchor: Anchor, question: string): Promise<{answer: string} | {error: string}>;
}): JSX.Element {
    const [box, setBox] = useState<'raise' | 'explain' | null>(null);
    const [raised, setRaised] = useState(false);
    if (!picked) {
        return <footer className="rs-panel-foot rs-quiet">Click a line to raise it or ask about it.</footer>;
    }
    const lines = `${picked.startLine === picked.endLine ? 'Line' : 'Lines'} ${rangeLabel(picked)}`;
    return (
        <footer className="rs-panel-foot">
            <div className="rs-panel-picked">
                <span>
                    {lines} {raised ? 'raised' : ''}
                </span>
                <span className="rs-quiet">click a line, ⇧ click for more</span>
                <button
                    type="button"
                    className="sw-btn sw-btn-small"
                    aria-disabled={locked}
                    aria-expanded={box === 'raise'}
                    onClick={() => !locked && setBox(box === 'raise' ? null : 'raise')}>
                    Raise it
                </button>
                <button
                    type="button"
                    className="sw-btn sw-btn-small"
                    aria-expanded={box === 'explain'}
                    onClick={() => setBox(box === 'explain' ? null : 'explain')}>
                    Explain
                </button>
            </div>
            {box === 'raise' && (
                <AskBox
                    kind="raise"
                    label={raiseLabel}
                    initial=""
                    onClose={() => setBox(null)}
                    onSend={async (body) => {
                        const refused = await onRaise(picked, body);
                        if (refused === null) {
                            setRaised(true);
                            setBox(null);
                        }
                        return refused === null ? null : {error: refused};
                    }}
                />
            )}
            {box === 'explain' && (
                <AskBox
                    kind="explain"
                    label="Ask Patricia about these lines"
                    initial=""
                    onClose={() => setBox(null)}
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
