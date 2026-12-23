/**
 * The sidebar Workforce line (#573): one line under the shelves, only once
 * the office is shown (ground rule 2). An office icon, "Workforce" and the
 * number of notes for you; during a break a moon and "On a break · on
 * battery" or "On a break · until 08:00" under it, on vacation a suitcase. Clicked, it opens the
 * board.
 *
 * Rendered into `#sidebar-workforce`.
 */
import {breakLine} from '../../../domain/workforce/board';
import {shallowEqual} from '../../state/store';
import {useStore} from '../use-store';
import {openBoard} from './board-actions';
import {MoonIcon} from './MoonIcon';
import {SuitcaseIcon} from './SuitcaseIcon';
import type {JSX} from 'react';
import type {BreakState} from '../../../domain/workforce/break';

export function WorkforceLine(): JSX.Element | null {
    const {shown, count, pause, onBoard} = useStore(
        (state) => ({
            shown: state.workforce.view.officeShown,
            count: state.workforce.view.notesCount,
            pause: state.workforce.view.break,
            onBoard: state.mainArea.route.kind === 'board',
        }),
        shallowEqual,
    );
    if (!shown) return null;
    return <WorkforceLineView count={count} pause={pause} current={onBoard} onOpen={openBoard} />;
}

export function WorkforceLineView({
    count,
    pause,
    current,
    onOpen,
}: {
    count: number;
    pause: BreakState;
    current: boolean;
    onOpen(): void;
}): JSX.Element {
    const sub = breakLine(pause);
    const label = ['Workforce', count ? `${count} for you` : null, sub].filter(Boolean).join(', ');
    return (
        <button
            type="button"
            className={'workforce-line' + (current ? ' is-current' : '')}
            data-testid="workforce-line"
            aria-label={label}
            onClick={onOpen}>
            <span className="workforce-line-icon" aria-hidden="true">
                {pause.reason === 'vacation' ? <SuitcaseIcon /> : pause.on ? <MoonIcon /> : <OfficeIcon />}
            </span>
            <span className="workforce-line-text">
                <span className="workforce-line-label">Workforce</span>
                {sub && <span className="workforce-line-sub">{sub}</span>}
            </span>
            {count > 0 && <span className="workforce-line-count">{count}</span>}
        </button>
    );
}

/** A little whiteboard on its stand. */
function OfficeIcon(): JSX.Element {
    return (
        <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="12" rx="1.5" />
            <path d="M8 20l2-4M16 20l-2-4M7 9h5M7 12h8" />
        </svg>
    );
}
