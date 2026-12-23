/**
 * The bar at the foot of the review page. The user's own PR: Land it, and
 * Send to the session with every raise and a box for more. A colleague's:
 * Post review, whose box holds the verdict (none is chosen for the user), the
 * text and every raise as the comment it is posted as. Either: Fix it, whose box
 * holds what a new session on the PR's branch should change.
 *
 * Something still open is asked about once; then the act waits under its Undo
 * toast (`ReviewToasts`), and the bar with it.
 */
import {useEffect, useRef} from 'react';
import {
    VERDICTS,
    actProblem,
    actQuestion,
    counted,
    shortSha,
    storyVersion,
} from '../../../domain/workforce/review-view';
import {anchorLabel} from '../../../domain/workforce/review-code';
import {dispatch} from '../../state/app-store';
import {chosenVerdict, typedAct} from '../../state/review-slice';
import {actBlocked, cancelRaise, removeRaise, saveRaise, startAct, startFix, writeRaise} from './review-actions';
import type {JSX} from 'react';
import type {Raise, ReviewPageView} from '../../../domain/workforce/review-page';
import type {AskedAct, ReviewAct, StrayRaise} from '../../../domain/workforce/review-view';
import type {PendingAct, ReviewDraftText} from '../../state/review-slice';
import type {StoryNote} from '../../../domain/workforce/review-story';

/** What is open above the bar: the box, and over it the question before an act. */
export interface BarAsking {
    /** `act`: Send's or Post's. `fix`: what a new session should change. */
    readonly box: 'act' | 'fix' | null;
    readonly question: AskedAct | null;
}

export const NOT_ASKING: BarAsking = {box: null, question: null};

export function ReviewBar({
    noteId,
    note,
    view,
    draft,
    pending,
    fixing,
    locked,
    asking,
    writing,
    strays,
    refused,
    onShow,
    onAsking,
    onRefused,
}: {
    noteId: string;
    note: StoryNote;
    view: ReviewPageView | null;
    draft: ReviewDraftText;
    pending: PendingAct | null;
    /** A Fix session is being started. */
    fixing: boolean;
    locked: boolean;
    asking: BarAsking;
    /** Every raise being written. */
    writing: readonly Raise[];
    /** The ones with no place on the page now. */
    strays: readonly StrayRaise[];
    /** Main's last refusal of anything on the page. */
    refused: string | null;
    onShow(stray: StrayRaise): void;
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
    const press = async (act: ReviewAct): Promise<void> => {
        if (locked || !view) return;
        const why = actProblem(act, view) ?? (await actBlocked(noteId));
        onRefused(why);
        if (why !== null) return;
        const text = actQuestion(act, view);
        if (text) onAsking({...asking, question: {act, story: storyVersion(note), text}});
        else void start(act);
    };

    const boxAct = typedAct(note, draft);
    const fixText = draft.fix.trim();
    const problem = view && (boxAct ? actProblem(boxAct, view) : 'Choose a verdict first.');
    const boxProblem = {
        act: problem,
        fix: fixText ? null : 'Say what should change first.',
        none: null,
    }[asking.box ?? 'none'];

    const fix = async (): Promise<void> => {
        if (locked || !fixText) return;
        onRefused(null);
        if (await startFix(noteId, note, fixText)) onAsking(NOT_ASKING);
    };

    return (
        <footer className="rs-bar" aria-label="What to do">
            {asking.box === 'fix' && view && !pending && (
                <div className="rs-composer" role="group" aria-label="Fix it in a new session">
                    <label className="rs-field">
                        <span>What should change?</span>
                        <textarea
                            ref={focusAtEnd}
                            rows={4}
                            readOnly={fixing}
                            value={draft.fix}
                            onChange={(e) => change({fix: e.target.value})}
                        />
                    </label>
                    <p className="rs-quiet">
                        {own
                            ? 'Starts a new session on this PR’s branch. It pushes the change to this PR.'
                            : `Starts a new session on this PR’s branch. It pushes the change to ${note.author ?? 'your colleague'}’s PR.`}
                    </p>
                </div>
            )}
            {asking.box === 'act' && view && !pending && (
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
                    <RaiseList
                        noteId={noteId}
                        raises={raises}
                        writing={writing}
                        own={own}
                        headSha={note.headSha}
                        onRefused={onRefused}
                    />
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
            <Strays noteId={noteId} strays={strays} onShow={onShow} />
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
                        {fixing ? 'Starting a session…' : barText(view, pending, boxProblem)}
                    </span>
                    {asking.box ? (
                        <>
                            <button type="button" className="sw-btn" onClick={() => onAsking(NOT_ASKING)}>
                                Close
                            </button>
                            {asking.box === 'fix' ? (
                                <button
                                    type="button"
                                    className="sw-btn is-primary"
                                    aria-disabled={locked || !fixText}
                                    onClick={() => void fix()}>
                                    Start session
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    className="sw-btn is-primary"
                                    aria-disabled={locked || problem !== null}
                                    onClick={() => boxAct && problem === null && void press(boxAct)}>
                                    {own ? counted('Send', raises.length) : 'Post review'}
                                </button>
                            )}
                        </>
                    ) : (
                        <>
                            <button
                                type="button"
                                className="sw-btn"
                                aria-disabled={locked}
                                onClick={() => !locked && onAsking({box: 'fix', question: null})}>
                                Fix it…
                            </button>
                            <button
                                type="button"
                                className={'sw-btn' + (own ? '' : ' is-primary')}
                                aria-disabled={locked}
                                onClick={() => !locked && onAsking({box: 'act', question: null})}>
                                {counted(own ? 'Send to the session' : 'Post review…', raises.length)}
                            </button>
                            {own && (
                                <button
                                    type="button"
                                    className="sw-btn is-primary"
                                    aria-disabled={locked}
                                    onClick={() => void press({kind: 'land'})}>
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

/** The box was asked for to type in, so it has the focus, after what was typed before. */
function focusAtEnd(field: HTMLTextAreaElement | null): void {
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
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

/** Comments being written about lines not shown now, or about something this story no longer has. */
function Strays({
    noteId,
    strays,
    onShow,
}: {
    noteId: string;
    strays: readonly StrayRaise[];
    onShow(stray: StrayRaise): void;
}): JSX.Element | null {
    if (strays.length === 0) return null;
    return (
        <ul className="rs-raises" aria-label="Not raised yet">
            {strays.map((stray) => {
                const {raise, place} = stray;
                return (
                    <li key={raise.id}>
                        <div className="rs-raise-head">
                            <code title={raise.anchor?.path}>
                                {raise.anchor ? anchorLabel(raise.anchor) : 'On the whole PR'}
                            </code>
                            <span className="rs-quiet">
                                {place
                                    ? 'Not raised yet'
                                    : `Written for an earlier story (${shortSha(raise.headSha)}). Copy it to use it`}
                            </span>
                            {place && (
                                <button type="button" className="sw-btn sw-btn-small" onClick={() => onShow(stray)}>
                                    Go on
                                </button>
                            )}
                            <button
                                type="button"
                                className="sw-btn sw-btn-small"
                                onClick={() => cancelRaise(noteId, raise.id)}>
                                Discard
                            </button>
                        </div>
                        <textarea
                            aria-label="Not raised"
                            readOnly
                            rows={Math.min(4, raise.body.split('\n').length)}
                            value={raise.body}
                        />
                    </li>
                );
            })}
        </ul>
    );
}

function RaiseList({
    noteId,
    raises,
    writing,
    own,
    headSha,
    onRefused,
}: {
    noteId: string;
    raises: readonly Raise[];
    writing: readonly Raise[];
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
                        raise={raise}
                        typed={writing.find((entry) => entry.id === raise.id)?.body ?? null}
                        onType={(body) => writeRaise(noteId, {...raise, body})}
                        onDrop={() => cancelRaise(noteId, raise.id)}
                        onSave={(body) => void saveRaise(noteId, {...raise, body}).then(onRefused)}
                    />
                </li>
            ))}
        </ul>
    );
}

/** Kept as the field is left, which a press on Send or Post does first; an emptied one goes back to what it was. */
function RaiseText({
    raise,
    typed,
    onType,
    onDrop,
    onSave,
}: {
    raise: Raise;
    /** What is typed and not kept yet. */
    typed: string | null;
    onType(body: string): void;
    onDrop(): void;
    onSave(body: string): void;
}): JSX.Element {
    const text = typed ?? raise.body;
    return (
        <textarea
            aria-label="Comment"
            rows={Math.min(8, Math.max(2, text.split('\n').length))}
            value={text}
            onChange={(e) => onType(e.target.value)}
            onBlur={() => {
                const body = text.trim();
                if (typed === null) return;
                if (!body || body === raise.body) onDrop();
                else onSave(body);
            }}
        />
    );
}
