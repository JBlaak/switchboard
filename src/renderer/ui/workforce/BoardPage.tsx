/**
 * The board (#573): the office's whiteboard zoomed in, what the main area
 * shows while its route is `board`. Opened from the whiteboard in the office
 * or the sidebar Workforce line; Esc (or Back to the office) goes back to
 * the office.
 *
 * Two views, each a list with the chosen item in full beside it:
 *
 * - **For you**: the notes, then the memory changes still waiting on notes
 *   answered today; the snoozed notes and tonight's schedules quiet under
 *   them. Answering or snoozing a note opens the next.
 * - **Done today**: what each worker finished (`BoardDone`).
 *
 * The break's controls sit on it: Give them a break, or during one Back to
 * work (and Keep it till morning on battery); and Send them on vacation, or
 * during one Bring them back.
 *
 * Keys, while it has the focus and never in a field (`boardKeyAction`): 1 and
 * 2 the views, J/K through the list, Y yes, C change, N no, T take over, O
 * open, S snooze, D dismiss, and on a review story L land it and P prepare it; the
 * legend shows what works on the chosen item. Esc leaves a field or a box
 * first.
 *
 * Shown only once the office is (ground rule 2); if the office goes away
 * under it, it closes. Rendered into `#board-page`.
 */
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {
    BOARD_LETTERS,
    boardKeyAction,
    boardKeys,
    breakExplanation,
    breakReason,
    clock,
    keptChoice,
    stepNote,
    toRemember,
    tonightRuns,
} from '../../../domain/workforce/board';
import {doneGroups, doneLinks, nothingFrom} from '../../../domain/workforce/done';
import {jobSpec} from '../../../domain/workforce/catalogue';
import {tonightWindow} from '../../../domain/schedule/times';
import {useStore} from '../use-store';
import {CloseIcon} from '../merge-manager/CloseIcon';
import {NoteCard} from './NoteCard';
import {MoonIcon} from './MoonIcon';
import {SuitcaseIcon} from './SuitcaseIcon';
import {BoardDone, openDoneLink} from './BoardDone';
import {BoardRow, useOpenItem} from './BoardList';
import {
    backToWork,
    closeBoard,
    giveThemABreak,
    moveBoard,
    noteAnswers,
    openNoteSession,
    sendOnVacation,
} from './board-actions';
import {pressSnooze, snoozedLabel} from './SnoozeButton';
import {openNotes} from '../../../domain/workforce/view';
import {isStoryNote, storyAsk, storyBrief} from '../../../domain/workforce/review-story';
import {storyVersion} from '../../../domain/workforce/review-view';
import {landQuestion, openReview, prepare, startAct} from '../review/review-actions';
import type {JSX, KeyboardEvent} from 'react';
import type {BreakState} from '../../../domain/workforce/break';
import type {Note} from '../../../domain/workforce/notes';
import type {BoardView} from '../../../domain/workforce/board';
import type {ScheduleManagerFacts} from '../../../domain/schedule/manager';
import type {NoteBox, NoteCardActions} from './NoteCard';

export function BoardPage(): JSX.Element | null {
    const open = useStore((state) => state.mainArea.route.kind === 'board');
    const shown = useStore((state) => state.workforce.view.officeShown);
    useEffect(() => {
        if (open && !shown) closeBoard();
    }, [open, shown]);
    if (!open || !shown) return null;
    return <Board />;
}

function Board(): JSX.Element {
    const root = useRef<HTMLDivElement>(null);
    const view = useStore((state) => state.workforce.view);
    const facts = useStore((state) => state.scheduleManager.facts);
    const now = useStore((state) => state.sessionList.now) || Date.now();

    const place = useStore((state) => state.workforce.board);
    const merge = useStore((state) => state.mergeManager.state);
    const [box, setBox] = useState<{noteId: string; box: NoteBox} | null>(null);
    /** What Land it asked on a review story, until it is answered. */
    const [asked, setQuestion] = useState<{noteId: string; story: string; text: string} | null>(null);
    /** Every note not answered yet, snoozed or not. */
    const waiting = useMemo(() => openNotes(view), [view]);
    // A yes is to the story that was asked about, not to one that came after.
    const about = asked && waiting.find((note) => note.id === asked.noteId)?.draft;
    const question = asked && isStoryNote(about) && storyVersion(about) === asked.story ? asked : null;
    const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
    const [notice, setNotice] = useState<string | null>(null);

    const remember = useMemo(() => toRemember(view.doneToday), [view.doneToday]);
    const listed = useMemo(() => [...view.forYou, ...remember], [view.forYou, remember]);
    const ids = useMemo(() => listed.map((note) => note.id), [listed]);
    const snoozed = view.snoozed ?? NONE;
    const allIds = useMemo(() => [...ids, ...snoozed.map((note) => note.id)], [ids, snoozed]);
    // A snoozed note is open only when the user went to it, never as the next one.
    const onSnoozed = snoozed.some((note) => note.id === place.note);
    const chosen = useOpenItem(onSnoozed ? allIds : ids, place.note, openNote, root);
    const shown = [...listed, ...snoozed].find((note) => note.id === chosen) ?? null;

    const groups = useMemo(() => doneGroups({view, merge, schedule: facts, now}), [view, merge, facts, now]);
    const done = useMemo(() => groups.flatMap((group) => group.items), [groups]);
    const doneIds = useMemo(() => done.map((item) => item.id), [done]);
    const chosenDone = useOpenItem(doneIds, place.done, openDone, root);
    const shownDone = done.find((item) => item.id === chosenDone) ?? null;
    const onDone = place.view === 'done';

    useLayoutEffect(() => {
        root.current?.focus({preventScroll: true});
    }, []);

    /** Run an answer with its note busy; main's refusal shows as the notice. */
    const busyNow = useRef(new Set<string>());
    const run = useCallback(async (noteId: string, call: () => Promise<string | null>): Promise<boolean> => {
        if (busyNow.current.has(noteId)) return false;
        busyNow.current.add(noteId);
        setBusy(new Set(busyNow.current));
        setNotice(null);
        const refused = await call();
        busyNow.current.delete(noteId);
        setBusy(new Set(busyNow.current));
        if (refused) setNotice(refused);
        return refused === null;
    }, []);

    const actions: NoteCardActions = useMemo(() => {
        const closeBox = (): void => {
            setBox(null);
            root.current?.focus({preventScroll: true});
        };
        return {
            yes: (id) => void run(id, () => noteAnswers.yes(id)),
            openBox: (id, which) => {
                if (which) setBox({noteId: id, box: which});
                else closeBox();
            },
            change: (id, text) =>
                void run(id, () => noteAnswers.change(id, text)).then((ok) => {
                    if (ok) closeBox();
                }),
            no: (id, text) =>
                void run(id, () => noteAnswers.no(id, text)).then((ok) => {
                    if (ok) closeBox();
                }),
            takeOver: (id) => {
                const sessionId = waiting.find((note) => note.id === id)?.sessionId ?? null;
                void run(id, () => noteAnswers.takeOver(id)).then((ok) => {
                    if (ok && sessionId) openNoteSession(sessionId);
                });
            },
            dismiss: (id) => void run(id, () => noteAnswers.dismiss(id)),
            snooze: (id, until) => {
                // It stays listed under Snoozed, so the next one is opened here.
                const next = keptChoice(
                    ids,
                    ids.filter((other) => other !== id),
                    id,
                );
                void run(id, () => noteAnswers.snooze(id, until)).then((ok) => {
                    if (ok && until && ids.includes(id)) openNote(next);
                });
            },
            open: openNoteSession,
            openReview,
            land: (id, sure) => {
                const draft = waiting.find((note) => note.id === id)?.draft;
                if (!isStoryNote(draft)) return;
                setQuestion(null);
                void run(id, async () => {
                    if (!sure) {
                        const {question: text, refused} = await landQuestion(id, draft);
                        if (refused) return refused;
                        if (text) {
                            setQuestion({noteId: id, story: storyVersion(draft), text});
                            return null;
                        }
                    }
                    return startAct(id, draft, {kind: 'land'});
                });
                root.current?.focus({preventScroll: true});
            },
            keepOff: () => {
                setQuestion(null);
                root.current?.focus({preventScroll: true});
            },
            prepare: (id) =>
                void run(id, () => prepare(id)).then((ok) => {
                    if (ok) setNotice('Patricia is preparing it.');
                }),
            keep: (id) => void run(id, () => noteAnswers.keep(id)),
            edit: (id, diff) => void run(id, () => noteAnswers.edit(id, diff)),
            once: (id) => void run(id, () => noteAnswers.once(id)),
        };
    }, [run, waiting, ids]);

    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const target = e.target as HTMLElement;
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            if (target.matches('input, textarea, select')) {
                root.current?.focus({preventScroll: true});
                return;
            }
            if (question) {
                actions.keepOff(question.noteId);
                return;
            }
            if (box) {
                setBox(null);
                return;
            }
            closeBoard();
            return;
        }
        if (target.matches('input, textarea, select, [contenteditable="true"]')) return;
        if (e.key === 'Enter' && target.closest('button, a')) return;
        if (e.shiftKey) return;
        const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
        if (BOARD_LETTERS.has(key)) {
            e.preventDefault();
            e.stopPropagation();
        }
        // The snooze menu's own keys: it is drawn outside the board, but its events come by here.
        if (!root.current?.contains(target)) return;
        if (onDone && (key === 'o' || key === 'Enter')) {
            const link = shownDone && doneLinks(shownDone)[0];
            if (link) openDoneLink(link);
            return;
        }
        const note = onDone ? null : (waiting.find((entry) => entry.id === chosen) ?? null);
        const action = boardKeyAction(key, note);
        if (!action) return;
        e.preventDefault();
        e.stopPropagation();
        switch (action.kind) {
            case 'step':
                if (onDone) openDone(stepNote(doneIds, chosenDone, action.step));
                else openNote(stepNote(allIds, chosen, action.step));
                break;
            case 'view':
                moveBoard({view: action.view});
                break;
            case 'yes':
                actions.yes(action.noteId);
                break;
            case 'change':
                actions.openBox(action.noteId, 'change');
                break;
            case 'no':
                actions.openBox(action.noteId, 'no');
                break;
            case 'takeOver':
                actions.takeOver(action.noteId);
                break;
            case 'open':
                if (note?.sessionId) actions.open(note.sessionId);
                break;
            case 'dismiss':
                actions.dismiss(action.noteId);
                break;
            case 'snooze':
                pressSnooze(root.current, action.noteId);
                break;
            case 'openReview':
                actions.openReview(action.noteId);
                break;
            case 'land':
                actions.land(action.noteId, false);
                break;
            case 'prepare':
                actions.prepare(action.noteId);
                break;
        }
    };

    return (
        <div
            ref={root}
            className="sw-page wb-page"
            tabIndex={-1}
            role="region"
            aria-label="The board"
            onKeyDown={onKeyDown}>
            <header className="sw-header">
                <div className="sw-header-row">
                    <button
                        type="button"
                        className="sw-btn sw-back"
                        onClick={closeBoard}
                        aria-label="Back to the office (Esc)">
                        <CloseIcon />
                        Back to the office <kbd className="sw-kbd">esc</kbd>
                    </button>
                    <div className="sw-heading">
                        <h1 className="sw-title">The board</h1>
                        {view.break.on && (
                            <div className="sw-subline">
                                <span>
                                    {view.break.reason === 'vacation' ? 'On vacation' : 'On a break'} ·{' '}
                                    {breakReason(view.break)}
                                </span>
                            </div>
                        )}
                    </div>
                    <div className="wb-views" role="group" aria-label="View">
                        <ViewButton view="for-you" now={place.view} label="For you" count={view.notesCount} />
                        <ViewButton view="done" now={place.view} label="Done today" count={done.length} />
                    </div>
                    {!view.break.on && (
                        <button type="button" className="sw-btn" onClick={giveThemABreak}>
                            <MoonIcon />
                            Give them a break
                        </button>
                    )}
                    {view.break.reason !== 'vacation' && (
                        <button type="button" className="sw-btn" onClick={sendOnVacation}>
                            <SuitcaseIcon />
                            Send them on vacation
                        </button>
                    )}
                </div>
            </header>

            {notice && (
                <div className="tk-status" role="status">
                    {notice}
                </div>
            )}

            {view.break.on && <BreakCard pause={view.break} />}
            {onDone ? (
                <BoardDone
                    groups={groups}
                    nothing={nothingFrom(view.workers, groups)}
                    open={shownDone}
                    onOpen={openDone}
                />
            ) : (
                <div className="wb-panes">
                    <section className="wb-list" aria-label="For you">
                        {listed.length === 0 && (
                            <p className="wb-empty">
                                Nothing for you. The team puts notes up here when they need your yes.
                            </p>
                        )}
                        <ul className="wb-items">
                            {listed.map((note) => (
                                <li key={note.id}>
                                    <NoteRow note={note} current={note.id === chosen} />
                                </li>
                            ))}
                        </ul>
                        {snoozed.length > 0 && (
                            <section className="wb-snoozed" aria-label="Snoozed">
                                <h2>Snoozed</h2>
                                <ul className="wb-items">
                                    {snoozed.map((note) => (
                                        <li key={note.id}>
                                            <NoteRow note={note} current={note.id === chosen} />
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        )}
                        {view.reviewHeld && <p className="wb-quiet">{view.reviewHeld}</p>}
                        <Tonight facts={facts} now={now} />
                    </section>
                    {shown && (
                        <NoteCard
                            key={shown.id}
                            note={shown}
                            box={box?.noteId === shown.id ? box.box : null}
                            question={question?.noteId === shown.id ? question.text : null}
                            busy={busy.has(shown.id)}
                            actions={actions}
                        />
                    )}
                </div>
            )}

            <footer className="tk-keys" aria-label="Keys">
                <span>
                    <kbd className="sw-kbd">J</kbd>/<kbd className="sw-kbd">K</kbd> next, previous
                </span>
                <span>
                    <kbd className="sw-kbd">1</kbd>/<kbd className="sw-kbd">2</kbd> for you, done today
                </span>
                {(onDone
                    ? shownDone && doneLinks(shownDone).length > 0
                        ? ([['O', 'open']] as const)
                        : []
                    : boardKeys(waiting.find((note) => note.id === chosen) ?? null)
                ).map(([key, does]) => (
                    <span key={key}>
                        <kbd className="sw-kbd">{key}</kbd> {does}
                    </span>
                ))}
            </footer>
        </div>
    );
}

function BreakCard({pause}: {pause: BreakState}): JSX.Element {
    const vacation = pause.reason === 'vacation';
    return (
        <section className="wb-break" aria-label={vacation ? 'On vacation' : 'On a break'}>
            <div className="wb-break-head">
                {vacation ? <SuitcaseIcon /> : <MoonIcon />}
                <h2>The workforce is on {vacation ? 'vacation' : 'a break'}</h2>
            </div>
            <p>{breakExplanation(pause)}</p>
            <div className="wb-actions">
                <button type="button" className="wb-break-back" onClick={backToWork}>
                    {vacation ? 'Bring them back' : 'Back to work'}
                </button>
                {pause.reason === 'battery' && (
                    <button type="button" className="wb-break-keep" onClick={giveThemABreak}>
                        Keep it till morning
                    </button>
                )}
            </div>
        </section>
    );
}

function Tonight({facts, now}: {facts: ScheduleManagerFacts | null; now: number}): JSX.Element | null {
    if (!facts || facts.schedules.length === 0) return null;
    const runs = tonightRuns(facts.schedules, tonightWindow(now), now);
    return (
        <section className="wb-quiet" aria-label="Tonight">
            <h2>Tonight</h2>
            {runs.length === 0 ? (
                <p>Nothing tonight.</p>
            ) : (
                <ul>
                    {runs.map((entry) => (
                        <li key={entry.key}>
                            <span>{clock(entry.at)}</span> {entry.name}
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

const NONE: readonly Note[] = [];

const openNote = (id: string | null): void => moveBoard({note: id});
const openDone = (id: string | null): void => moveBoard({done: id});

function ViewButton({
    view,
    now,
    label,
    count,
}: {
    view: BoardView;
    now: BoardView;
    label: string;
    count: number;
}): JSX.Element {
    return (
        <button type="button" aria-pressed={view === now} onClick={() => moveBoard({view})}>
            {label} <span>{count}</span>
        </button>
    );
}

/** A note in the list; one answered today is there for its memory change. */
function NoteRow({note, current}: {note: Note; current: boolean}): JSX.Element {
    const story = isStoryNote(note.draft) ? note.draft : null;
    const answered = note.state === 'done';
    const asleep = snoozedLabel(note);
    return (
        <BoardRow
            id={note.id}
            current={current}
            figure={note.worker}
            meta={`${jobSpec(note.worker).name}, ${clock(note.createdAt)}`}
            pill={
                answered ? (
                    <span className="wb-pill">To remember</span>
                ) : asleep ? (
                    <span className="wb-pill">{asleep}</span>
                ) : note.redrafting ? (
                    <span className="wb-pill">{story ? 'Preparing…' : 'Redrafting…'}</span>
                ) : note.kind === 'needs-you' ? (
                    <span className="wb-pill is-needs-you">Needs you</span>
                ) : null
            }
            title={story ? `${storyAsk(story)} ${story.prTitle}` : note.title}
            line={story ? storyBrief(story) : note.detail}
            onOpen={openNote}
        />
    );
}
