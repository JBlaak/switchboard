/**
 * A worker's desk (#574, decisions #559–#561): what the main area shows
 * while its route is `desk`. Opened from a desk in the office or a row of the
 * board's open note; Esc (or Back) goes back there.
 *
 * - The header: its figure, name and job, its status line; Look now for a
 *   new job (not on a break), a link to its own page for a manager.
 * - **Talk to <name>**: a short conversation answered by a look with its
 *   memory; an instruction comes back as a memory change to Keep, Edit or
 *   answer Only this once, as on the board.
 * - **Today** (its notes for you and done today) and **Earlier** (its
 *   history).
 * - **Memory**: its files, each editable here.
 * - **How <name> works**: what it reads, how often it looks and with which
 *   models, the job's own settings (`JOB_SETTINGS`), its share of the week
 *   (editable) and this week's use, its never-list read-only, and Let go for
 *   a new job.
 *
 * Shown only while the office is and the worker is hired (ground rule 2);
 * otherwise it closes. Rendered into `#desk-page`.
 */
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {jobSpec} from '../../../domain/workforce/catalogue';
import {
    SCHEDULE_SHARE_NOTE,
    deskFacts,
    earlier,
    historyState,
    neverList,
    shareChoices,
    shareFill,
    shareFrom,
    shareLabel,
    weekLine,
} from '../../../domain/workforce/desk';
import {useStore} from '../use-store';
import {PatchFigure} from '../office/PatchFigure';
import {CloseIcon} from '../merge-manager/CloseIcon';
import {MemoryDiffBlock} from './MemoryDiffBlock';
import {noteAnswers, openNoteSession} from './board-actions';
import {closeDesk, deskCalls, openManagerOwnPage} from './desk-actions';
import {JOB_SETTINGS} from './job-settings';
import {openNotes} from '../../../domain/workforce/view';
import type {JSX, KeyboardEvent} from 'react';
import type {JobId} from '../../../domain/workforce/catalogue';
import type {ShareChoice, TalkTurn} from '../../../domain/workforce/desk';
import type {MemoryFile} from '../../../domain/workforce/memory';
import type {Note} from '../../../domain/workforce/notes';
import type {WorkerView, WorkforceView} from '../../../domain/workforce/view';
import type {MemoryDiffActions} from './MemoryDiffBlock';

export function DeskPage(): JSX.Element | null {
    const route = useStore((state) => state.mainArea.route);
    const view = useStore((state) => state.workforce.view);
    const desk = route.kind === 'desk' ? route : null;
    const worker = desk ? (view.workers.find((entry) => entry.job === desk.worker) ?? null) : null;
    const shown = view.officeShown && worker !== null;
    useEffect(() => {
        if (desk && !shown) closeDesk();
    }, [desk, shown]);
    if (!desk || !worker || !shown) return null;
    return <Desk key={worker.job} worker={worker} view={view} from={desk.from} />;
}

function Desk({worker, view, from}: {worker: WorkerView; view: WorkforceView; from: 'office' | 'board'}): JSX.Element {
    const root = useRef<HTMLDivElement>(null);
    const spec = jobSpec(worker.job);
    const onBreak = view.break.on;
    const resting = onBreak && worker.job !== 'merge';
    const onVacation = view.break.reason === 'vacation';
    const [notice, setNotice] = useState<string | null>(null);

    useLayoutEffect(() => {
        root.current?.focus({preventScroll: true});
    }, []);

    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
        if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey) return;
        e.preventDefault();
        e.stopPropagation();
        if ((e.target as HTMLElement).matches('input, textarea, select')) {
            root.current?.focus({preventScroll: true});
            return;
        }
        closeDesk();
    };

    const today = useMemo(
        () => [...openNotes(view), ...view.doneToday].filter((note) => note.worker === worker.job),
        [view, worker.job],
    );

    return (
        <div
            ref={root}
            className="sw-page dk-page"
            tabIndex={-1}
            role="region"
            aria-label={`${spec.name}'s desk`}
            onKeyDown={onKeyDown}>
            <header className="sw-header">
                <div className="sw-header-row">
                    <button
                        type="button"
                        className="sw-btn sw-back"
                        onClick={closeDesk}
                        aria-label={`Back to the ${from} (Esc)`}>
                        <CloseIcon />
                        Back to the {from} <kbd className="sw-kbd">esc</kbd>
                    </button>
                    <span className="dk-figure">
                        <PatchFigure kind={worker.job} size={48} shadow={false} sleep={resting && !onVacation} />
                    </span>
                    <div className="sw-heading">
                        <h1 className="sw-title">
                            {spec.name} <span className="dk-job">· {spec.title}</span>
                        </h1>
                        <div className="sw-subline">
                            <span>{resting ? (onVacation ? 'On vacation' : 'On a break') : worker.status}</span>
                        </div>
                    </div>
                    {spec.manager ? (
                        <button type="button" className="sw-btn" onClick={() => openManagerOwnPage(worker.job)}>
                            Open the {spec.title}
                        </button>
                    ) : (
                        <LookNow
                            worker={worker.job}
                            pause={onVacation ? 'vacation' : onBreak ? 'break' : null}
                            onRefused={setNotice}
                        />
                    )}
                </div>
            </header>

            {notice && (
                <div className="tk-status" role="status">
                    {notice}
                </div>
            )}

            <div className="dk-body">
                <div className="dk-column">
                    <Talk worker={worker.job} view={view} />
                    <Today worker={worker.job} today={today} />
                </div>
                <div className="dk-column">
                    <Memory worker={worker.job} changedWith={view.doneToday} />
                </div>
                <div className="dk-column">
                    <HowItWorks worker={worker} />
                    {!spec.manager && <LetGo worker={worker.job} />}
                </div>
            </div>
        </div>
    );
}

// ── Look now ──

function LookNow({
    worker,
    pause,
    onRefused,
}: {
    worker: JobId;
    pause: 'break' | 'vacation' | null;
    onRefused: (why: string | null) => void;
}): JSX.Element {
    const [looking, setLooking] = useState(false);
    const disabled = pause !== null || looking;
    return (
        <button
            type="button"
            className="sw-btn"
            aria-disabled={disabled}
            title={pause === 'vacation' ? 'Not on vacation' : pause ? 'Not on a break' : undefined}
            onClick={() => {
                if (disabled) return;
                setLooking(true);
                onRefused(null);
                void deskCalls.lookNow(worker).then((refused) => {
                    setLooking(false);
                    onRefused(refused);
                });
            }}>
            {looking ? 'Looking…' : 'Look now'}
        </button>
    );
}

// ── Talk ──

interface Said extends TalkTurn {
    /** The memory note an instruction became, on the worker's turn. */
    readonly noteId?: string | null;
    readonly refused?: string | null;
    readonly failed?: boolean;
}

function Talk({worker, view}: {worker: JobId; view: WorkforceView}): JSX.Element {
    const name = jobSpec(worker).name;
    const [turns, setTurns] = useState<Said[]>([]);
    const [text, setText] = useState('');
    const [waiting, setWaiting] = useState(false);
    const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

    const send = (): void => {
        const message = text.trim();
        if (!message || waiting) return;
        const before = turns.filter((turn) => !turn.failed).map(({from, text: said}) => ({from, text: said}));
        setTurns((all) => [...all, {from: 'you', text: message}]);
        setText('');
        setWaiting(true);
        void deskCalls.talk(worker, message, before).then((result) => {
            setWaiting(false);
            setTurns((all) => [
                ...all,
                'error' in result
                    ? {from: 'worker', text: result.error, failed: true}
                    : {from: 'worker', text: result.answer, noteId: result.noteId, refused: result.refused},
            ]);
        });
    };

    const answer = useCallback(async (noteId: string, call: () => Promise<string | null>): Promise<void> => {
        setBusy((now) => new Set(now).add(noteId));
        await call();
        setBusy((now) => {
            const next = new Set(now);
            next.delete(noteId);
            return next;
        });
    }, []);
    const actions: MemoryDiffActions = useMemo(
        () => ({
            keep: (id) => void answer(id, () => noteAnswers.keep(id)),
            edit: (id, diff) => void answer(id, () => noteAnswers.edit(id, diff)),
            once: (id) => void answer(id, () => noteAnswers.once(id)),
        }),
        [answer],
    );

    return (
        <section className="dk-section" aria-label={`Talk to ${name}`}>
            <h2 className="wb-heading">Talk to {name}</h2>
            {turns.length > 0 && (
                <ol className="dk-talk" aria-label="Conversation">
                    {turns.map((turn, i) => (
                        <li key={i} className={`dk-turn is-${turn.from}` + (turn.failed ? ' is-failed' : '')}>
                            <span className="dk-turn-text">{turn.text}</span>
                            {turn.noteId && (
                                <TalkMemory noteId={turn.noteId} view={view} busy={busy} actions={actions} />
                            )}
                            {turn.refused && <span className="dk-turn-meta">Not kept: {turn.refused}</span>}
                        </li>
                    ))}
                    {waiting && <li className="dk-turn is-worker is-waiting">{name} is thinking…</li>}
                </ol>
            )}
            <form
                className="dk-talk-form"
                onSubmit={(e) => {
                    e.preventDefault();
                    send();
                }}>
                <input
                    type="text"
                    aria-label={`Tell ${name} something`}
                    placeholder={`Ask ${name}, or tell ${name} how you like it…`}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                />
                <button type="submit" className="sw-btn" aria-disabled={waiting || !text.trim()}>
                    Send
                </button>
            </form>
        </section>
    );
}

/** The memory change an instruction became: the board's block while it waits, then how it was answered. */
function TalkMemory({
    noteId,
    view,
    busy,
    actions,
}: {
    noteId: string;
    view: WorkforceView;
    busy: ReadonlySet<string>;
    actions: MemoryDiffActions;
}): JSX.Element | null {
    const waiting = openNotes(view).find((note) => note.id === noteId);
    if (waiting?.memoryDiff) {
        return (
            <MemoryDiffBlock note={waiting} memoryDiff={waiting.memoryDiff} busy={busy.has(noteId)} actions={actions} />
        );
    }
    const done = view.doneToday.find((note) => note.id === noteId);
    if (!done) return null;
    return <span className="dk-turn-meta">{done.outcome === 'sent' ? 'Kept in memory' : 'Only this once'}</span>;
}

// ── Today and earlier ──

function Today({worker, today}: {worker: JobId; today: readonly Note[]}): JSX.Element {
    const [history, setHistory] = useState<Note[]>([]);
    const stamp = today.map((note) => `${note.id}:${note.state}`).join(',');
    useEffect(() => {
        let live = true;
        void deskCalls.history(worker).then((notes) => {
            if (live) setHistory(notes);
        });
        return () => {
            live = false;
        };
    }, [worker, stamp]);
    const older = earlier(history, today);
    return (
        <>
            <section className="dk-section" aria-label="Today">
                <h2 className="wb-heading">Today</h2>
                {today.length === 0 ? <p className="wb-empty">Nothing yet today.</p> : <NoteRows notes={today} />}
            </section>
            {older.length > 0 && (
                <section className="dk-section" aria-label="Earlier">
                    <h2 className="wb-heading">Earlier</h2>
                    <NoteRows notes={older} />
                </section>
            )}
        </>
    );
}

function NoteRows({notes}: {notes: readonly Note[]}): JSX.Element {
    return (
        <ul className="dk-rows">
            {notes.map((note) => (
                <li key={note.id} className={'dk-row' + (note.state === 'for-you' ? ' is-waiting' : '')}>
                    <span className="dk-dot" aria-hidden="true" />
                    {note.sessionId ? (
                        <button type="button" className="dk-row-title" onClick={() => openNoteSession(note.sessionId!)}>
                            {note.title}
                        </button>
                    ) : (
                        <span className="dk-row-title">{note.title}</span>
                    )}
                    <span className="dk-row-state">{historyState(note, Date.now())}</span>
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
    );
}

// ── Memory ──

function Memory({worker, changedWith}: {worker: JobId; changedWith: readonly Note[]}): JSX.Element {
    const name = jobSpec(worker).name;
    const [files, setFiles] = useState<MemoryFile[] | null>(null);
    const [editing, setEditing] = useState<{file: string; text: string} | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Read again when a memory change was answered (Keep writes the file).
    const stamp = changedWith.length;
    const load = useCallback(() => {
        void deskCalls.memoryFiles(worker).then(setFiles);
    }, [worker]);
    useEffect(load, [load, stamp]);

    const save = (): void => {
        if (!editing || saving) return;
        setSaving(true);
        setError(null);
        void deskCalls.writeMemory(worker, editing.file, editing.text).then((refused) => {
            setSaving(false);
            if (refused) {
                setError(refused);
                return;
            }
            setEditing(null);
            load();
        });
    };

    return (
        <section className="dk-section dk-memory" aria-label="Memory">
            <h2 className="wb-heading">Memory</h2>
            <p className="dk-hint">
                What {name} reads before every look. Edit it here or in any editor; {name} reads it again each time.
            </p>
            {files === null ? null : files.length === 0 ? (
                <p className="wb-empty">No memory files yet.</p>
            ) : (
                files.map((entry) => (
                    <article key={entry.file} className="dk-file" aria-label={entry.file}>
                        <header className="dk-file-head">
                            <code>{entry.file}</code>
                            {editing?.file !== entry.file && (
                                <button
                                    type="button"
                                    className="sw-btn"
                                    aria-label={`Edit ${entry.file}`}
                                    onClick={() => {
                                        setError(null);
                                        setEditing({file: entry.file, text: entry.text});
                                    }}>
                                    Edit
                                </button>
                            )}
                        </header>
                        {editing?.file === entry.file ? (
                            <>
                                <textarea
                                    className="wb-diff-edit dk-file-edit"
                                    aria-label={`${entry.file} text`}
                                    value={editing.text}
                                    rows={Math.min(24, Math.max(6, editing.text.split('\n').length + 1))}
                                    spellCheck={false}
                                    autoFocus
                                    onChange={(e) => setEditing({file: entry.file, text: e.target.value})}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Escape') {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setEditing(null);
                                        } else if (e.key === 'Enter' && e.metaKey) {
                                            e.preventDefault();
                                            save();
                                        }
                                    }}
                                />
                                {error && <p className="dk-error">{error}</p>}
                                <div className="wb-actions">
                                    <button
                                        type="button"
                                        className="sw-btn is-primary"
                                        aria-disabled={saving}
                                        onClick={save}>
                                        Save
                                    </button>
                                    <button type="button" className="sw-btn" onClick={() => setEditing(null)}>
                                        Cancel
                                    </button>
                                </div>
                            </>
                        ) : (
                            <pre className="dk-file-text">{entry.text}</pre>
                        )}
                    </article>
                ))
            )}
        </section>
    );
}

// ── How it works ──

function HowItWorks({worker}: {worker: WorkerView}): JSX.Element {
    const spec = jobSpec(worker.job);
    const Settings = JOB_SETTINGS[worker.job];
    return (
        <section className="dk-section" aria-label={`How ${spec.name} works`}>
            <h2 className="wb-heading">How {spec.name} works</h2>
            <dl className="dk-facts">
                {deskFacts(worker.job).map((fact) => (
                    <div key={fact.label} className="dk-fact">
                        <dt>{fact.label}</dt>
                        <dd>{fact.value}</dd>
                    </div>
                ))}
            </dl>
            {Settings && <Settings worker={worker.job} />}
            <ShareOfWeek worker={worker} />
            <div className="dk-fact">
                <span className="dk-label">Never</span>
                <ul className="dk-never" aria-label="Never">
                    {neverList(worker.job).map((rule) => (
                        <li key={rule}>{rule}</li>
                    ))}
                </ul>
            </div>
        </section>
    );
}

function ShareOfWeek({worker}: {worker: WorkerView}): JSX.Element {
    const [editing, setEditing] = useState(false);
    const fill = shareFill(worker);
    return (
        <div className="dk-share" role="group" aria-label="Share of your week">
            <span className="dk-label">Share of your week</span>
            <div className="dk-share-row">
                <span className="dk-share-value">{shareLabel(worker.share)}</span>
                {!editing && (
                    <button type="button" className="sw-btn" onClick={() => setEditing(true)}>
                        Change share
                    </button>
                )}
            </div>
            {fill !== null && (
                <span className="dk-bar" aria-hidden="true">
                    <span style={{width: `${Math.round(fill * 100)}%`}} />
                </span>
            )}
            <span className="dk-week">This week: {weekLine(worker)}</span>
            {worker.job === 'schedule' && <p className="dk-hint">{SCHEDULE_SHARE_NOTE}</p>}
            {editing && <ShareEditor worker={worker} onDone={() => setEditing(false)} />}
        </div>
    );
}

const CHOICE_LABEL: Readonly<Record<ShareChoice, string>> = {
    percent: 'A share',
    'no-limit': 'No limit',
    today: 'Not metered',
};

function ShareEditor({worker, onDone}: {worker: WorkerView; onDone: () => void}): JSX.Element {
    const choices = shareChoices(worker.job, worker.share);
    const [choice, setChoice] = useState<ShareChoice>(worker.share.kind);
    const [percent, setPercent] = useState(
        worker.share.kind === 'percent' ? String(worker.share.percent) : String(defaultPercent(worker.job)),
    );
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const save = (): void => {
        if (saving) return;
        const share = shareFrom(choice, percent);
        if ('error' in share) {
            setError(share.error);
            return;
        }
        setSaving(true);
        void deskCalls.setShare(worker.job, share).then((refused) => {
            setSaving(false);
            if (refused) setError(refused);
            else onDone();
        });
    };

    return (
        <form
            className="wb-box dk-share-edit"
            onSubmit={(e) => {
                e.preventDefault();
                save();
            }}>
            <div className="dk-choices" role="radiogroup" aria-label="Share">
                {choices.map((entry) => (
                    <label key={entry} className="dk-choice">
                        <input type="radio" name="share" checked={choice === entry} onChange={() => setChoice(entry)} />
                        {CHOICE_LABEL[entry]}
                    </label>
                ))}
            </div>
            {choice === 'percent' && (
                <label>
                    Percent of the week
                    <input
                        type="text"
                        inputMode="decimal"
                        aria-label="Percent of the week"
                        value={percent}
                        autoFocus
                        onChange={(e) => setPercent(e.target.value)}
                    />
                </label>
            )}
            {error && <p className="dk-error">{error}</p>}
            <div className="wb-actions">
                <button type="submit" className="sw-btn is-primary" aria-disabled={saving}>
                    Save share
                </button>
                <button type="button" className="sw-btn" onClick={onDone}>
                    Cancel
                </button>
            </div>
        </form>
    );
}

function defaultPercent(job: JobId): number {
    const share = jobSpec(job).defaultShare;
    return share.kind === 'percent' ? share.percent : 5;
}

// ── Let go ──

function LetGo({worker}: {worker: JobId}): JSX.Element {
    const name = jobSpec(worker).name;
    const [asking, setAsking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    if (!asking) {
        return (
            <div className="dk-let-go">
                <button type="button" className="sw-btn is-warn" onClick={() => setAsking(true)}>
                    Let {name} go
                </button>
            </div>
        );
    }
    return (
        <div className="wb-box dk-let-go" role="group" aria-label={`Let ${name} go`}>
            <p>
                {name}&apos;s notes come off the board and {name}&apos;s sessions are archived. The memory files stay,
                so hiring {name} again remembers.
            </p>
            {error && <p className="dk-error">{error}</p>}
            <div className="wb-actions">
                <button
                    type="button"
                    className="sw-btn is-warn"
                    onClick={() => {
                        void deskCalls.letGo(worker).then((refused) => {
                            if (refused) setError(refused);
                            else closeDesk();
                        });
                    }}>
                    Let go
                </button>
                <button type="button" className="sw-btn" onClick={() => setAsking(false)}>
                    Keep {name}
                </button>
            </div>
        </div>
    );
}
