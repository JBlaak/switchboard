/**
 * The small box of Raise it and Explain. A raise starts from what she wrote
 * and is kept as the user leaves it; Explain takes a question or nothing at
 * all, and shows her answer in the box. ⌘⏎ sends, ⏎ is a new line in a raise.
 *
 * What is typed in a raise belongs to the caller (`raise`), who keeps it when
 * the box goes off the page.
 */
import {useState} from 'react';
import {BlockMarkdown} from '../grill/Markdown';
import type {JSX} from 'react';

export function AskBox({
    kind,
    label,
    typed = null,
    focus = true,
    onSend,
    onClose,
}: {
    kind: 'raise' | 'explain';
    label: string;
    /** The raise's text, kept outside; an Explain keeps its own. */
    typed?: {readonly text: string; set(text: string): void} | null;
    /** False for a box that was open already: coming back to the page leaves its keys alone. */
    focus?: boolean;
    /** Null when it is done, her answer, or why not. */
    onSend(text: string): Promise<{answer: string} | {error: string} | null>;
    onClose(): void;
}): JSX.Element {
    const [own, setOwn] = useState('');
    const text = typed ? typed.text : own;
    const setText = typed ? typed.set : setOwn;
    const [busy, setBusy] = useState(false);
    const [answer, setAnswer] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const blocked = busy || (kind === 'raise' && !text.trim());

    const send = async (): Promise<void> => {
        if (blocked) return;
        setBusy(true);
        setError(null);
        const result = await onSend(text.trim());
        setBusy(false);
        if (result && 'error' in result) setError(result.error);
        else if (result) setAnswer(result.answer);
    };

    return (
        <div className="rs-box">
            <label>
                <span>{label}</span>
                <textarea
                    value={text}
                    rows={kind === 'raise' ? Math.min(8, Math.max(3, text.split('\n').length + 1)) : 2}
                    autoFocus={focus}
                    placeholder={kind === 'explain' ? 'A question, or leave it empty' : 'What should change?'}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.metaKey || (kind === 'explain' && !e.shiftKey))) {
                            e.preventDefault();
                            void send();
                        }
                    }}
                />
            </label>
            {error && (
                <p className="rs-error" role="alert">
                    {error}
                </p>
            )}
            {answer !== null && (
                <div className="rs-explained" role="status">
                    <BlockMarkdown className="rs-prose" text={answer} />
                </div>
            )}
            <div className="rs-buttons">
                <button
                    type="button"
                    className="sw-btn is-primary sw-btn-small"
                    aria-disabled={blocked}
                    onClick={() => void send()}>
                    {kind === 'raise' ? 'Raise it' : busy ? 'Asking…' : answer === null ? 'Ask' : 'Ask again'}
                </button>
                <button type="button" className="sw-btn sw-btn-small" onClick={onClose}>
                    {answer === null ? 'Cancel' : 'Close'}
                </button>
            </div>
        </div>
    );
}
