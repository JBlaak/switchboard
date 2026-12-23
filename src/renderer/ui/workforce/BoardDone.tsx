/**
 * The board's Done today: what each worker finished since midnight, grouped
 * by worker, and the chosen one in full beside it: what went out word for
 * word, your reason when you said no, Paz's closing note, a schedule's
 * report, and where to look further.
 */
import {clock} from '../../../domain/workforce/board';
import {doneLinks} from '../../../domain/workforce/done';
import {durationText} from '../../../domain/merge-manager/times';
import {BlockMarkdown} from '../grill/Markdown';
import {openMergeManager} from '../merge-manager/page-actions';
import {openScheduleManager} from '../schedule-manager/actions';
import {openReview} from '../review/review-actions';
import {PatchFigure} from '../office/PatchFigure';
import {BoardRow, MadeBy} from './BoardList';
import {NoteOutput, Output} from './NoteOutput';
import {openNoteSession} from './board-actions';
import type {JSX} from 'react';
import type {DoneGroup, DoneItem, DoneLink} from '../../../domain/workforce/done';
import type {WorkView} from '../../../domain/workforce/view';

export function openDoneLink(link: DoneLink): void {
    switch (link.kind) {
        case 'url':
            void window.api.openExternal(link.url);
            break;
        case 'review':
            openReview(link.noteId);
            break;
        case 'session':
            openNoteSession(link.sessionId);
            break;
        case 'merge':
            openMergeManager(link.key);
            break;
        case 'schedule':
            openScheduleManager(link.key);
            break;
    }
}

export function BoardDone({
    groups,
    nothing,
    open,
    onOpen,
}: {
    groups: readonly DoneGroup[];
    /** Who has nothing to show today, in a line. */
    nothing: string | null;
    open: DoneItem | null;
    onOpen(id: string): void;
}): JSX.Element {
    return (
        <div className="wb-panes">
            <section className="wb-list" aria-label="Done today">
                {groups.map((group) => (
                    <section key={group.worker} aria-label={group.name}>
                        <header className="wb-group">
                            <PatchFigure kind={group.worker} size={28} shadow={false} />
                            <h2>{group.name}</h2>
                            <span>{group.summary}</span>
                        </header>
                        <ul className="wb-items">
                            {group.items.map((item) => (
                                <li key={item.id}>
                                    <BoardRow
                                        id={item.id}
                                        current={item.id === open?.id}
                                        meta={clock(item.at)}
                                        pill={<Outcome item={item} />}
                                        title={item.title}
                                        line={item.line}
                                        onOpen={onOpen}
                                    />
                                </li>
                            ))}
                        </ul>
                    </section>
                ))}
                {groups.length === 0 && <p className="wb-empty">Nothing yet today.</p>}
                {nothing && <p className="wb-quiet">{nothing}</p>}
            </section>
            {open && <DoneReader key={open.id} item={open} />}
        </div>
    );
}

function Outcome({item}: {item: DoneItem}): JSX.Element {
    return <span className={`wb-pill is-${item.tone}`}>{item.outcome}</span>;
}

function DoneReader({item}: {item: DoneItem}): JSX.Element {
    const links = doneLinks(item);
    return (
        <article className="wb-note" aria-label={item.title}>
            <div className="wb-read">
                <MadeBy worker={item.worker} when={clock(item.at)}>
                    <Outcome item={item} />
                </MadeBy>
                <h2 className="wb-note-title">{item.title}</h2>
                <Made item={item} />
            </div>
            {links.length > 0 && (
                <footer className="wb-answer">
                    <div className="wb-actions">
                        {links.map((link, i) => (
                            <button
                                key={link.label}
                                type="button"
                                className={'sw-btn' + (i === 0 ? ' is-primary' : '')}
                                onClick={() => openDoneLink(link)}>
                                {link.label}
                            </button>
                        ))}
                    </div>
                </footer>
            )}
        </article>
    );
}

function Made({item}: {item: DoneItem}): JSX.Element {
    const {source} = item;
    switch (source.kind) {
        case 'merged':
            return (
                <p className="wb-note-detail">
                    Landed at {clock(source.pr.landedAt)} and merged at {clock(item.at)}, after{' '}
                    {durationText(item.at - source.pr.landedAt)}, in {source.pr.repository}.
                </p>
            );
        case 'run':
            return (
                <>
                    {source.run.reason && <p className="wb-note-detail">{source.run.reason}</p>}
                    {source.run.startedAt !== null && source.run.endedAt !== null && (
                        <p className="wb-note-detail">
                            Started at {clock(source.run.startedAt)} and took{' '}
                            {durationText(source.run.endedAt - source.run.startedAt)}.
                        </p>
                    )}
                    {source.run.report && (
                        <Output what="The report">
                            <BlockMarkdown text={source.run.report} />
                        </Output>
                    )}
                </>
            );
        case 'work':
            return <WorkSaid work={source.work} />;
        case 'note':
            return (
                <>
                    {source.note.reason && source.note.outcome === 'dropped' && (
                        <p className="wb-note-detail">Your reason: {source.note.reason}</p>
                    )}
                    {source.note.detail && <p className="wb-note-detail">{source.note.detail}</p>}
                    {source.work && <WorkSaid work={source.work} />}
                    <NoteOutput note={source.note} />
                </>
            );
    }
}

/** What came of work a yes started, in the worker's own closing words. */
function WorkSaid({work}: {work: WorkView}): JSX.Element {
    if (work.state === 'running') return <p className="wb-note-detail">Working on it since {clock(work.startedAt)}.</p>;
    if (work.state === 'stopped') return <p className="wb-note-detail">Stopped: {work.said}.</p>;
    return (
        <Output what={work.nothing ? 'Why nothing was needed' : 'What was done'}>
            <BlockMarkdown text={work.said || 'No closing note.'} />
        </Output>
    );
}
