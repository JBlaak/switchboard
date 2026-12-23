/**
 * Plays the hires' talks in the office, one after another (`huddle-play`).
 *
 * It follows the real talk from behind and never holds it up. A talk that
 * was over before the office was looked at is not played, nor one that came
 * and went while the window was unseen; a break ends the one going.
 */
import {useEffect, useRef, useState} from 'react';
import {bubbleText, gathered, nextHuddle, playedOut, speechMs} from '../../../domain/office/huddle-play';
import type {HuddlePart, HuddlePlay} from '../../../domain/office/huddle-play';

export interface HuddleScene {
    /** Who is called to the huddle, in the order of its spots. */
    members: readonly string[];
    speech: {workerId: string; text: string} | null;
    /** Whether this worker leads a talk that still has to be played. */
    leads(workerId: string): boolean;
}

const NOBODY: readonly string[] = [];

export function useHuddlePlay(
    huddles: readonly HuddlePart[],
    options: {
        still: boolean;
        onBreak: boolean;
        /** Whether a worker stands in the huddle; true for one that is not in the office, who is not waited for. */
        isThere(workerId: string): boolean;
    },
): HuddleScene {
    const {still, onBreak, isThere} = options;
    const [play, setPlay] = useState<HuddlePlay | null>(null);
    const [played] = useState(() => new Set(huddles.filter((huddle) => huddle.ended).map((huddle) => huddle.id)));
    const seenStill = useRef(false);

    useEffect(() => {
        if (onBreak) {
            for (const huddle of huddles) played.add(huddle.id);
            setPlay(null);
            return;
        }
        if (still) {
            seenStill.current = true;
            return;
        }
        if (seenStill.current) {
            // Back in view: what ended meanwhile is not played again, but the one it was in goes on.
            seenStill.current = false;
            for (const huddle of huddles) if (huddle.ended && huddle.id !== play?.id) played.add(huddle.id);
        }
        if (!play) {
            const next = nextHuddle(huddles, played);
            if (next) setPlay({id: next.id, line: 0});
            return;
        }
        const huddle = huddles.find((one) => one.id === play.id);
        if (huddle && !playedOut(huddle, play)) return;
        played.add(play.id);
        setPlay(null);
    }, [huddles, played, play, still, onBreak]);

    const huddle = play ? huddles.find((one) => one.id === play.id) : undefined;
    const line = huddle?.lines[play!.line] ?? null;
    const speaking = line !== null && isThere(line.from) && isThere(line.to);
    const text = line?.text ?? '';

    useEffect(() => {
        if (!speaking || still) return;
        const timer = setTimeout(() => setPlay((now) => now && {...now, line: now.line + 1}), speechMs(text));
        return () => clearTimeout(timer);
    }, [speaking, still, text, play?.id, play?.line]);

    const last = huddle?.lines[huddle.lines.length - 1];
    const thinking = huddle && !line && !huddle.ended && last ? {workerId: last.to, text: '…'} : null;
    return {
        members: huddle ? gathered(huddle, play!.line) : NOBODY,
        speech: line && speaking ? {workerId: line.from, text: bubbleText(line.text)} : thinking,
        leads: (workerId) => huddles.some((one) => one.lead === workerId && !played.has(one.id)),
    };
}
