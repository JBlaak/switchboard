/**
 * The Merge manager's page by status (`statusGroups`): each section with
 * anything in it as one panel, its band on top (a tile in the section's tone
 * with its glyph, its name, count and blurb, and Show N / Hide for Drafts),
 * its PRs as rows under it.
 *
 * Every row stands on the same four columns, so they line up down the page:
 * the repository's mark and name, the text, when it merges or its pill, and
 * its actions (one main button and GitHub; the rest are in its side view).
 * A Needs you or Moving row says why under its title (the timeline's now
 * sentence: in its status's tone for Needs you, muted with its status named
 * for Moving), a Moving one with a thin bar for the stretch that runs now.
 * A Waiting or Drafts row is one compact line: its title, a red flag when it
 * conflicts or will, and its pill. The PR's whole timeline is in its side
 * view.
 *
 * A click on a row selects it and opens its side view (`onSelect`); its
 * buttons do their own thing and leave the selection be.
 */
import type {JSX, MouseEvent} from 'react';
import {rowActions} from '../../../domain/merge-manager/page';
import {canLand, notLandedStatus} from '../../../domain/merge-manager/not-landed';
import {untilText, type RowTime} from '../../../domain/merge-manager/times';
import type {PrTimeline} from '../../../domain/merge-manager/pr-timeline';
import {
    notLandedStatusBesideConflict,
    statusInfo,
    type StatusGroup,
    type StatusGroupId,
    type StatusItem,
} from '../../../domain/merge-manager/status';
import type {LandAction} from '../../state/merge-manager-slice';
import {NotLandedLandIt, NotLandedPill} from './NotLandedRow';
import {StagePill} from './StagePill';
import {TimedBar} from './TimedBar';
import {RepoMark} from '../shared/RepoMark';
import {conflictText, expectedClock, needsYouReason, reasonParts, repositoryName} from './status-view';
import {openRowOnGitHub, openRowSession} from './page-actions';

/** What a section's rows need besides themselves: their timelines and expected merges, the selection and the lands under way. */
export interface ItemContext {
    readonly timelineOf: (item: StatusItem) => PrTimeline;
    readonly timeOf: (item: StatusItem) => RowTime | undefined;
    readonly selected: string | null;
    readonly busy: Readonly<Record<string, LandAction>>;
    readonly onSelect: (key: string) => void;
}

/** The sections whose rows say why under their title; the others are compact. */
const REASONED: ReadonlySet<StatusGroupId> = new Set(['needsYou', 'moving']);

export function StatusGroupSection({
    group,
    open,
    onFold,
    context,
}: {
    group: StatusGroup;
    /** Its rows show: always, but for a folded section once unfolded. */
    open: boolean;
    /** Show or Hide, for a section that starts folded. */
    onFold: () => void;
    context: ItemContext;
}): JSX.Element {
    const count = group.items.length;
    return (
        <section
            className={'mm-sec is-tone-' + group.tone + ' is-' + group.id}
            role="group"
            aria-label={group.name}
            data-group={group.id}>
            <div className="mm-band">
                <span className="mm-band-tile" aria-hidden="true">
                    <BandGlyph id={group.id} />
                </span>
                <h2>{group.name}</h2>
                <span className="mm-band-count">{count}</span>
                <span className="mm-band-blurb">{group.blurb}</span>
                {group.folded && (
                    <button type="button" className="sw-btn sw-btn-small mm-band-fold" onClick={onFold}>
                        {open ? 'Hide' : `Show ${count}`}
                    </button>
                )}
            </div>
            {open &&
                group.items.map((item) => (
                    <StatusRow
                        key={item.key}
                        item={item}
                        reasoned={REASONED.has(group.id)}
                        moving={group.id === 'moving'}
                        context={context}
                    />
                ))}
        </section>
    );
}

/** The band's glyph: "!" for Needs you, a spinning arc for Moving, three lines for the rest. */
function BandGlyph({id}: {id: StatusGroupId}): JSX.Element {
    return (
        <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round">
            {id === 'needsYou' ? (
                <path d="M12 5v9M12 19h.01" />
            ) : id === 'moving' ? (
                <path d="M12 4a8 8 0 1 1-8 8" />
            ) : (
                <path d="M5 7h14M5 12h14M5 17h9" />
            )}
        </svg>
    );
}

function StatusRow({
    item,
    reasoned,
    moving,
    context,
}: {
    item: StatusItem;
    /** Says why under its title (Needs you, Moving); compact otherwise. */
    reasoned: boolean;
    /** Its reason muted with its status named, and the live stretch's bar (Moving). */
    moving: boolean;
    context: ItemContext;
}): JSX.Element {
    const selected = context.selected === item.key;
    const status = statusInfo(item.status);
    const {number, title, repository} = item.kind === 'lane' ? item.row : item.pr;
    const draft = item.kind === 'notLanded' && item.pr.isDraft;
    return (
        <div
            role="option"
            aria-selected={selected}
            data-merge-key={item.key}
            className={
                'mm-sr is-tone-' +
                status.tone +
                (reasoned ? ' is-reasoned' : ' is-compact') +
                (selected ? ' is-selected' : '') +
                (draft ? ' is-draft' : '')
            }
            onClick={() => context.onSelect(item.key)}>
            <span className="mm-sr-repo" title={repository}>
                <RepoMark name={repository} size="small" />
                <span>{repositoryName(repository)}</span>
            </span>
            {reasoned ? (
                <ReasonedText item={item} moving={moving} context={context} statusName={status.name} />
            ) : (
                <span className="mm-sr-text">
                    <span className="mm-sr-title">
                        <span className="mm-row-number">#{number}</span> <span className="mm-sr-words">{title}</span>
                        <Author item={item} />
                        <ConflictChip item={item} />
                    </span>
                </span>
            )}
            {reasoned ? (
                <Eta time={context.timeOf(item)} />
            ) : (
                <span className="mm-sr-pill">
                    <Pill item={item} />
                </span>
            )}
            <RowActions item={item} busy={context.busy[item.key] === 'land'} />
        </div>
    );
}

/** A Needs you or Moving row's text: its title, why under it, and (Moving) the live stretch's bar. */
function ReasonedText({
    item,
    moving,
    context,
    statusName,
}: {
    item: StatusItem;
    moving: boolean;
    context: ItemContext;
    statusName: string;
}): JSX.Element {
    const timeline = context.timelineOf(item);
    const {number, title} = item.kind === 'lane' ? item.row : item.pr;
    const reason = reasonParts(statusName, timeline.now);
    return (
        <span className="mm-sr-text">
            <span className="mm-sr-title">
                <span className="mm-row-number">#{number}</span> <span className="mm-sr-words">{title}</span>
                <Author item={item} />
            </span>
            {moving ? (
                <span className="mm-sr-reason">
                    <b>{reason.lead}</b>
                    {reason.rest}
                </span>
            ) : (
                <span className="mm-sr-reason">{needsYouReason(timeline.now)}</span>
            )}
            {moving && timeline.live && (
                <TimedBar
                    className="mm-sr-bar"
                    timing={timeline.live.timing}
                    seenKey={`${item.key}|${timeline.live.after}`}
                />
            )}
        </span>
    );
}

/** "by @sam" after the title of a landed PR someone else opened. */
function Author({item}: {item: StatusItem}): JSX.Element | null {
    const contributor = item.kind === 'lane' ? item.row.landed.contributor : undefined;
    return contributor ? <span className="mm-sr-author">by @{contributor.login}</span> : null;
}

/** When it merges, "~14:52", with how long until in its tooltip; empty when it has no time. */
function Eta({time}: {time: RowTime | undefined}): JSX.Element {
    return (
        <span className={'mm-sr-eta' + (time?.rough ? ' is-rough' : '')} title={time ? untilText(time) : undefined}>
            {time ? expectedClock(time) : ''}
        </span>
    );
}

/** The red flag after a compact row's title: it conflicts with its base now, or will with the trunk. */
function ConflictChip({item}: {item: StatusItem}): JSX.Element | null {
    const flag = conflictText(item.conflict);
    if (!flag) return null;
    return (
        <span className="mm-conflict" title={flag.title}>
            <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true">
                <path d="M3 12h6M15 12h6M7 8l4 4-4 4M17 8l-4 4 4 4" />
            </svg>
            {flag.text}
        </span>
    );
}

/** A compact row's pill: a landed PR's stage, a not landed PR's status beside its conflict (the flag says that). */
function Pill({item}: {item: StatusItem}): JSX.Element {
    return item.kind === 'lane' ? (
        <StagePill row={item.row} />
    ) : (
        <NotLandedPill status={notLandedStatusBesideConflict(item.pr)} />
    );
}

/** A row's actions: its one main button, and GitHub as an icon; the rest are in its side view. */
function RowActions({item, busy}: {item: StatusItem; busy: boolean}): JSX.Element {
    const github = item.kind === 'lane' ? item.row : item.pr;
    let main: JSX.Element | null = null;
    if (item.kind === 'notLanded') {
        if (canLand(item.pr))
            main = <NotLandedLandIt pr={item.pr} primary={notLandedStatus(item.pr) === 'ready'} busy={busy} />;
    } else {
        const {row} = item;
        const label = rowActions(row).open.kind === 'errand' ? 'Open errand' : 'Open session';
        main = (
            <button
                type="button"
                className="sw-btn sw-btn-small"
                title={`${label} (↵)`}
                onClick={(e: MouseEvent) => {
                    e.stopPropagation();
                    void openRowSession(row);
                }}>
                {label}
            </button>
        );
    }
    return (
        <span className="mm-acts mm-sr-acts">
            {main}
            <button
                type="button"
                className="sw-btn sw-btn-small is-ghost mm-sr-github"
                aria-label="Open on GitHub"
                title="Open on GitHub (O)"
                onClick={(e: MouseEvent) => {
                    e.stopPropagation();
                    openRowOnGitHub(github);
                }}>
                <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden="true">
                    <path d="M14 3h7v7M10 14 21 3M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5" />
                </svg>
            </button>
        </span>
    );
}
