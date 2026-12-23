/**
 * The bar at the foot of the review page. The user's own PR: Land it, and
 * Send to the session with every raise and a box for more. A colleague's:
 * Post review, whose box holds the verdict (none is chosen for the user), the
 * text and every raise as the comment it is posted as.
 *
 * Something still open is asked about once; then the act waits under its Undo
 * toast (`ReviewToasts`), and the bar with it.
 */
import {useEffect, useRef, useState} from 'react';
import {VERDICTS, actProblem, actQuestion, counted, shortSha} from '../../../domain/workforce/review-view';
import {anchorLabel} from '../../../domain/workforce/review-code';
import {dispatch} from '../../state/app-store';
import {chosenVerdict} from '../../state/review-slice';
import {removeRaise, saveRaise, startAct} from './review-actions';
import type {JSX} from 'react';
import type {Raise, ReviewPageView} from '../../../domain/workforce/review-page';
import type {ReviewAct} from '../../../domain/workforce/review-view';
import type {PendingAct, ReviewDraftText} from '../../state/review-slice';
import type {StoryNote} from '../../../domain/workforce/review-story';

/** What is open above the bar: the box, and over it the question before an act. */
export interface BarAsking {
    readonly box: boolean;
    readonly question: {readonly act: ReviewAct; readonly text: string} | null;
}

export const NOT_ASKING: BarAsking = {box: false, question: null};

export function ReviewBar({
    noteId,
    note,
    view,
    draft,
    pending,
    locked,
    asking,
    refused,
    onAsking,
    onRefused,
}: {
    noteId: string;
    note: StoryNote;
    view: ReviewPageView | null;
    draft: ReviewDraftText;
    pending: PendingAct | null;
    locked: boolean;
    asking: BarAsking;
    /** Main's last refusal of anything on the page. */
    refused: string | null;
    onAsking(asking: BarAsking): void;
    onRefused(why: string | null): void;
}): JSX.Element {
    const own = note.owner === 'own';
    const verdict = chosenVerdict(draft, note.headSha);
    const raises = view?.state.raises ?? [];
    const change = (part: Partial<ReviewDraftText>): void =>
        dispatch({type: 'reviewDraftChanged', noteId, draft: part});

    const start = async (act: ReviewAct): Promise<void> => {
        const why = await startAct(noteId, note, act);
        onRefused(why);
        if (why === null) onAsking(NOT_ASKING);
        else onAsking({...asking, question: null});
    };
    const press = (act: ReviewAct): void => {
        if (locked || !view || actProblem(act, view)) return;
        const text = actQuestion(act, view);
        if (text) onAsking({...asking, question: {act, text}});
        else void start(act);
    };

    const boxAct: ReviewAct | null = own
        ? {kind: 'send', extra: draft.extra.trim()}
        : verdict && {kind: 'post', verdict, body: draft.body.trim()};
    const problem = view && (boxAct ? actProblem(boxAct, view) : 'Choose a verdict first.');

    return (
        <footer className="rs-bar" aria-label="What to do">
            {asking.box && view && !pending && (
                <div className="rs-composer" role="group" aria-label={own ? 'Send to the session' : 'Post review'}>
                    {!own && (
                        <fieldset className="rs-verdicts">
                            <legend>Verdict</legend>
                            {VERDICTS.map(({value, label}) => (
                                <label key={value}>
                                    <input
                                        type="radio"
                                        name="rs-verdict"
                                        checked={verdict === value}
                                        onChange={() => change({verdict: {headSha: note.headSha, choice: value}})}
                                    />
                                    {label}
                                </label>
                            ))}
                        </fieldset>
                    )}
                    <RaiseList noteId={noteId} raises={raises} own={own} headSha={note.headSha} onRefused={onRefused} />
                    <label className="rs-field">
                        <span>{own ? 'Anything else for the session' : 'Review text'}</span>
                        <textarea
                            rows={3}
                            value={own ? draft.extra : draft.body}
                            onChange={(e) => change(own ? {extra: e.target.value} : {body: e.target.value})}
                        />
                    </label>
                    <p className="rs-quiet">
                        {own
                            ? 'Goes as one message to the session that wrote this PR.'
                            : 'Posted under your own name, as you read it here.'}
                    </p>
                </div>
            )}
            {refused && (
                <p className="rs-error" role="alert">
                    {refused}
                </p>
            )}
            {asking.question ? (
                <Question
                    text={asking.question.text}
                    yes={{land: 'Land anyway', send: 'Send anyway', post: 'Post anyway'}[asking.question.act.kind]}
                    onYes={() => void start(asking.question!.act)}
                    onNo={() => onAsking({...asking, question: null})}
                />
            ) : (
                <div className="rs-bar-row">
                    <span className="rs-bar-says" role="status">
                        {barText(view, pending, asking.box ? problem : null)}
                    </span>
                    {asking.box ? (
                        <>
                            <button type="button" className="sw-btn" onClick={() => onAsking(NOT_ASKING)}>
                                Close
                            </button>
                            <button
                                type="button"
                                className="sw-btn is-primary"
                                aria-disabled={locked || problem !== null}
                                onClick={() => boxAct && press(boxAct)}>
                                {own ? counted('Send', raises.length) : 'Post review'}
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                type="button"
                                className={'sw-btn' + (own ? '' : ' is-primary')}
                                aria-disabled={locked}
                                onClick={() => !locked && onAsking({box: true, question: null})}>
                                {counted(own ? 'Send to the session' : 'Post review…', raises.length)}
                            </button>
                            {own && (
                                <button
                                    type="button"
                                    className="sw-btn is-primary"
                                    aria-disabled={locked}
                                    onClick={() => press({kind: 'land'})}>
                                    Land it
                                </button>
                            )}
                        </>
                    )}
                </div>
            )}
        </footer>
    );
}

function barText(view: ReviewPageView | null, pending: PendingAct | null, problem: string | null): string {
    if (pending) return pending.phase === 'waiting' ? `${pending.text}. ⌘Z takes it back.` : `${pending.text}…`;
    if (!view) return 'Reading the pull request…';
    return problem ?? '';
}

/** Asked once, with the careful answer focused. */
export function Question({
    text,
    yes,
    onYes,
    onNo,
}: {
    text: string;
    yes: string;
    onYes(): void;
    onNo(): void;
}): JSX.Element {
    const no = useRef<HTMLButtonElement>(null);
    useEffect(() => no.current?.focus(), []);
    return (
        <div className="rs-question" role="alertdialog" aria-label={text}>
            <span>{text}</span>
            <button ref={no} type="button" className="sw-btn" onClick={onNo}>
                Not yet
            </button>
            <button type="button" className="sw-btn is-primary" onClick={onYes}>
                {yes}
            </button>
        </div>
    );
}

function RaiseList({
    noteId,
    raises,
    own,
    headSha,
    onRefused,
}: {
    noteId: string;
    raises: readonly Raise[];
    own: boolean;
    headSha: string;
    onRefused(why: string | null): void;
}): JSX.Element | null {
    if (raises.length === 0) return null;
    return (
        <ul className="rs-raises" aria-label={own ? 'Raised' : 'Comments'}>
            {raises.map((raise) => (
                <li key={raise.id}>
                    <div className="rs-raise-head">
                        <code title={raise.anchor?.path}>
                            {raise.anchor ? anchorLabel(raise.anchor) : 'On the whole PR'}
                        </code>
                        {raise.headSha !== headSha && (
                            <span className="rs-quiet">written for {shortSha(raise.headSha)}</span>
                        )}
                        <button
                            type="button"
                            className="land-toast-close"
                            aria-label={`Remove: ${raise.body}`}
                            onClick={() => void removeRaise(noteId, raise.id).then(onRefused)}>
                            ✕
                        </button>
                    </div>
                    <RaiseText
                        key={raise.body}
                        raise={raise}
                        onSave={(body) => void saveRaise(noteId, {...raise, body}).then(onRefused)}
                    />
                </li>
            ))}
        </ul>
    );
}

/** Kept as the field is left, which a press on Send or Post does first; an emptied one goes back to what it was. */
function RaiseText({raise, onSave}: {raise: Raise; onSave(body: string): void}): JSX.Element {
    const [text, setText] = useState(raise.body);
    return (
        <textarea
            aria-label="Comment"
            rows={Math.min(8, Math.max(2, text.split('\n').length))}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
                const body = text.trim();
                if (!body) setText(raise.body);
                else if (body !== raise.body) onSave(body);
            }}
        />
    );
}
