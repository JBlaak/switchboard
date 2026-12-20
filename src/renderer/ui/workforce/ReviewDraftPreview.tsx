/**
 * Patricia's drafted review on her note (#575): the verdict, the summary as
 * Markdown, and each inline comment under its file and line. Exactly what
 * Post review sends.
 */
import {BlockMarkdown} from '../grill/Markdown';
import {verdictLabel} from '../../../domain/workforce/reviewer';
import type {JSX} from 'react';
import type {ReviewDraft} from '../../../domain/workforce/reviewer';

export function ReviewDraftPreview({draft}: {draft: ReviewDraft}): JSX.Element {
    return (
        <section className="wb-review" aria-label="Drafted review">
            <div className="wb-review-head">
                <span className={'wb-pill' + (draft.verdict === 'REQUEST_CHANGES' ? ' is-changes' : '')}>
                    {verdictLabel(draft.verdict)}
                </span>
                <a
                    className="wb-review-pr"
                    href={draft.url}
                    onClick={(e) => {
                        e.preventDefault();
                        void window.api.openExternal(draft.url);
                    }}>
                    {draft.repository}#{draft.number}
                </a>
            </div>
            {draft.summary && <BlockMarkdown className="wb-review-summary" text={draft.summary} />}
            {draft.comments.length > 0 && (
                <ol className="wb-review-comments">
                    {draft.comments.map((comment, i) => (
                        <li key={i} className="wb-review-comment">
                            <code className="wb-review-where">
                                {comment.path}:{comment.line}
                                {comment.side === 'LEFT' ? ' (old)' : ''}
                            </code>
                            <BlockMarkdown className="wb-review-body" text={comment.body} />
                        </li>
                    ))}
                </ol>
            )}
        </section>
    );
}
