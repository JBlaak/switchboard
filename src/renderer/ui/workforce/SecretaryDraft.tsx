/**
 * Patsy's draft on a note (#577): what Yes sends for an invite (the answer
 * and her note to the organizer), or the prep note to read before a meeting.
 * Nothing for drafts that are not hers.
 */
import {secretaryDraft} from '../../../domain/workforce/secretary';
import type {JSX} from 'react';

const ANSWER = {accepted: 'Accept', declined: 'Decline', tentative: 'Maybe'} as const;

export function SecretaryDraft({draft}: {draft: unknown}): JSX.Element | null {
    const parsed = secretaryDraft(draft);
    if (!parsed) return null;
    if (parsed.kind === 'prep') {
        return (
            <div className="wb-draft" aria-label="Prep note">
                <p className="wb-draft-text">{parsed.prep}</p>
            </div>
        );
    }
    return (
        <div className="wb-draft" aria-label="Response">
            <span className={`wb-draft-answer is-${parsed.response}`}>{ANSWER[parsed.response]}</span>
            {parsed.note ? (
                <p className="wb-draft-text">{parsed.note}</p>
            ) : (
                <p className="wb-draft-text is-empty">No note to the organizer</p>
            )}
        </div>
    );
}
