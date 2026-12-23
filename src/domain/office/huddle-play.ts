/**
 * How the office plays a talk between hires: whoever speaks or is spoken to
 * walks to the huddle, then each line shows over its speaker long enough to
 * read, and when all is said and the work is done everyone walks home.
 *
 * It runs behind the real talk, never the other way round: the work, and the
 * note it leads to, are there as soon as they are done.
 */
import {HUDDLE_SPOTS} from './scene';

/** A talk as the office reads it (`Huddle` in the workforce). */
export interface HuddlePart {
    readonly id: string;
    readonly lead: string;
    readonly lines: readonly {readonly from: string; readonly to: string; readonly text: string}[];
    readonly ended: boolean;
}

/** Where the office is in a talk: the line being said, or waited for. */
export interface HuddlePlay {
    readonly id: string;
    readonly line: number;
}

/** A bubble holds this much of a line; the note has all of it. */
export const BUBBLE_CHARS = 110;

export function bubbleText(text: string): string {
    const line = text.replace(/\s+/g, ' ').trim();
    if (line.length <= BUBBLE_CHARS) return line;
    return line.slice(0, BUBBLE_CHARS - 1).replace(/\s+\S*$/, '') + '…';
}

/** How long a bubble stays: time to read it. */
export function speechMs(text: string): number {
    return Math.min(6000, 1500 + bubbleText(text).length * 40);
}

/** Who is in the huddle by this line, in the order they joined; that is also their spot. */
export function gathered(huddle: HuddlePart, line: number): string[] {
    const said = huddle.lines.slice(0, line + 1);
    return [...new Set(said.flatMap(({from, to}) => [from, to]))].slice(0, HUDDLE_SPOTS.length);
}

/** The talk to play next: the oldest one not played yet. */
export function nextHuddle(huddles: readonly HuddlePart[], played: ReadonlySet<string>): HuddlePart | null {
    return huddles.find((huddle) => !played.has(huddle.id) && huddle.lines.length > 0) ?? null;
}

/** Whether a talk has been played to its end. */
export function playedOut(huddle: HuddlePart, play: HuddlePlay): boolean {
    return huddle.ended && play.line >= huddle.lines.length;
}
