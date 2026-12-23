/**
 * What the board's two views share: the list on the left with the chosen
 * item marked, who made the open one with the way to their desk, and which
 * item is open as the list changes under it.
 */
import {useEffect, useRef} from 'react';
import {keptChoice} from '../../../domain/workforce/board';
import {jobSpec} from '../../../domain/workforce/catalogue';
import {PatchFigure} from '../office/PatchFigure';
import {openDesk} from './desk-actions';
import type {JSX, ReactNode, RefObject} from 'react';
import type {JobId} from '../../../domain/workforce/catalogue';

/**
 * The open item: the one stored while it is listed, else its neighbour once
 * it was answered. The page takes the focus back when the button that had it
 * went away with the item, so the keys go on working.
 */
export function useOpenItem(
    ids: readonly string[],
    stored: string | null,
    store: (id: string | null) => void,
    root: RefObject<HTMLDivElement | null>,
): string | null {
    const before = useRef(ids);
    const open = keptChoice(before.current, ids, stored);
    useEffect(() => {
        before.current = ids;
        if (open !== stored) store(open);
    });
    useEffect(() => {
        if (document.activeElement === document.body) root.current?.focus({preventScroll: true});
        if (!open) return;
        root.current?.querySelector(`[data-row-id="${CSS.escape(open)}"]`)?.scrollIntoView({block: 'nearest'});
    }, [open, root]);
    return open;
}

export function BoardRow({
    id,
    current,
    figure,
    meta,
    pill,
    title,
    line,
    onOpen,
}: {
    id: string;
    current: boolean;
    /** Whose it is, when no heading above says so. */
    figure?: JobId;
    meta: string;
    pill?: ReactNode;
    title: string;
    line: string;
    onOpen(id: string): void;
}): JSX.Element {
    return (
        <button
            type="button"
            className={'wb-item' + (figure ? ' has-figure' : '')}
            data-row-id={id}
            aria-current={current || undefined}
            onClick={() => onOpen(id)}>
            {figure && <PatchFigure kind={figure} size={32} shadow={false} />}
            <span className="wb-item-text">
                <span className="wb-item-meta">
                    <span>{meta}</span>
                    {pill}
                </span>
                <span className="wb-item-title">{title}</span>
                {line && <span className="wb-item-line">{line}</span>}
            </span>
        </button>
    );
}

/** Who made it, over the open item, and the way to their desk. */
export function MadeBy({worker, when, children}: {worker: JobId; when: string; children?: ReactNode}): JSX.Element {
    const spec = jobSpec(worker);
    return (
        <header className="wb-note-who">
            <PatchFigure kind={worker} size={36} shadow={false} />
            <span className="wb-note-name">
                <span>{spec.name}</span>
                <span>
                    {spec.title}, {when}
                </span>
            </span>
            {children}
            <button type="button" className="sw-btn is-ghost" onClick={() => openDesk(worker, 'board')}>
                Go to {spec.name}’s desk
            </button>
        </header>
    );
}
