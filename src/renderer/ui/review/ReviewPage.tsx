/**
 * One PR's review story, a page of its own opened from its note on the
 * whiteboard. The whiteboard is the queue: J/K go to the next and previous
 * waiting PR and Esc goes back to it.
 *
 * One reading column: what the PR does, the answers in order, what the user
 * must decide, the bugs she found, and every changed file. A reference to
 * code opens it in a panel beside the story (`CodePanel`). The bar at the
 * foot (`ReviewBar`) lands it, sends it back or posts the review.
 *
 * The story shows at once from the note; what the user did with it and the
 * PR's files come from main (`loadReview`), again whenever the note is about
 * something new. Until they are in, nothing can be raised or done.
 *
 * All of it is a stranger's text: drawn as elements, never as HTML.
 */
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useStore} from '../use-store';
import {CloseIcon} from '../merge-manager/CloseIcon';
import {LineCounts} from '../session-work/LineCounts';
import {InlineMarkdown} from '../grill/Markdown';
import {openLink} from '../pr-view/actions';
import {issueUrl} from '../session-work/plan/describe';
import {clock} from '../../../domain/workforce/board';
import {EMPTY_REVIEW_STATE, openDecisions} from '../../../domain/workforce/review-page';
import {isStoryNote, storyBrief, storyCounts, storyWhere} from '../../../domain/workforce/review-story';
import {
    canPrepare,
    nextStory,
    reviewKeyAction,
    sameLines,
    shortSha,
    stillAsked,
    storyQueue,
    strayRaises,
} from '../../../domain/workforce/review-view';
import {EMPTY_DRAFT, NOT_WRITING, actFor, typedAct} from '../../state/review-slice';
import {
    cancelRaise,
    closeReview,
    explain,
    loadReview,
    openReview,
    postArrived,
    prepare,
    prepareEnded,
    saveRaise,
    writeRaise,
} from './review-actions';
import {CodePanel} from './CodePanel';
import {NOT_ASKING, ReviewBar} from './ReviewBar';
import {Section, StoryAnswers} from './StoryAnswers';
import {StoryItem} from './StoryItem';
import {openNotes} from '../../../domain/workforce/view';
import type {JSX, ReactNode} from 'react';
import type {IssueKey} from '../../../domain/plan/model';
import type {ReviewFile} from '../../../domain/workforce/review-page';
import type {LineRange} from '../../../domain/workforce/review-code';
import type {CodeTarget} from '../../../domain/workforce/review-view';
import type {CodeOpener} from './CodeRefs';

export function ReviewPage(): JSX.Element | null {
    const noteId = useStore((state) => (state.mainArea.route.kind === 'review' ? state.mainArea.route.noteId : null));
    const shown = useStore((state) => state.workforce.view.officeShown);
    // As the board: it goes when the office does.
    useEffect(() => {
        if (noteId !== null && !shown) closeReview();
    }, [noteId, shown]);
    if (noteId === null || !shown) return null;
    return <Review key={noteId} noteId={noteId} />;
}

function Review({noteId}: {noteId: string}): JSX.Element {
    const root = useRef<HTMLDivElement>(null);
    const forYou = useStore((state) => state.workforce.view.forYou);
    const read = useStore((state) => state.review.views[noteId]) ?? null;
    const draft = useStore((state) => state.review.drafts[noteId]) ?? EMPTY_DRAFT;
    const writing = useStore((state) => state.review.writing[noteId]) ?? NOT_WRITING;
    const pending = useStore((state) => actFor(state.review, noteId));
    const fixing = useStore((state) => state.review.fixing.includes(noteId));

    const [failed, setFailed] = useState<string | null>(null);
    const [refused, setRefused] = useState<string | null>(null);
    const [asked, setAsked] = useState(false);
    const [asking, setAsking] = useState(NOT_ASKING);
    const [target, setTarget] = useState<CodeTarget | null>(null);
    const [picked, setPicked] = useState<LineRange | null>(null);
    const show = useCallback((next: CodeTarget | null) => {
        setTarget(next);
        setPicked(next?.anchor ?? null);
    }, []);

    const waiting = useStore((state) => openNotes(state.workforce.view).find((entry) => entry.id === noteId));
    const live = waiting && isStoryNote(waiting.draft) ? waiting.draft : null;
    const note = live ?? read?.note ?? null;
    // An answer about an older head, or from before the story, is not about this one.
    const view = read && note && read.note.headSha === note.headSha && !read.note.story === !note.story ? read : null;
    const redrafting = waiting?.redrafting ?? false;
    const about = note ? `${note.headSha} ${note.story !== null} ${redrafting}` : '';

    const load = useCallback(async () => {
        setFailed(null);
        setFailed(await loadReview(noteId));
    }, [noteId]);
    useEffect(() => {
        void load();
    }, [load, about]);

    // Her run ended, or the note says something new: it may be asked again.
    const draftNow = useMemo(() => JSON.stringify(waiting?.draft), [waiting?.draft]);
    useEffect(() => {
        if (!redrafting) setAsked(false);
    }, [redrafting, draftNow]);

    // A yes is only to what was asked: a new story or anything typed since takes the question away.
    const {question} = asking;
    const stale = question !== null && !(note && stillAsked(question, typedAct(note, draft), view));
    useEffect(() => {
        if (stale) setAsking((was) => (was.question === question ? {...was, question: null} : was));
    }, [stale, question]);

    useLayoutEffect(() => {
        root.current?.focus({preventScroll: true});
    }, []);

    const queue = useMemo(() => storyQueue(forYou), [forYou]);
    const step = useCallback(
        (by: 1 | -1) => {
            const next = nextStory(queue, noteId, by);
            if (next && next !== noteId) openReview(next);
        },
        [queue, noteId],
    );

    // On the document: a button that went away leaves the focus on nothing, and the keys still work.
    useEffect(() => {
        const onKey = (e: globalThis.KeyboardEvent): void => {
            if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
            const at = e.target as HTMLElement;
            if (at !== document.body && !root.current?.contains(at)) return;
            const inField = at.matches('textarea, select, [contenteditable="true"], input:not([type="radio"])');
            const open = asking.box !== null || (question !== null && !stale);
            const action = reviewKeyAction(e.key, {inField, asking: open, panel: target !== null});
            if (!action) return;
            e.preventDefault();
            if (action.kind === 'step') return step(action.step);
            if (action.kind === 'back') return closeReview();
            if (action.kind === 'close-panel') show(null);
            if (action.kind === 'close-asking') setAsking(asking.question ? {...asking, question: null} : NOT_ASKING);
            root.current?.focus({preventScroll: true});
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [asking, question, stale, target, step, show]);

    const code: CodeOpener = useMemo(() => ({current: target, open: show}), [target, show]);
    const locked = view === null || pending !== null || fixing || live === null;
    const place = queue.indexOf(noteId);

    if (!note) {
        return (
            <div ref={root} className="sw-page rs-page" tabIndex={-1} role="region" aria-label="Review">
                <Header title="Review" place={null} step={step} />
                <p className="sw-empty">{failed ?? 'Reading the pull request…'}</p>
            </div>
        );
    }

    const state = view?.state ?? EMPTY_REVIEW_STATE;
    const own = note.owner === 'own';
    const raiseLabel = own ? 'What the session should change' : 'Your comment, as it is posted';
    const {story} = note;
    const ask = async (deep: boolean): Promise<void> => {
        const why = await prepare(noteId, deep);
        setRefused(why);
        if (why !== null) return;
        setAsked(true);
        // One that fails leaves an earlier story as it was, so only this says why.
        const ended = await prepareEnded(noteId);
        if (ended !== null && story) setRefused(`The full review did not finish: ${ended}`);
    };
    const anchor = target && picked && {path: target.path, startLine: picked.startLine, endLine: picked.endLine};
    const mine = writing.filter((raise) => raise.headSha === note.headSha);
    const strays = view ? strayRaises(writing, {note, state, picked: anchor, box: asking.box === 'act'}) : [];
    const item = (entry: NonNullable<typeof story>['decisions' | 'findings'][number]): JSX.Element => (
        <StoryItem
            key={entry.id}
            noteId={noteId}
            headSha={note.headSha}
            item={entry}
            state={state}
            writing={mine.find((raise) => raise.about === entry.id) ?? null}
            locked={locked}
            raiseLabel={raiseLabel}
            code={code}
            onRefused={setRefused}
        />
    );

    return (
        <div
            ref={root}
            className="sw-page rs-page"
            tabIndex={-1}
            role="region"
            aria-label={`Review ${storyWhere(note)}`}>
            <Header
                title={storyWhere(note)}
                place={place === -1 ? null : `${place + 1} of ${queue.length} waiting`}
                atStart={place <= 0}
                atEnd={place === queue.length - 1}
                issues={view?.issues}
                step={step}>
                <a
                    href={note.url}
                    onClick={(e) => {
                        e.preventDefault();
                        openLink(note.url);
                    }}>
                    {note.prTitle}
                </a>
            </Header>
            <div className={'rs-body' + (target ? ' has-panel' : '')}>
                <div className="rs-scroll">
                    <main className="rs-column">
                        {live === null && <Banner>This one no longer waits for you.</Banner>}
                        {failed && (
                            <Banner action={{label: 'Try again', run: () => void load()}}>
                                It could not be read: {failed}
                            </Banner>
                        )}
                        {view?.newerHead && (
                            <Banner>
                                There are newer commits ({shortSha(view.newerHead)}). This story is of{' '}
                                {shortSha(note.headSha)}; she reads the new ones once the pushes stop.
                            </Banner>
                        )}
                        {view?.state.unconfirmedPost && (
                            <UnconfirmedPost
                                at={view.state.unconfirmedPost.at}
                                url={note.url}
                                onAnswer={(arrived) => void postArrived(noteId, arrived).then(setRefused)}
                            />
                        )}
                        {!story && (
                            <Banner
                                action={
                                    canPrepare(note) && !redrafting && !asked
                                        ? {label: 'Prepare it', run: () => void ask(false)}
                                        : null
                                }>
                                {asked || redrafting
                                    ? 'Patricia is preparing it.'
                                    : note.notPrepared
                                      ? [storyBrief(note), note.notPrepared.detail].filter(Boolean).join('. ')
                                      : 'Patricia has not prepared this one yet.'}
                            </Banner>
                        )}

                        <h1 className="rs-headline">
                            <InlineMarkdown text={story?.headline ?? note.prTitle} />
                        </h1>
                        <p className="rs-counts">{storyCounts(note, openDecisions(note, state).length)}</p>
                        {story?.quick && (
                            <p className="rs-quick">
                                <InlineMarkdown text={story.quick} />
                            </p>
                        )}
                        {story && <StoryAnswers noteId={noteId} note={note} story={story} code={code} />}
                        {story && story.decisions.length > 0 && (
                            <Section title="What must you decide?">{story.decisions.map(item)}</Section>
                        )}
                        {story && (
                            <Section title="Possible bugs">
                                {story.findings.length === 0 && <p className="rs-answer">She found none.</p>}
                                {story.findings.map(item)}
                                <div className="rs-buttons">
                                    <button
                                        type="button"
                                        className="sw-btn sw-btn-small"
                                        aria-disabled={asked || redrafting}
                                        onClick={() => !asked && !redrafting && void ask(true)}>
                                        {asked || redrafting ? 'Asked for a full review' : 'Ask for a full review'}
                                    </button>
                                </div>
                            </Section>
                        )}
                        <Files files={view?.files} code={code} />
                    </main>
                </div>
                {target && (
                    <CodePanel
                        key={JSON.stringify(target)}
                        noteId={noteId}
                        headSha={note.headSha}
                        target={target}
                        picked={picked}
                        writing={
                            mine.find(
                                (raise) =>
                                    raise.about === null &&
                                    sameLines(raise.anchor, anchor) &&
                                    !state.raises.some((entry) => entry.id === raise.id),
                            ) ?? null
                        }
                        files={view?.files ?? null}
                        locked={locked}
                        raiseLabel={raiseLabel}
                        onPick={setPicked}
                        onWrite={(raise) => writeRaise(noteId, raise)}
                        onCancel={(raise) => cancelRaise(noteId, raise.id)}
                        onRaise={(raise) => saveRaise(noteId, raise)}
                        onExplain={(lines, typed) => explain(noteId, typed || 'Explain these lines.', lines)}
                        onClose={() => {
                            show(null);
                            root.current?.focus({preventScroll: true});
                        }}
                    />
                )}
            </div>
            <ReviewBar
                noteId={noteId}
                note={note}
                view={view}
                draft={draft}
                pending={pending}
                fixing={fixing}
                locked={locked}
                asking={stale ? {...asking, question: null} : asking}
                writing={writing}
                strays={strays}
                refused={refused}
                onShow={({raise, place}) => {
                    if (place === 'box') setAsking({box: 'act', question: null});
                    else if (raise.anchor) show({path: raise.anchor.path, anchor: raise.anchor});
                }}
                onAsking={setAsking}
                onRefused={setRefused}
            />
        </div>
    );
}

function Header({
    title,
    place,
    atStart = false,
    atEnd = false,
    issues = [],
    step,
    children,
}: {
    title: string;
    /** "2 of 5 waiting"; null when it is not among them. */
    place: string | null;
    atStart?: boolean;
    atEnd?: boolean;
    /** The issues the PR closes: a button to each. */
    issues?: readonly IssueKey[];
    step(by: 1 | -1): void;
    children?: ReactNode;
}): JSX.Element {
    return (
        <header className="sw-header">
            <div className="sw-header-row">
                <button
                    type="button"
                    className="sw-btn sw-back"
                    onClick={closeReview}
                    aria-label="Back to the board (Esc)">
                    <CloseIcon />
                    Back to the board <kbd className="sw-kbd">esc</kbd>
                </button>
                <div className="sw-heading">
                    <span className="sw-title">{title}</span>
                    <div className="sw-subline rs-pr">{children}</div>
                </div>
                {issues.map((issue) => {
                    const name = `${issue.repository}#${issue.number}`;
                    return (
                        <button
                            key={name}
                            type="button"
                            className="sw-btn"
                            title={`Open ${name} on GitHub`}
                            onClick={() => openLink(issueUrl(issue))}>
                            Fix in session{issues.length > 1 && ` #${issue.number}`}
                        </button>
                    );
                })}
                {place && (
                    <div className="rs-place">
                        <span>{place}</span>
                        <button
                            type="button"
                            className="sw-btn"
                            aria-disabled={atStart}
                            aria-label="Previous pull request (K)"
                            onClick={() => !atStart && step(-1)}>
                            <kbd className="sw-kbd">K</kbd>
                        </button>
                        <button
                            type="button"
                            className="sw-btn"
                            aria-disabled={atEnd}
                            aria-label="Next pull request (J)"
                            onClick={() => !atEnd && step(1)}>
                            <kbd className="sw-kbd">J</kbd>
                        </button>
                    </div>
                )}
            </div>
        </header>
    );
}

function Banner({
    children,
    action = null,
}: {
    children: ReactNode;
    action?: {readonly label: string; run(): void} | null;
}): JSX.Element {
    return (
        <div className="rs-banner" role="status">
            <span>{children}</span>
            {action && (
                <button type="button" className="sw-btn sw-btn-small" onClick={action.run}>
                    {action.label}
                </button>
            )}
        </div>
    );
}

/** GitHub never answered: posting again could post twice, so the user says first. */
function UnconfirmedPost({
    at,
    url,
    onAnswer,
}: {
    at: number;
    url: string;
    onAnswer(arrived: boolean): void;
}): JSX.Element {
    return (
        <div className="rs-banner" role="status">
            <span>GitHub never answered your review of {clock(at)}. Did it arrive?</span>
            <button type="button" className="sw-btn sw-btn-small" onClick={() => openLink(url)}>
                Look on GitHub
            </button>
            <button type="button" className="sw-btn sw-btn-small" onClick={() => onAnswer(true)}>
                It arrived
            </button>
            <button type="button" className="sw-btn sw-btn-small" onClick={() => onAnswer(false)}>
                It did not
            </button>
        </div>
    );
}

const STATUS_WORDS = {added: 'New', removed: 'Removed', renamed: 'Renamed', modified: null} as const;

/** Every changed file; one opens its changes in the panel. */
function Files({files, code}: {files: readonly ReviewFile[] | null | undefined; code: CodeOpener}): JSX.Element {
    return (
        <Section title={files ? `All changed files (${files.length})` : 'All changed files'}>
            {files ? (
                <ul className="rs-files">
                    {files.map((file) => (
                        <li key={file.path}>
                            <button
                                type="button"
                                title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
                                aria-pressed={code.current?.anchor === null && code.current.path === file.path}
                                onClick={() => code.open({path: file.path, anchor: null})}>
                                <span className="rs-file-path">
                                    <span>{file.path.slice(0, file.path.lastIndexOf('/') + 1)}</span>
                                    {file.path.slice(file.path.lastIndexOf('/') + 1)}
                                </span>
                                {STATUS_WORDS[file.status] && (
                                    <span className="rs-file-status">{STATUS_WORDS[file.status]}</span>
                                )}
                                {file.changedSinceSeen.length > 0 && (
                                    <span className="rs-changed">Changed since you saw it</span>
                                )}
                                <LineCounts stats={file} />
                            </button>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="rs-quiet">
                    {files === null ? 'The files could not be read from GitHub.' : 'Reading the files…'}
                </p>
            )}
        </Section>
    );
}
