/**
 * One thing to answer: a decision only the user can make, or a bug she found.
 * Agreed marks it settled, Raise it keeps what should change (editable, and
 * nothing is sent until Send or Post), Explain asks her privately.
 */
import {useState} from 'react';
import {InlineMarkdown} from '../grill/Markdown';
import {SEVERITY_WORDS, explainQuestion, raiseAbout, raiseDraft} from '../../../domain/workforce/review-view';
import {isAgreed} from '../../../domain/workforce/review-page';
import {AskBox} from './AskBox';
import {CodeRefs} from './CodeRefs';
import {agree, cancelRaise, explain, removeRaise, saveRaise, writeRaise} from './review-actions';
import type {JSX} from 'react';
import type {Raise, ReviewState} from '../../../domain/workforce/review-page';
import type {Decision, Finding} from '../../../domain/workforce/review-story';
import type {CodeOpener} from './CodeRefs';

export function StoryItem({
    noteId,
    headSha,
    item,
    state,
    writing,
    locked,
    raiseLabel,
    code,
    onRefused,
}: {
    noteId: string;
    headSha: string;
    item: Decision | Finding;
    state: ReviewState;
    /** The raise of it being written, on this head. */
    writing: Raise | null;
    locked: boolean;
    raiseLabel: string;
    code: CodeOpener;
    onRefused(why: string | null): void;
}): JSX.Element {
    const [explaining, setExplaining] = useState(false);
    /** Raise it was pressed here, so its box takes the focus. */
    const [pressed, setPressed] = useState(false);
    const [busy, setBusy] = useState(false);
    const finding = 'claim' in item ? item : null;
    const text = 'claim' in item ? item.claim : item.question;
    const anchors = 'claim' in item ? [item.anchor] : item.anchors;
    const agreed = isAgreed(state, headSha, item.id);
    const raise = raiseAbout(state, headSha, item.id);
    const off = locked || busy;

    const run = async (call: () => Promise<string | null>): Promise<void> => {
        if (off) return;
        setBusy(true);
        onRefused(await call());
        setBusy(false);
    };

    return (
        <article
            className={'rs-item' + (agreed ? ' is-agreed' : '') + (raise ? ' is-raised' : '')}
            aria-label={text}
            aria-busy={busy || undefined}>
            <h3>
                {finding && (
                    <span className={`rs-severity is-${finding.severity}`}>{SEVERITY_WORDS[finding.severity]}</span>
                )}
                <InlineMarkdown text={text} />
            </h3>
            {!finding && (item as Decision).why && (
                <p>
                    <InlineMarkdown text={(item as Decision).why} />
                </p>
            )}
            {finding?.fix && (
                <p>
                    <strong>Fix:</strong> <InlineMarkdown text={finding.fix} />
                </p>
            )}
            {finding?.checked && (
                <p className="rs-quiet">
                    A second agent checked: <InlineMarkdown text={finding.checked} />
                </p>
            )}
            <CodeRefs anchors={anchors} code={code} />
            {raise && !writing && (
                <div className="rs-raised">
                    <span>Raised, not sent yet</span>
                    <p>{raise.body}</p>
                </div>
            )}
            <div className="rs-buttons">
                <button
                    type="button"
                    className="sw-btn sw-btn-small rs-agree"
                    aria-pressed={agreed}
                    aria-disabled={off || raise !== null}
                    title={raise ? 'You raised it. Take that back first' : undefined}
                    onClick={() => raise === null && void run(() => agree(noteId, headSha, item.id, !agreed))}>
                    {agreed && '✓ '}Agreed
                </button>
                <button
                    type="button"
                    className="sw-btn sw-btn-small"
                    aria-expanded={writing !== null}
                    aria-disabled={off || writing !== null}
                    onClick={() => {
                        if (off || writing) return;
                        setPressed(true);
                        writeRaise(
                            noteId,
                            raise ?? {
                                id: crypto.randomUUID(),
                                about: item.id,
                                anchor: anchors[0] ?? null,
                                body: raiseDraft(item),
                                headSha,
                            },
                        );
                    }}>
                    {raise ? 'Edit' : 'Raise it'}
                </button>
                {raise && (
                    <button
                        type="button"
                        className="sw-btn sw-btn-small"
                        aria-disabled={off}
                        onClick={() => void run(() => removeRaise(noteId, raise.id))}>
                        Take it back
                    </button>
                )}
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
                    typed={{text: writing.body, set: (body) => writeRaise(noteId, {...writing, body})}}
                    focus={pressed}
                    onClose={() => cancelRaise(noteId, writing.id)}
                    onSend={async (body) => {
                        // Raised is no longer agreed.
                        const refused =
                            (await saveRaise(noteId, {...writing, body})) ??
                            (agreed ? await agree(noteId, headSha, item.id, false) : null);
                        return refused === null ? null : {error: refused};
                    }}
                />
            )}
            {explaining && (
                <AskBox
                    kind="explain"
                    label="Ask Patricia. Only you see the answer"
                    onClose={() => setExplaining(false)}
                    onSend={(typed) => explain(noteId, explainQuestion(text, typed), anchors[0] ?? null)}
                />
            )}
        </article>
    );
}
