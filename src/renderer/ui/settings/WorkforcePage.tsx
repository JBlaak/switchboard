/**
 * Settings › Workforce (#579, decisions #559–#561, #564): the one place a
 * new job is hired.
 *
 * - The workforce cap: every worker stops when the week passes it (no-limit
 *   workers excepted).
 * - The new jobs, each with its figure, what it does, what it reads, its
 *   never-list and its share; Hire asks its three questions (each can be
 *   skipped) and seeds its memory with the answers. The first new hire says
 *   the office comes with it.
 * - A hired job: Open desk and Let go (the desk's own Let go call).
 * - The managers: hired by their own switch, with a link to it; never a Hire
 *   button. A hired one has Open desk too: the office opens its own page.
 *
 * Like Phone access and the Bug manager, nothing here waits for Save: every
 * control acts at once, through main, which pushes the new workforce view.
 */
import {useEffect, useState} from 'react';
import {MANAGER_JOBS, NEW_JOBS, jobSpec} from '../../../domain/workforce/catalogue';
import {shareLabel} from '../../../domain/workforce/desk';
import {jobDoes, jobNeeds, managerSwitch, officeLine, switchesOf} from '../../../domain/workforce/hiring';
import {seedQuestions} from '../../../domain/workforce/memory';
import {DEFAULT_WORKFORCE_CAP} from '../../../domain/workforce/budget';
import {useStore} from '../use-store';
import {PatchFigure} from '../office/PatchFigure';
import {deskCalls} from '../workforce/desk-actions';
import {hireWorker, openDeskFromSettings, openSwitchPlace, setWorkforceCap, workforceCap} from './workforce-actions';
import type {JSX} from 'react';
import type {JobId, ManagerJob, NewJob} from '../../../domain/workforce/catalogue';
import type {WorkerView} from '../../../domain/workforce/view';

export function WorkforcePage({tasksUrlSet}: {tasksUrlSet: boolean}): JSX.Element {
    const workers = useStore((state) => state.workforce.view.workers);
    const hired = workers.map((worker) => worker.job);
    const [hiring, setHiring] = useState<NewJob | null>(null);

    return (
        <div className="wf-settings" id="sv-workforce">
            <div className="settings-section">
                <div className="settings-section-title">Workforce</div>
                <div className="settings-section-note">
                    Patches that work for you without being asked: they look for work, prepare it and put a note on the
                    board for your yes. A new job is off until you hire it. With none hired, Switchboard stays as it is.
                    Everything on this page applies at once.
                </div>
                <CapField />
            </div>

            <section className="settings-section" aria-label="New jobs">
                <div className="settings-section-title">New jobs</div>
                <ul className="wf-rows">
                    {NEW_JOBS.map((job) => (
                        <NewJobRow
                            key={job}
                            job={job}
                            worker={workers.find((worker) => worker.job === job) ?? null}
                            hired={hired}
                            hiring={hiring === job}
                            tasksUrlSet={tasksUrlSet}
                            onHire={() => setHiring(job)}
                            onDone={() => setHiring(null)}
                        />
                    ))}
                </ul>
            </section>

            <section className="settings-section" aria-label="Managers">
                <div className="settings-section-title">Managers</div>
                <div className="settings-section-note">Each manager is hired by its own switch.</div>
                <ul className="wf-rows">
                    {MANAGER_JOBS.map((job) => (
                        <ManagerRow
                            key={job}
                            job={job}
                            worker={workers.find((worker) => worker.job === job) ?? null}
                            hired={hired}
                        />
                    ))}
                </ul>
            </section>
        </div>
    );
}

// ── The cap ──

function CapField(): JSX.Element {
    const [cap, setCap] = useState<number | null | undefined>(undefined);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        void workforceCap().then((stored) => live && setCap(stored === undefined ? DEFAULT_WORKFORCE_CAP : stored));
        return () => {
            live = false;
        };
    }, []);

    const value = cap ?? DEFAULT_WORKFORCE_CAP;
    const commit = (next: number): void => {
        setError(null);
        void setWorkforceCap(next).then((refused) => refused && setError(refused));
    };

    return (
        <div className="settings-field">
            <div className="settings-field-info">
                <label className="settings-label" htmlFor="sv-workforce-cap">
                    Stop all workers when the week passes
                </label>
                <div className="settings-description">
                    Your whole subscription week, sessions included. Each worker has its own share; a worker with no
                    limit keeps going past this cap.
                    {error && <span className="settings-warning">{error}</span>}
                </div>
            </div>
            <div className="settings-field-control wf-cap">
                <input
                    type="range"
                    id="sv-workforce-cap"
                    min={5}
                    max={90}
                    step={5}
                    value={value}
                    disabled={cap === undefined}
                    onChange={(event) => setCap(Number(event.target.value))}
                    onPointerUp={(event) => commit(Number((event.target as HTMLInputElement).value))}
                    onKeyUp={(event) => commit(Number((event.target as HTMLInputElement).value))}
                />
                <span className="wf-cap-value" aria-hidden="true">
                    {value}%
                </span>
            </div>
        </div>
    );
}

// ── A new job ──

function JobFacts({job}: {job: JobId}): JSX.Element {
    const {name, never} = jobSpec(job);
    return (
        <dl className="wf-facts">
            <dt>Reads</dt>
            <dd>{jobNeeds(job)}</dd>
            <dt>Never</dt>
            <dd>
                <ul className="wf-never" aria-label={`What ${name} never does`}>
                    {never.map((line) => (
                        <li key={line}>{line}</li>
                    ))}
                </ul>
            </dd>
        </dl>
    );
}

function NewJobRow({
    job,
    worker,
    hired,
    hiring,
    tasksUrlSet,
    onHire,
    onDone,
}: {
    job: NewJob;
    worker: WorkerView | null;
    hired: readonly JobId[];
    hiring: boolean;
    tasksUrlSet: boolean;
    onHire: () => void;
    onDone: () => void;
}): JSX.Element {
    const spec = jobSpec(job);
    const share = worker ? shareLabel(worker.share) : `${shareLabel(spec.defaultShare)} by default`;
    return (
        <li
            className={worker ? 'wf-row is-hired' : 'wf-row'}
            aria-label={`${spec.name} · ${spec.title}`}
            data-testid={`workforce-row-${job}`}>
            <div className="wf-row-main">
                <span className="wf-figure">
                    <PatchFigure kind={job} size={56} shadow={false} />
                </span>
                <div className="wf-row-text">
                    <span className="wf-name">
                        {spec.name} <span className="wf-title">· {spec.title}</span>
                    </span>
                    <span className="wf-does">{jobDoes(job)}</span>
                    <JobFacts job={job} />
                    {job === 'runner' && !tasksUrlSet && (
                        <span className="settings-warning wf-needs-warning">
                            No Tasks URL yet: {spec.name} has nothing to pick up until it is set under Integrations.
                        </span>
                    )}
                </div>
                <span className="wf-share">{share}</span>
                <div className="wf-row-actions">
                    {worker ? (
                        <HiredActions job={job} />
                    ) : (
                        !hiring && (
                            <button type="button" className="pa-btn" onClick={onHire}>
                                Hire {spec.name}
                            </button>
                        )
                    )}
                </div>
            </div>
            {hiring && !worker && <HireStep job={job} hired={hired} onDone={onDone} />}
        </li>
    );
}

function HiredActions({job}: {job: NewJob}): JSX.Element {
    const {name} = jobSpec(job);
    const [asking, setAsking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    if (asking) {
        return (
            <div className="wf-let-go" role="group" aria-label={`Let ${name} go`}>
                <p>
                    {name}&apos;s notes come off the board and {name}&apos;s sessions are archived. The memory stays, so
                    hiring {name} again remembers.
                </p>
                {error && <p className="settings-warning">{error}</p>}
                <div className="wf-buttons">
                    <button
                        type="button"
                        className="pa-btn pa-btn-danger"
                        onClick={() => {
                            void deskCalls.letGo(job).then((refused) => {
                                if (refused) setError(refused);
                                else setAsking(false);
                            });
                        }}>
                        Let go
                    </button>
                    <button type="button" className="pa-btn" onClick={() => setAsking(false)}>
                        Keep {name}
                    </button>
                </div>
            </div>
        );
    }
    return (
        <div className="wf-buttons">
            <span className="wf-hired">Hired</span>
            <button type="button" className="pa-btn" onClick={() => openDeskFromSettings(job)}>
                Open desk
            </button>
            <button type="button" className="pa-btn pa-btn-danger" onClick={() => setAsking(true)}>
                Let go
            </button>
        </div>
    );
}

/** Hiring: the job's three questions, each skippable, then Hire. */
function HireStep({job, hired, onDone}: {job: NewJob; hired: readonly JobId[]; onDone: () => void}): JSX.Element {
    const spec = jobSpec(job);
    const questions = seedQuestions(job);
    const [answers, setAnswers] = useState<string[]>(['', '', '']);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const office = officeLine(job, hired);

    const hire = async (): Promise<void> => {
        if (busy) return;
        setBusy(true);
        setError(null);
        const refused = await hireWorker(job, answers);
        setBusy(false);
        if (refused) setError(refused);
        else onDone();
    };

    return (
        <div className="wf-hire" role="group" aria-label={`Hiring ${spec.name}`}>
            <span className="wf-hire-title">
                Hiring {spec.name} · {spec.title}
            </span>
            <p className="wf-hire-note">
                Three questions start {spec.name}&apos;s memory. Skip any you like; you can tell {spec.name} more at the
                desk later.
            </p>
            {questions.map((question, i) => (
                <label key={question} className="wf-question">
                    <span>{question}</span>
                    <textarea
                        className="settings-input settings-textarea wf-answer"
                        rows={2}
                        value={answers[i]}
                        placeholder="Skip"
                        onChange={(event) => {
                            const value = event.target.value;
                            setAnswers((before) => before.map((answer, at) => (at === i ? value : answer)));
                        }}
                    />
                </label>
            ))}
            {office && <p className="wf-office-line">{office}</p>}
            {error && <p className="settings-warning">{error}</p>}
            <div className="wf-buttons">
                <button type="button" className="pa-btn wf-primary" disabled={busy} onClick={() => void hire()}>
                    Hire {spec.name}
                </button>
                <button type="button" className="pa-btn" disabled={busy} onClick={onDone}>
                    Not now
                </button>
            </div>
        </div>
    );
}

// ── A manager ──

function ManagerRow({
    job,
    worker,
    hired,
}: {
    job: ManagerJob;
    worker: WorkerView | null;
    hired: readonly JobId[];
}): JSX.Element {
    const spec = jobSpec(job);
    const on = worker !== null;
    const info = managerSwitch(job, switchesOf(hired));
    return (
        <li
            className={on ? 'wf-row is-hired' : 'wf-row'}
            aria-label={`${spec.name} · ${spec.title}`}
            data-testid={`workforce-row-${job}`}>
            <div className="wf-row-main">
                <span className="wf-figure">
                    <PatchFigure kind={job} size={56} shadow={false} />
                </span>
                <div className="wf-row-text">
                    <span className="wf-name">
                        {spec.name} <span className="wf-title">· {spec.title}</span>
                    </span>
                    <span className="wf-does">{jobDoes(job)}</span>
                    <span className="wf-switch">{info.line}</span>
                </div>
                <span className="wf-share">{worker ? shareLabel(worker.share) : ''}</span>
                <div className="wf-row-actions">
                    {on && (
                        <button type="button" className="pa-btn" onClick={() => openDeskFromSettings(job)}>
                            Open desk
                        </button>
                    )}
                    <button type="button" className="pa-btn" onClick={() => openSwitchPlace(info.place)}>
                        {info.link}
                    </button>
                </div>
            </div>
        </li>
    );
}
