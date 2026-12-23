/**
 * The review acts at the foot of the main area, whatever page is on it: each
 * waits `REVIEW_UNDO_MS` under its Undo and then goes to main, and after that
 * a line says it went through, or why it did not. The time waits while the
 * pointer is over the toast, as every Undo's does here.
 */
import {useEffect, useRef, useState} from 'react';
import {REVIEW_UNDO_MS} from '../../../domain/workforce/review-page';
import {useStore} from '../use-store';
import {closeNotice, openReview, sendAct, undoAct} from './review-actions';
import {openNotes} from '../../../domain/workforce/view';
import type {JSX} from 'react';
import type {PendingAct, ReviewNotice} from '../../state/review-slice';

const NOTICE_MS = 6000;

export function ReviewToasts(): JSX.Element {
    const acts = useStore((state) => state.review.acts);
    const notices = useStore((state) => state.review.notices);
    return (
        <>
            {notices.map((notice) => (
                <NoticeToast key={notice.id} notice={notice} />
            ))}
            {acts.map((act) => (
                <ActToast key={act.id} act={act} />
            ))}
        </>
    );
}

function ActToast({act}: {act: PendingAct}): JSX.Element {
    const [hovered, setHovered] = useState(false);
    const host = useRef<HTMLDivElement>(null);
    const waiting = act.phase === 'waiting';

    useEffect(() => {
        if (!waiting || hovered) return;
        const timer = setTimeout(() => void sendAct(act.id, host.current), REVIEW_UNDO_MS);
        return () => clearTimeout(timer);
    }, [act.id, waiting, hovered]);

    return (
        <div
            ref={host}
            className="land-toast rs-toast"
            role="status"
            data-testid="review-act"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}>
            <span className="land-toast-text">{act.text}…</span>
            {waiting && (
                <button type="button" className="sw-btn land-toast-btn" onClick={() => undoAct(act.id)}>
                    Undo <kbd className="st-offer-kbd">⌘Z</kbd>
                </button>
            )}
            {waiting && (
                <span
                    className={'rs-toast-time' + (hovered ? ' is-held' : '')}
                    style={{animationDuration: `${REVIEW_UNDO_MS}ms`}}
                    aria-hidden="true"
                />
            )}
        </div>
    );
}

/** Went through: gone by itself. Did not: stays until it is put away, and opens the PR again. */
function NoticeToast({notice}: {notice: ReviewNotice}): JSX.Element {
    const failed = notice.tone === 'failed';
    const waiting = useStore((state) => openNotes(state.workforce.view).some((note) => note.id === notice.noteId));

    useEffect(() => {
        if (failed) return;
        const timer = setTimeout(() => closeNotice(notice.id), NOTICE_MS);
        return () => clearTimeout(timer);
    }, [notice.id, failed]);

    return (
        <div
            className={'land-toast' + (failed ? ' is-failed' : '')}
            role={failed ? 'alert' : 'status'}
            data-testid="review-notice">
            <span className="land-toast-text">{notice.text}</span>
            {failed && waiting && (
                <button
                    type="button"
                    className="sw-btn land-toast-btn"
                    onClick={() => {
                        closeNotice(notice.id);
                        openReview(notice.noteId);
                    }}>
                    Open it
                </button>
            )}
            <button
                type="button"
                className="land-toast-close"
                aria-label="Dismiss"
                onClick={() => closeNotice(notice.id)}>
                ✕
            </button>
        </div>
    );
}
