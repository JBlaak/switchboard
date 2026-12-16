/**
 * A group of sessions sharing a slug.
 *
 * Sessions started from one accepted plan share its slug, and showing them as
 * one collapsible row is what stops a single long-running task from filling
 * the sidebar. A group with something running promotes those to the top and
 * hides the rest behind a "more" toggle, so the live one is always in reach.
 *
 * Which sessions are running is read live, like a row's classes; the group's
 * place, name and members come from the layout.
 */
import {useCallback, useRef, useState} from 'react';
import {projectLabel} from '../../features/sessions/project-label';
import {formatDate} from '../../lib/format';
import {groupDisplayName, rowButtons, splitGroupRows} from '../../state/session-list-layout';
import {useStore} from '../use-store';
import {archiveGroup, expandSlugGroup, snoozeGroup, togglePlanPin, toggleSlugGroup} from './actions';
import {SnoozeMenu} from './SnoozeMenu';
import {headerTarget} from './cursor';
import {HTML} from './markup';
import {ProjectLink} from '../project-page/ProjectLink';
import {SessionItem} from './SessionItem';
import type {JSX} from 'react';
import type {SessionListGroup} from '../../state/session-list-layout';

export function SlugGroup({group, pinned}: {group: SessionListGroup; pinned: boolean}): JSX.Element {
    const el = useRef<HTMLDivElement>(null);
    const {id, slug, sessions, projectPath} = group;
    const expanded = useStore((s) => !!s.sessionList.expandedSlugs[id]);
    const leaving = useStore((s) => !!s.sessionList.leaving[id]);
    const headerCursor = useStore((s) => s.sessionList.cursor === headerTarget(id));
    const moreCursor = useStore((s) => s.sessionList.cursor === 'sgm-' + id);
    const now = useStore((s) => s.sessionList.now);
    // The running ones, as a string so an unrelated poll does not re-render the group.
    const runningIds = useStore((s) =>
        sessions
            .filter((r) => s.view.activePtyIds.has(r.session.sessionId))
            .map((r) => r.session.sessionId)
            .join(' '),
    );
    const running = new Set(runningIds ? runningIds.split(' ') : []);

    const {promoted, rest} = splitGroupRows(sessions, running);
    const newest = sessions[0].session;
    // The members with a snooze of their own; the group's moon snoozes those.
    const snoozable = sessions.filter((r) => rowButtons(r.session).snooze).map((r) => r.session.sessionId);
    const snooze = useRef<HTMLButtonElement>(null);
    const [snoozing, setSnoozing] = useState(false);
    const closeSnooze = useCallback(() => setSnoozing(false), []);

    const className = 'slug-group' + (expanded ? '' : ' collapsed') + (promoted.length ? ' has-promoted' : '');

    return (
        <div ref={el} id={id} className={className} data-leaving={leaving ? '' : undefined}>
            <div
                className={'slug-group-header' + (headerCursor ? ' kbd-cursor' : '')}
                onClick={(e) => {
                    if (
                        (e.target as HTMLElement).closest(
                            '.slug-group-archive-btn, .slug-group-snooze-btn, .slug-group-pin',
                        )
                    )
                        return;
                    toggleSlugGroup(id);
                }}>
                <div className="slug-group-row">
                    <span className="slug-group-expand">
                        <span
                            className={'session-pin slug-group-pin' + (pinned ? ' pinned' : '')}
                            data-testid="plan-pin"
                            title={pinned ? 'Unpin plan' : 'Pin plan to the top'}
                            dangerouslySetInnerHTML={pinned ? HTML.pinFilled : HTML.pinOutline}
                            onClick={(e) => {
                                e.stopPropagation();
                                void togglePlanPin(projectPath, slug, e.currentTarget);
                            }}
                        />
                        <span className="slug-group-arrow" dangerouslySetInnerHTML={HTML.arrow} />
                    </span>
                    <div className="slug-group-info">
                        <div className="slug-group-name">{groupDisplayName(group)}</div>
                        <div className="slug-group-meta">
                            <span className={'slug-group-dot' + (promoted.length ? ' running' : '')} />
                            {projectPath ? (
                                <ProjectLink
                                    path={projectPath}
                                    className={
                                        'session-project' + (projectPath.startsWith('ssh://') ? ' is-remote' : '')
                                    }>
                                    {projectLabel(projectPath)}
                                </ProjectLink>
                            ) : (
                                <span className="session-project">{projectLabel(projectPath)}</span>
                            )}
                            <span className="slug-group-count">{sessions.length} sessions</span>
                            {' ' + formatDate(new Date(newest.modified), now)}
                        </div>
                    </div>
                    {snoozable.length > 0 && (
                        <button
                            ref={snooze}
                            className="slug-group-snooze-btn"
                            title="Snooze all sessions in group"
                            aria-haspopup="menu"
                            aria-expanded={snoozing}
                            onClick={(e) => {
                                e.stopPropagation();
                                setSnoozing(!snoozing);
                            }}>
                            <span className="snooze-moon" dangerouslySetInnerHTML={HTML.moon} />
                        </button>
                    )}
                    {snoozing && snooze.current && (
                        <SnoozeMenu
                            anchor={snooze.current}
                            snoozedUntil={null}
                            onClose={closeSnooze}
                            onPick={(until) => {
                                setSnoozing(false);
                                const moon = snooze.current?.querySelector<HTMLElement>('.snooze-moon');
                                if (until && moon && el.current) snoozeGroup(el.current, id, snoozable, moon, until);
                            }}
                        />
                    )}
                    <button
                        className="slug-group-archive-btn"
                        title="Archive all sessions in group"
                        dangerouslySetInnerHTML={HTML.archive14}
                        onClick={(e) => {
                            e.stopPropagation();
                            if (el.current)
                                archiveGroup(
                                    el.current,
                                    id,
                                    sessions.map((r) => r.session.sessionId),
                                    e.currentTarget,
                                );
                        }}
                    />
                </div>
            </div>
            <div className="slug-group-sessions">
                {promoted.length === 0 ? (
                    sessions.map((row) => <SessionItem key={row.id} row={row} groupId={id} />)
                ) : (
                    <>
                        {promoted.map((row) => (
                            <SessionItem key={row.id} row={row} groupId={id} />
                        ))}
                        {rest.length > 0 && (
                            <>
                                <div
                                    className={'slug-group-more' + (moreCursor ? ' kbd-cursor' : '')}
                                    id={'sgm-' + id}
                                    onClick={() => expandSlugGroup(id)}>
                                    {`+ ${rest.length} more`}
                                </div>
                                <div className="slug-group-older" id={'sgo-' + id}>
                                    {rest.map((row) => (
                                        <SessionItem key={row.id} row={row} groupId={id} />
                                    ))}
                                </div>
                            </>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}
