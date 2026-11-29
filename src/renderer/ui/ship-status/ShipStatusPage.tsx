/**
 * A project's Ship status: the route `project → ship`. Every piece of the
 * project's work on one ladder, from an idea to running in production, as a
 * matrix: a row per feature and a column per rung, a dot per piece on its
 * rung and a thin rail from the slowest piece to the furthest. A feature
 * unfolds (→, or its caret) into its pieces, each a full track across the
 * rungs. The last column says where the row is now, in red when it is
 * stopped.
 *
 * The switch lists Features, every issue (Issues) or every piece with a pull
 * request (Pull requests); Hide shipped leaves out what shipped more than two
 * weeks ago. Main works everything out (`domain/ship`); the page only groups
 * and draws (`ship-rows`).
 *
 * Keys while the page has focus: ↑/↓ the cursor, → unfold, ← fold or up to
 * the feature, ↵ the row on GitHub, 1/2/3 the switch, Esc or ⌘[ back to the
 * project's overview.
 */
import {useEffect, useLayoutEffect, useMemo, useRef} from 'react';
import type {CSSProperties, JSX, KeyboardEvent} from 'react';
import {useStore} from '../use-store';
import {projectLabel} from '../../features/sessions/project-label';
import {Freshness} from '../shared/Freshness';
import {backToProject} from '../project-page/actions';
import type {MarkState, Rung, ShipMode, ShipStatus, ShipStatusAnswer} from '../../../domain/ship/model';
import {
    dotMark,
    foldTarget,
    hiddenCount,
    matrixColumns,
    movedCursor,
    rungTone,
    shipRows,
    unfoldTarget,
} from './ship-rows';
import type {ShipDot, ShipFeatureRow, ShipPieceRow, ShipRow} from './ship-rows';
import {chooseShipMode, foldShipFeature, moveShipCursor, openShipLink, toggleHideShipped} from './actions';

const MODES: readonly {mode: ShipMode; label: string}[] = [
    {mode: 'features', label: 'Features'},
    {mode: 'issues', label: 'Issues'},
    {mode: 'pull-requests', label: 'Pull requests'},
];

/** The one line that stands in for the matrix when main has no status to give. */
export function notOkMessage(reason: Extract<ShipStatusAnswer, {ok: false}>['reason']): string {
    switch (reason) {
        case 'no-repository':
            return 'This project has no GitHub repository, so there is nothing to ship.';
        case 'remote':
            return 'Ship status is only for projects on this Mac.';
        case 'no-gh':
            return 'Ship status reads GitHub through gh, which is not installed.';
        case 'signed-out':
            return 'gh is signed out. Run gh auth login, then come back.';
        case 'unreachable':
            return 'Couldn’t reach GitHub. Trying again in a minute.';
    }
}

export function ShipStatusPage({projectPath}: {projectPath: string}): JSX.Element {
    const ship = useStore((state) => (state.shipStatus.projectPath === projectPath ? state.shipStatus : null));
    const now = useStore((state) => state.sessionList.now) || Date.now();
    const root = useRef<HTMLDivElement>(null);
    const name = projectLabel(projectPath);

    // Into the page as it opens, so the keys reach it without a click.
    useLayoutEffect(() => {
        root.current?.focus({preventScroll: true});
    }, [projectPath]);

    const answer = ship?.answer ?? null;
    const status = answer?.ok ? answer.status : null;
    const mode = ship?.mode ?? 'features';
    const hideShipped = ship?.hideShipped ?? true;
    const unfolded = ship?.unfolded;
    const cursor = ship?.cursor ?? null;

    const rows = useMemo(
        () => (status ? shipRows(status, {mode, hideShipped, unfolded: unfolded ?? [], now}) : []),
        [status, mode, hideShipped, unfolded, now],
    );
    const hidden = useMemo(
        () => (status && hideShipped ? hiddenCount(status, mode, now) : 0),
        [status, mode, hideShipped, now],
    );

    // The cursor's row kept in view as it moves: up and down only, so a matrix
    // wider than the page never jumps sideways.
    useEffect(() => {
        if (!cursor) return;
        const row = [...(root.current?.querySelectorAll<HTMLElement>('[data-row-id]') ?? [])].find(
            (el) => el.dataset.rowId === cursor,
        );
        const body = row?.closest<HTMLElement>('.ship-body');
        if (!row || !body) return;
        const rowBox = row.getBoundingClientRect();
        const bodyBox = body.getBoundingClientRect();
        // The sticky headings cover the top of the scroll area.
        const head = body.querySelector<HTMLElement>('.ship-head')?.offsetHeight ?? 0;
        if (rowBox.top < bodyBox.top + head) body.scrollTop -= bodyBox.top + head - rowBox.top;
        else if (rowBox.bottom > bodyBox.bottom) body.scrollTop += rowBox.bottom - bodyBox.bottom;
    }, [cursor]);

    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
        if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'BracketLeft') {
            e.preventDefault();
            backToProject();
            return;
        }
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        const target = e.target as HTMLElement;
        if (target.matches('input, textarea, select, [contenteditable="true"]')) return;
        switch (e.key) {
            case 'Escape':
                e.preventDefault();
                backToProject();
                return;
            case 'ArrowDown':
            case 'ArrowUp':
                e.preventDefault();
                moveShipCursor(movedCursor(rows, cursor, e.key === 'ArrowDown' ? 1 : -1));
                return;
            case 'ArrowRight': {
                const feature = unfoldTarget(rows, cursor);
                if (!feature) return;
                e.preventDefault();
                foldShipFeature(feature, true);
                return;
            }
            case 'ArrowLeft': {
                const step = foldTarget(rows, cursor);
                if (!step) return;
                e.preventDefault();
                if ('fold' in step) foldShipFeature(step.fold, false);
                else moveShipCursor(step.cursor);
                return;
            }
            case 'Enter': {
                // A focused button answers Enter itself.
                if (target.matches('button')) return;
                const row = rows.find((r) => r.id === cursor);
                if (!row) return;
                e.preventDefault();
                openShipLink(row.link);
                return;
            }
            case '1':
            case '2':
            case '3':
                e.preventDefault();
                chooseShipMode(MODES[Number(e.key) - 1].mode);
                return;
        }
    };

    return (
        <div
            ref={root}
            className="sw-page ship-page"
            tabIndex={-1}
            role="region"
            aria-label={'Ship status of ' + name}
            onKeyDown={onKeyDown}>
            <header className="sw-header pp-crumbs-header ship-header">
                <nav className="pp-crumbs" aria-label="Breadcrumb">
                    <button
                        type="button"
                        className="pp-crumb"
                        onClick={backToProject}
                        aria-label={'Back to ' + name + ' (Esc)'}>
                        <svg
                            width="13"
                            height="13"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.4"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true">
                            <path d="m15 6-6 6 6 6" />
                        </svg>
                        {name}
                    </button>
                    <span className="pp-crumb-sep" aria-hidden="true">
                        /
                    </span>
                    <span className="pp-crumb-here" aria-current="page">
                        Ship status
                    </span>
                    <kbd className="sw-kbd">esc</kbd>
                </nav>
                <div className="ship-title-row">
                    <h1 className="sw-title ship-title">Ship status · {name}</h1>
                    <Freshness
                        fetchedAt={answer?.ok ? answer.fetchedAt : null}
                        refreshing={ship?.loading ?? false}
                        failed={(ship?.failed ?? false) || (answer?.ok === true && answer.stale)}
                    />
                </div>
                <div className="ship-controls">
                    <div className="sw-seg ship-seg" role="group" aria-label="Rows (1, 2, 3)">
                        {MODES.map((option, index) => (
                            <button
                                key={option.mode}
                                type="button"
                                className="sw-seg-btn"
                                aria-pressed={mode === option.mode}
                                title={option.label + ' (' + (index + 1) + ')'}
                                onClick={() => chooseShipMode(option.mode)}>
                                {option.label}
                            </button>
                        ))}
                    </div>
                    <button
                        type="button"
                        className={'sw-btn ship-hide' + (hideShipped ? ' is-on' : '')}
                        aria-pressed={hideShipped}
                        title="Leave out what shipped more than two weeks ago"
                        onClick={toggleHideShipped}>
                        Hide shipped
                        {hidden > 0 && <span className="ship-hidden-count">{hidden}</span>}
                    </button>
                </div>
            </header>
            <div className="ship-body">
                {answer && !answer.ok ? (
                    <p className="ship-message" role="status">
                        {notOkMessage(answer.reason)}
                    </p>
                ) : !status ? (
                    <p className="ship-message" role="status">
                        {ship?.failed
                            ? 'Couldn’t ask for the ship status. Trying again in a minute.'
                            : 'Reading the ship status…'}
                    </p>
                ) : (
                    <ShipMatrix status={status} rows={rows} cursor={cursor} hidden={hidden} />
                )}
            </div>
            <footer className="tk-keys ship-keys" aria-hidden="true">
                <span>
                    <kbd className="sw-kbd">↑</kbd>
                    <kbd className="sw-kbd">↓</kbd> move
                </span>
                <span>
                    <kbd className="sw-kbd">→</kbd>
                    <kbd className="sw-kbd">←</kbd> unfold, fold
                </span>
                <span>
                    <kbd className="sw-kbd">↵</kbd> open on GitHub
                </span>
                <span>
                    <kbd className="sw-kbd">1</kbd>
                    <kbd className="sw-kbd">2</kbd>
                    <kbd className="sw-kbd">3</kbd> switch
                </span>
                <span>
                    <kbd className="sw-kbd">esc</kbd> back
                </span>
            </footer>
        </div>
    );
}

/** The matrix: the rung headings, then the rows. */
export function ShipMatrix({
    status,
    rows,
    cursor,
    hidden,
}: {
    status: ShipStatus;
    rows: readonly ShipRow[];
    cursor: string | null;
    hidden: number;
}): JSX.Element {
    const {ladder} = status;
    const columns = {
        '--ship-columns': matrixColumns(ladder.length),
    } as CSSProperties;
    return (
        <div className="ship-matrix" style={columns} data-testid="ship-matrix">
            <div className="ship-row ship-head" aria-hidden="true">
                <span className="ship-head-title" />
                {ladder.map((rung, index) => (
                    <span key={index} className={'ship-head-rung tone-' + rungTone(ladder, index)} title={rung.label}>
                        {rung.label}
                    </span>
                ))}
                <span className="ship-head-now">Now</span>
            </div>
            {rows.length === 0 ? (
                <p className="ship-message">
                    {hidden > 0
                        ? `Nothing in flight. ${hidden} shipped ${hidden === 1 ? 'row is' : 'rows are'} hidden.`
                        : 'Nothing in flight.'}
                </p>
            ) : (
                <ul className="ship-rows" aria-label="Ship status">
                    {rows.map((row) => (
                        <ShipRowView key={row.id} row={row} ladder={ladder} cursor={cursor === row.id} />
                    ))}
                </ul>
            )}
        </div>
    );
}

function ShipRowView({row, ladder, cursor}: {row: ShipRow; ladder: readonly Rung[]; cursor: boolean}): JSX.Element {
    const nested = row.kind === 'piece' && row.parent !== null;
    return (
        <li
            className={
                'ship-row is-' +
                row.kind +
                (nested ? ' is-nested' : '') +
                (row.state === 'stopped' ? ' is-stopped' : '') +
                (row.state === 'done' ? ' is-done' : '') +
                (cursor ? ' is-cursor' : '')
            }
            data-row-id={row.id}
            data-testid="ship-row"
            onClick={() => moveShipCursor(row.id)}>
            <span className="ship-cell-title">
                {row.kind === 'feature' && row.foldable ? (
                    <button
                        type="button"
                        className={'ship-caret' + (row.unfolded ? ' is-open' : '')}
                        aria-expanded={row.unfolded}
                        aria-label={(row.unfolded ? 'Fold ' : 'Unfold ') + row.title}
                        onClick={() => foldShipFeature(row.id, !row.unfolded)}>
                        <svg
                            width="12"
                            height="12"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true">
                            <path d="m9 6 6 6-6 6" />
                        </svg>
                    </button>
                ) : (
                    <span className="ship-caret-space" />
                )}
                <button
                    type="button"
                    className="ship-title-btn"
                    title={row.title + ' · open #' + row.number + ' on GitHub'}
                    onClick={() => openShipLink(row.link)}>
                    <span className="ship-number">#{row.number}</span>
                    <span className="ship-title-text">{row.title}</span>
                </button>
            </span>
            {row.kind === 'feature' ? (
                <FeatureTrack row={row} ladder={ladder} />
            ) : (
                <PieceTrack row={row} ladder={ladder} />
            )}
            <span className={'ship-now' + (row.state === 'stopped' ? ' is-stopped' : '')}>{row.now}</span>
        </li>
    );
}

/** The centre of rung `index`, across the track. */
function at(index: number, rungs: number): string {
    return ((index + 0.5) / rungs) * 100 + '%';
}

function where(ladder: readonly Rung[], index: number, state: string): string {
    const rung = ladder[index]?.label ?? '';
    return state === 'stopped' ? 'Stopped at ' + rung : state === 'done' ? 'Done' : 'At ' + rung;
}

/** A feature: its pieces as dots on their rungs, and the rail from the slowest to the furthest. */
function FeatureTrack({row, ladder}: {row: ShipFeatureRow; ladder: readonly Rung[]}): JSX.Element {
    const rungs = ladder.length;
    const clusters = new Map<number, ShipDot[]>();
    for (const dot of row.dots) clusters.set(dot.rung, [...(clusters.get(dot.rung) ?? []), dot]);
    const slowest = Math.min(...row.dots.map((dot) => dot.rung));
    return (
        <span className="ship-track" role="img" aria-label={where(ladder, slowest, row.state)}>
            {row.rail && (
                <span
                    className="ship-rail"
                    style={{left: at(row.rail.from, rungs), width: ((row.rail.to - row.rail.from) / rungs) * 100 + '%'}}
                />
            )}
            {[...clusters].map(([rung, dots]) => {
                const shown = [...dots].sort((a, b) => order(a.state) - order(b.state)).slice(0, 3);
                return (
                    <span key={rung} className="ship-cluster" style={{left: at(rung, rungs)}}>
                        {shown.map((dot, index) => (
                            <span
                                key={index}
                                className={'ship-mark tone-' + rungTone(ladder, rung) + ' is-' + dotMark(dot.state)}
                            />
                        ))}
                        {dots.length > 3 && <span className="ship-more">+{dots.length - 3}</span>}
                    </span>
                );
            })}
        </span>
    );
}

function order(state: ShipDot['state']): number {
    return state === 'stopped' ? 0 : 1;
}

/** A piece: a mark on every rung, a rail behind the ones it has done. */
function PieceTrack({row, ladder}: {row: ShipPieceRow; ladder: readonly Rung[]}): JSX.Element {
    const rungs = ladder.length;
    return (
        <span className="ship-track is-full" role="img" aria-label={where(ladder, row.at, row.state)}>
            {row.marks.map((mark, index) =>
                mark === 'done' && index + 1 < rungs && row.marks[index + 1] !== 'todo' ? (
                    <span
                        key={'rail' + index}
                        className={'ship-rail is-done tone-' + rungTone(ladder, index)}
                        style={{left: at(index, rungs), width: 100 / rungs + '%'}}
                    />
                ) : null,
            )}
            {row.marks.map((mark, index) => (
                <span
                    key={index}
                    className={'ship-cluster'}
                    style={{left: at(index, rungs)}}
                    title={ladder[index]?.label + ': ' + markWord(mark)}>
                    <span className={'ship-mark tone-' + rungTone(ladder, index) + ' is-' + mark} />
                </span>
            ))}
        </span>
    );
}

function markWord(mark: MarkState): string {
    switch (mark) {
        case 'done':
            return 'done';
        case 'now':
            return 'now';
        case 'stopped':
            return 'stopped';
        case 'todo':
            return 'not yet';
    }
}
