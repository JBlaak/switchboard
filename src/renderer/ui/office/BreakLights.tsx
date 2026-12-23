/**
 * The office on a break (#572): the lights go down except the Merge
 * manager's lamp, whose desk keeps merging, and the board carries an "On a
 * break" sign. The lights stop at the room's edge, so the app's background
 * around it stays as it is. Nothing here moves.
 */
import {LAMP_SPOT, ROOM_OUTLINE} from '../../../domain/office/scene';
import type {JSX} from 'react';
import type {OfficeBreak} from '../../../domain/office/model';

/** The sign's second line: why, or till when. */
export function breakReasonLine(pause: OfficeBreak): string {
    if (pause.reason === 'battery') return 'on battery';
    if (pause.until !== null) {
        const until = new Date(pause.until);
        return `till ${String(until.getHours()).padStart(2, '0')}:${String(until.getMinutes()).padStart(2, '0')}`;
    }
    return 'by hand';
}

/** The board tag's line during a break. */
export function breakTagLine(pause: OfficeBreak): string {
    if (pause.reason === 'battery') return 'On battery · back when plugged in';
    const reason = breakReasonLine(pause);
    return reason.charAt(0).toUpperCase() + reason.slice(1);
}

export function BreakLights(): JSX.Element {
    const {x, y} = LAMP_SPOT;
    const clipPath = `polygon(${ROOM_OUTLINE})`;
    return (
        <>
            <div
                className="office-dim"
                style={{
                    clipPath,
                    background: `radial-gradient(circle at ${x}px ${y}px, rgba(12,16,38,0) 0, rgba(12,16,38,0) 46px, rgba(12,16,38,.52) 150px, rgba(10,14,34,.62) 100%)`,
                }}
            />
            <div
                className="office-dim is-lamp"
                style={{clipPath, background: `radial-gradient(circle at ${x}px ${y}px, rgba(255,196,110,.38) 0, rgba(255,196,110,0) 110px)`}}
            />
            <div
                className="office-dim is-dusk"
                style={{clipPath, background: 'radial-gradient(ellipse 300px 140px at 900px 140px, rgba(255,170,120,.12), transparent 70%)'}}
            />
            <span className="office-screen is-break" />
        </>
    );
}

export function BreakSign({pause}: {pause: OfficeBreak}): JSX.Element {
    return (
        <span className="office-break-sign" data-testid="office-break-sign">
            <span className="office-break-sign-title">On a break</span>
            <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
            >
                {pause.reason === 'battery' ? (
                    <>
                        <rect x="2" y="7" width="16" height="10" rx="2" />
                        <path d="M22 11v2" />
                        <path d="M6 11v2" />
                    </>
                ) : (
                    <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
                )}
            </svg>
            <span className="office-break-sign-line">{breakReasonLine(pause)}</span>
        </span>
    );
}
