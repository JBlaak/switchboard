/**
 * What the Merge manager's page by status says in words: the clock and the
 * repository's short name, a parked flag's cloth on Coming up, a lane's facts
 * beside its track, its not landed counts, the timeline's footer, the time
 * pins under the blocks, a Moving row's reason, a row's conflict flag and
 * the folded section the selection unfolds.
 *
 * Pure, so it is tested in node; the page draws it.
 */
import {laneKindLabel, type PageLane} from '../../../domain/merge-manager/page';
import {durationText, type LaneTimes, type Timeline, type TimelineFlag} from '../../../domain/merge-manager/times';
import type {ConflictFlag, StatusCount, StatusGroup, StatusGroupId} from '../../../domain/merge-manager/status';

/** "14:02", in the local time. */
export function clock(at: number): string {
    return new Date(at).toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'});
}

/** "switchboard" for `movelab/switchboard`. */
export function repositoryName(repository: string): string {
    return repository.split('/').pop() ?? repository;
}

/** An expected merge: "~14:52", or "≈14:50" when rough. */
export function expectedClock(time: {readonly at: number; readonly rough: boolean}): string {
    return (time.rough ? '≈' : '~') + clock(time.at);
}

// ── Coming up ──

const FLAG_SIGN: Record<TimelineFlag['tone'], string> = {needsYou: '!', fixing: '↻', held: '‖', untimed: '?'};

/** A parked flag's cloth: "! #498" for one, "! 3" for several. */
export function flagText(flag: TimelineFlag): string {
    const what = flag.numbers.length === 1 ? '#' + flag.numbers[0] : String(flag.numbers.length);
    return `${FLAG_SIGN[flag.tone]} ${what}`;
}

/** What sits under a lane's name on Coming up, and the whole of it as a tooltip. */
export interface LaneFacts {
    /** "Switchboard lane · CI ~11 min · clear by ~14:52". */
    readonly line: string;
    /** "updating the head loses its approval"; null where it does not. */
    readonly warning: string | null;
    readonly title: string;
}

export function laneFacts(lane: PageLane | undefined, times: LaneTimes | undefined): LaneFacts {
    const kind = lane ? laneKindLabel(lane.kind) : null;
    const ci = times?.runMs != null ? `CI ~${durationText(times.runMs)}` : null;
    const clear = times?.clearsAt != null ? `clear by ~${clock(times.clearsAt)}` : null;
    const warning = lane?.approvalLostOnPush ? 'updating the head loses its approval' : null;
    const line = lane
        ? [kind, ci, clear].filter((part): part is string => part !== null).join(' · ')
        : 'nothing landed yet';
    const title = [
        lane?.repository ?? null,
        kind,
        ci ? ci + ' (the median of its recent green runs)' : null,
        clear,
        warning ? 'A push to a PR here dismisses its approval or needs a new one' : null,
    ]
        .filter((part): part is string => part !== null)
        .join('\n');
    return {line, warning, title};
}

/** "1 ready to land", "2 waiting on review": a lane's not landed counts, lower-case. */
export function countText(count: StatusCount): string {
    const name = count.name.toLowerCase();
    if (count.count === 1 && count.id === 'drafts') return `1 ${name.slice(0, -1)}`;
    return `${count.count} ${name}`;
}

/** A time pin under a block's end. */
export interface TimePin {
    readonly key: string;
    readonly at: number;
    readonly text: string;
}

/**
 * The pins under a track's blocks, left to right, each at its block's end;
 * one closer than `minGap` (a fraction of the width) to the last pin kept is
 * left out, so they never write over each other.
 */
export function timePins(
    blocks: readonly {readonly key: string; readonly end: number}[],
    times: LaneTimes | undefined,
    minGap = 0.07,
): TimePin[] {
    const pins: TimePin[] = [];
    for (const block of [...blocks].sort((a, b) => a.end - b.end)) {
        const time = times?.rows.get(block.key);
        if (!time) continue;
        const last = pins[pins.length - 1];
        if (last && block.end - last.at < minGap) continue;
        pins.push({key: block.key, at: block.end, text: expectedClock(time)});
    }
    return pins;
}

/** The parts of Coming up's footer: "3 landed: next ~14:20, all by ~15:40", "2 parked", "1 without a time", "+ 4 not landed". */
export interface ComingUpFooter {
    readonly landed: string | null;
    readonly parked: string | null;
    readonly untimed: string | null;
    readonly notLanded: string | null;
}

export function comingUpFooter(
    line: Timeline,
    times: ReadonlyMap<string, LaneTimes>,
    notLanded: number,
): ComingUpFooter {
    const timed = [...times.values()].flatMap((lane) => [...lane.rows.values()]);
    const next = timed.length > 0 ? Math.min(...timed.map((time) => time.at)) : null;
    const ends = [...times.values()].map((lane) => lane.clearsAt).filter((at): at is number => at !== null);
    const last = ends.length > 0 ? Math.max(...ends) : null;
    const flagged = (untimed: boolean): number =>
        line.tracks.reduce(
            (sum, track) =>
                sum +
                track.flags
                    .filter((flag) => (flag.tone === 'untimed') === untimed)
                    .reduce((n, flag) => n + flag.keys.length, 0),
            0,
        );
    const parked = flagged(false);
    const untimed = flagged(true);
    const landed =
        timed.length > 0 && next !== null
            ? `${timed.length} landed: next ~${clock(next)}` +
              (last !== null && last > next ? `, all by ~${clock(last)}` : '')
            : null;
    return {
        landed,
        parked: parked > 0 ? `${parked} parked` : null,
        untimed: untimed > 0 ? `${untimed} without a time` : null,
        notLanded: notLanded > 0 ? `+ ${notLanded} not landed` : null,
    };
}

// ── The sections ──

/** A row's conflict flag: its words and the tooltip that says what comes of it. */
export interface ConflictText {
    /** "conflicts", "will conflict". */
    readonly text: string;
    readonly title: string;
}

/** The flag after a waiting or draft row's title; null for a PR without a conflict. */
export function conflictText(flag: ConflictFlag): ConflictText | null {
    switch (flag) {
        case 'now':
            return {
                text: 'conflicts',
                title: 'Conflicts with its base. Once landed, a fix errand solves it at the head of its lane.',
            };
        case 'will':
            return {
                text: 'will conflict',
                title: 'A test rebase found it will conflict with the trunk. A fix errand solves it when it reaches the head.',
            };
        case null:
            return null;
    }
}

/** A Moving row's reason: its status named in bold (`lead`), then the now sentence (`rest`). */
export interface ReasonParts {
    readonly lead: string;
    readonly rest: string;
}

/**
 * "Checks running" + "approved by ann" → lead "Checks running", rest " · approved
 * by ann"; a now sentence that already starts with the status's name gives that
 * start as the lead, so it is not said twice.
 */
export function reasonParts(statusName: string, now: string): ReasonParts {
    if (now.toLowerCase().startsWith(statusName.toLowerCase())) {
        return {lead: now.slice(0, statusName.length), rest: now.slice(statusName.length)};
    }
    return {lead: statusName, rest: ' · ' + now};
}

/**
 * A Needs you row's reason: its now sentence without a leading "Needs you: ",
 * which the section's name already says ("Needs you: the fix errand asked …"
 * → "The fix errand asked …").
 */
export function needsYouReason(now: string): string {
    const rest = now.replace(/^needs you:\s*/i, '');
    return rest === now ? now : rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** The folded section the selection is in, which unfolds to show it; null when it is in none. */
export function foldedGroupOf(groups: readonly StatusGroup[], key: string | null): StatusGroupId | null {
    if (!key) return null;
    return groups.find((group) => group.folded && group.items.some((item) => item.key === key))?.id ?? null;
}
