/** The vacation's suitcase, on the board's button and the sidebar line. */
import type {JSX} from 'react';

export function SuitcaseIcon(): JSX.Element {
    return (
        <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true">
            <rect x="3" y="8" width="18" height="12" rx="2" />
            <path d="M9 8V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3M8 8v12M16 8v12" />
        </svg>
    );
}
