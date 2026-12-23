/**
 * The board (#573): the office's whiteboard zoomed in, what the main area
 * shows while its route is `board`. Opened from the whiteboard in the office
 * or the sidebar Workforce line; Esc (or Back to the office) goes back to
 * the office.
 *
 * Four columns, as the core's view has them: For you (the notes, and memory
 * changes still waiting on notes answered today), Doing now (each worker's
 * status line), Tonight (the Schedule manager's runs due tonight, when its
 * facts are in and there are schedules) and Done today, crossed out. The
 * break's controls sit on it: Give them a break, or during one Back to work
 * (and Keep it till morning on battery).
 *
 * Keys, while it has the focus and never in a field (`boardKeyAction`): J/K
 * through the notes, Y yes, C change, N no, T take over, O open, D dismiss, and
 * on a review story L land it and P prepare it; the legend shows what works on
 * the chosen note.
 * Esc leaves a field or a box first.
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
    doneLine,
    notesLine,
    stepNote,
    toRemember,
    tonightRuns,
} from '../../../domain/workforce/board';
import {jobSpec} from '../../../domain/workforce/catalogue';
import {tonightWindow} from '../../../domain/schedule/times';
import {useStore} from '../use-store';
import {PatchFigure} from '../office/PatchFigure';
import {CloseIcon} from '../merge-manager/CloseIcon';
import {NoteCard} from './NoteCard';
import {MoonIcon} from './MoonIcon';
import {MemoryDiffBlock} from './MemoryDiffBlock';
import {backToWork, closeBoard, giveThemABreak, noteAnswers, openNoteSession} from './board-actions';
import {openDesk} from './desk-actions';
import {isStoryNote} from '../../../domain/workforce/review-story';
import {storyVersion} from '../../../domain/workforce/review-view';
import {landQuestion, openReview, prepare, startAct} from '../review/review-actions';
import type {JSX, KeyboardEvent} from 'react';
import type {BreakState} from '../../../domain/workforce/break';
import type {Note} from '../../../domain/workforce/notes';
import type {WorkforceView} from '../../../domain/workforce/view';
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

    const [selected, setSelected] = useState<string | null>(null);
    const [box, setBox] = useState<{noteId: string; box: NoteBox} | null>(null);
    /** What Land it asked on a review story, until it is answered. */
    const [asked, setQuestion] = useState<{noteId: string; story: string; text: string} | null>(null);
    // A yes is to the story that was asked about, not to one that came after.
    const about = asked && view.forYou.find((note) => note.id === asked.noteId)?.draft;
    const question = asked && isStoryNote(about) && storyVersion(about) === asked.story ? asked : null;
    const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
    const [notice, setNotice] = useState<string | null>(null);

    const ids = useMemo(() => view.forYou.map((note) => note.id), [view.forYou]);
    const chosen = selected !== null && ids.includes(selected) ? selected : (ids[0] ?? null);

    useLayoutEffect(() => {
        root.current?.focus({preventScroll: true});
    }, []);

    useEffect(() => {
        if (!chosen) return;
        root.current?.querySelector(`[data-note-id="${CSS.escape(chosen)}"]`)?.scrollIntoView({block: 'nearest'});
    }, [chosen]);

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
            select: setSelected,
            yes: (id) => void run(id, () => noteAnswers.yes(id)),
            openBox: (id, which) => {
                setSelected(id);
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
                const sessionId = view.forYou.find((note) => note.id === id)?.sessionId ?? null;
                void run(id, () => noteAnswers.takeOver(id)).then((ok) => {
                    if (ok && sessionId) openNoteSession(sessionId);
                });
            },
            dismiss: (id) => void run(id, () => noteAnswers.dismiss(id)),
            open: openNoteSession,
            openReview,
            land: (id, sure) => {
                const draft = view.forYou.find((note) => note.id === id)?.draft;
                if (!isStoryNote(draft)) return;
                setSelected(id);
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
    }, [run, view.forYou]);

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
        const note = view.forYou.find((entry) => entry.id === chosen) ?? null;
        const action = boardKeyAction(key, note);
        if (!action) return;
        e.preventDefault();
        e.stopPropagation();
        switch (action.kind) {
            case 'step':
                setSelected(stepNote(ids, chosen, action.step));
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

    const remember = toRemember(view.doneToday);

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
                        <div className="sw-subline">
                            <span>
                                {view.break.on
                                    ? `On a break · ${breakReason(view.break)}`
                                    : `${notesLine(view.notesCount)} · ${view.doneToday.length} done today`}
                            </span>
                        </div>
                    </div>
                    {!view.break.on && (
                        <button type="button" className="sw-btn" onClick={giveThemABreak}>
                            <MoonIcon />
                            Give them a break
                        </button>
                    )}
                </div>
            </header>

            {notice && (
                <div className="tk-status" role="status">
                    {notice}
                </div>
            )}

            <div className="wb-body">
                {view.break.on && <BreakCard pause={view.break} />}
                <section className="wb-column wb-for-you" aria-label="For you">
                    <h2 className="wb-heading">
                        For you <span>{view.notesCount || ''}</span>
                    </h2>
                    {remember.map((note) => (
                        <article key={note.id} className="wb-note is-remember" aria-label={`${note.title}: memory`}>
                            <header className="wb-note-who">
                                <PatchFigure kind={note.worker} size={34} shadow={false} />
                                <span className="wb-note-name">
                                    <span>{jobSpec(note.worker).name}</span>
                                    <span>{doneLine(note)}</span>
                                </span>
                            </header>
                            <MemoryDiffBlock
                                note={note}
                                memoryDiff={note.memoryDiff!}
                                busy={busy.has(note.id)}
                                actions={actions}
                            />
                        </article>
                    ))}
                    {view.forYou.length === 0 && remember.length === 0 && (
                        <p className="wb-empty">
                            Nothing for you. The team puts notes up here when they need your yes.
                        </p>
                    )}
                    <div className="wb-notes" role="list">
                        {view.forYou.map((note) => (
                            <div role="listitem" key={note.id}>
                                <NoteCard
                                    note={note}
                                    selected={note.id === chosen}
                                    box={box?.noteId === note.id ? box.box : null}
                                    question={question?.noteId === note.id ? question.text : null}
                                    busy={busy.has(note.id)}
                                    actions={actions}
                                />
                            </div>
                        ))}
                    </div>
                    {view.reviewHeld && <p className="wb-held">{view.reviewHeld}</p>}
                </section>

                <div className="wb-side">
                    <DoingNow view={view} />
                    <Tonight facts={facts} now={now} />
                    <DoneToday notes={view.doneToday} />
                </div>
            </div>

            <footer className="tk-keys" aria-label="Keys">
                <span>
                    <kbd className="sw-kbd">J</kbd>/<kbd className="sw-kbd">K</kbd> next, previous
                </span>
                {boardKeys(view.forYou.find((note) => note.id === chosen) ?? null).map(([key, does]) => (
                    <span key={key}>
                        <kbd className="sw-kbd">{key}</kbd> {does}
                    </span>
                ))}
            </footer>
        </div>
    );
}

function BreakCard({pause}: {pause: BreakState}): JSX.Element {
    return (
        <section className="wb-break" aria-label="On a break">
            <div className="wb-break-head">
                <MoonIcon />
                <h2>The workforce is on a break</h2>
            </div>
            <p>{breakExplanation(pause)}</p>
            <div className="wb-actions">
                <button type="button" className="wb-break-back" onClick={backToWork}>
                    Back to work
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

function DoingNow({view}: {view: WorkforceView}): JSX.Element {
    return (
        <section className="wb-column" aria-label="Doing now">
            <h2 className="wb-heading">Doing now</h2>
            <ul className="wb-rows">
                {view.workers.map((worker) => (
                    <li key={worker.job}>
                        <button
                            type="button"
                            className="wb-row is-desk"
                            aria-label={`${worker.name}'s desk: ${worker.status}`}
                            onClick={() => openDesk(worker.job, 'board')}>
                            <PatchFigure
                                kind={worker.job}
                                size={30}
                                shadow={false}
                                sleep={view.break.on && worker.job !== 'merge'}
                            />
                            <span>
                                <span className="wb-row-name">{worker.name}</span>
                                <span className="wb-row-line">{worker.status}</span>
                            </span>
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
}

function Tonight({facts, now}: {facts: ScheduleManagerFacts | null; now: number}): JSX.Element | null {
    if (!facts || facts.schedules.length === 0) return null;
    const runs = tonightRuns(facts.schedules, tonightWindow(now), now);
    return (
        <section className="wb-column" aria-label="Tonight">
            <h2 className="wb-heading">Tonight</h2>
            {runs.length === 0 ? (
                <p className="wb-empty">Nothing tonight.</p>
            ) : (
                <ul className="wb-rows">
                    {runs.map((entry) => (
                        <li key={entry.key} className="wb-row is-plain">
                            <span className="wb-row-time">{clock(entry.at)}</span>
                            <span className="wb-row-line">{entry.name}</span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

function DoneToday({notes}: {notes: readonly Note[]}): JSX.Element {
    return (
        <section className="wb-column" aria-label="Done today">
            <h2 className="wb-heading">Done today</h2>
            {notes.length === 0 ? (
                <p className="wb-empty">Nothing yet today.</p>
            ) : (
                <ul className="wb-rows">
                    {notes.map((note) => (
                        <li key={note.id} className="wb-row is-plain is-done">
                            <s>{doneLine(note)}</s>
                            {note.sentLink && (
                                <a
                                    href={note.sentLink}
                                    onClick={(e) => {
                                        e.preventDefault();
                                        void window.api.openExternal(note.sentLink!);
                                    }}>
                                    View
                                </a>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
