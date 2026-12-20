/**
 * A Patch on one earned walk (#572), played with the Web Animations API.
 *
 * Walks to the board with a note, to the cooler for water, or in from the
 * door when newly hired. The way and its frames are the walk planner's
 * (`domain/office/walk`); this plays them in phases, out, the stay (two hops
 * sticking the note up, or sips) and back, each phase's animations holding
 * their last frame until the next starts. `paused` holds whatever is playing,
 * and a walker that unmounts (a break, the office put away) cancels its
 * animations. With reduced motion there are no hops: the Patch fades out at
 * its desk and in where it is going, and back.
 */
import {useEffect, useRef} from 'react';
import {WALK_GRAPH, deskNode} from '../../../domain/office/scene';
import {
    FADE_MS,
    facingFrames,
    fadeFrames,
    hopFrames,
    moveFrames,
    planWalk,
    shadowFrames,
} from '../../../domain/office/walk';
import {FEET, PatchFigure, figureHeight} from './PatchFigure';
import {OfficeTag} from './OfficeTag';
import type {JSX} from 'react';
import type {OfficeJob, Point} from '../../../domain/office/scene';
import type {Frame, Walk} from '../../../domain/office/walk';
import type {OfficeWorker, WalkKind} from '../../../domain/office/model';

/** How big a worker Patch is drawn, in scene px. */
export const FIGURE_SIZE = 106;

/** How long a Patch stays at the board (sticking its note up) and at the cooler (two sips). */
const BOARD_STAY_MS = 1500;
const WATER_STAY_MS = 2600;

const STICK_FRAMES: Frame[] = [
    {offset: 0, transform: 'none'},
    ...[0.35, 0.95].flatMap((at) => [
        {offset: at / 1.5, transform: 'none'},
        {offset: (at + 0.15) / 1.5, transform: 'translateY(-20px) scale(0.94, 1.08)'},
        {offset: (at + 0.3) / 1.5, transform: 'translateY(0) scale(1.1, 0.9)'},
    ]),
    {offset: 1, transform: 'none'},
];

const SIP_FRAMES: Frame[] = [
    [0, 'none'],
    [0.5, 'none'],
    [0.8, 'rotate(-9deg)'],
    [1.4, 'rotate(-9deg)'],
    [1.7, 'none'],
    [2.0, 'rotate(-9deg)'],
    [2.5, 'none'],
    [2.6, 'none'],
].map(([at, transform]) => ({offset: (at as number) / 2.6, transform: transform as string}));

export interface WalkerProps {
    worker: OfficeWorker;
    job: OfficeJob;
    seat: Point;
    kind: WalkKind;
    paused: boolean;
    reducedMotion: boolean;
    /** At the board: the note is up. */
    onStuck(): void;
    /** At the cooler, drinking (true) or done (false). */
    onDrinking(drinking: boolean): void;
    onDone(): void;
}

function translateOnly(frames: Frame[]): Frame[] {
    return frames.map(({zIndex: _z, ...rest}) => rest as Frame);
}

export function Walker({
    worker,
    job,
    seat,
    kind,
    paused,
    reducedMotion,
    onStuck,
    onDrinking,
    onDone,
}: WalkerProps): JSX.Element {
    const move = useRef<HTMLDivElement>(null);
    const tag = useRef<HTMLDivElement>(null);
    const face = useRef<HTMLDivElement>(null);
    const hop = useRef<HTMLDivElement>(null);
    const shadow = useRef<HTMLSpanElement>(null);
    const prop = useRef<HTMLSpanElement>(null);
    const playing = useRef<Animation[]>([]);
    const pausedNow = useRef(paused);
    const callbacks = useRef({onStuck, onDrinking, onDone});
    callbacks.current = {onStuck, onDrinking, onDone};

    useEffect(() => {
        pausedNow.current = paused;
        for (const animation of playing.current) {
            if (paused) animation.pause();
            else animation.play();
        }
    }, [paused]);

    useEffect(() => {
        let cancelled = false;
        const all: Animation[] = [];
        const desk = deskNode(job);
        const target = kind === 'board' ? 'board' : kind === 'water' ? 'cooler' : desk;

        /** Start a phase's animations; answers when they all finish. */
        const phase = async (animations: Animation[]): Promise<void> => {
            const previous = playing.current;
            playing.current = animations;
            all.push(...animations);
            if (pausedNow.current) animations.forEach((animation) => animation.pause());
            for (const animation of previous) animation.cancel();
            await Promise.all(animations.map((animation) => animation.finished));
        };
        const animate = (element: Element | null, frames: Frame[], duration: number): Animation[] =>
            element ? [element.animate(frames as Keyframe[], {duration: Math.max(1, duration), fill: 'forwards'})] : [];

        const walk = (way: Walk, fadeIn = false): Animation[] => {
            const frames = moveFrames(way, seat);
            const appear: Frame[] = [
                {offset: 0, opacity: 0},
                {offset: 1, opacity: 1},
            ];
            return [
                ...animate(move.current, frames, way.durationMs),
                ...animate(tag.current, translateOnly(frames), way.durationMs),
                ...animate(face.current, facingFrames(way), way.durationMs),
                ...animate(hop.current, hopFrames(way.durationMs), way.durationMs),
                ...animate(shadow.current, shadowFrames(way.durationMs), way.durationMs),
                ...(fadeIn ? [...animate(face.current, appear, FADE_MS), ...animate(shadow.current, appear, FADE_MS)] : []),
            ];
        };

        const fade = (from: Point, to: Point): Animation[] => {
            const frames = fadeFrames(from, to, seat);
            return [
                ...animate(move.current, frames, FADE_MS * 2),
                ...animate(tag.current, translateOnly(frames), FADE_MS * 2),
            ];
        };

        const stay = (ms: number): Animation[] => {
            if (reducedMotion) {
                const props = kind === 'water' ? [{opacity: 1}, {opacity: 1}] : [{opacity: 1}, {opacity: 0}];
                return animate(prop.current, props.map((p, i) => ({offset: i, ...p})), ms);
            }
            const body = kind === 'board' ? STICK_FRAMES : SIP_FRAMES;
            const props: Frame[] =
                kind === 'board'
                    ? [
                          {offset: 0, opacity: 1},
                          {offset: 0.62, opacity: 1, easing: 'step-end'},
                          {offset: 0.63, opacity: 0},
                          {offset: 1, opacity: 0},
                      ]
                    : [
                          {offset: 0, opacity: 0, easing: 'step-end'},
                          {offset: 0.15, opacity: 1},
                          {offset: 1, opacity: 1},
                      ];
            return [...animate(hop.current, body, ms), ...animate(prop.current, props, ms)];
        };

        const run = async (): Promise<void> => {
            const nodes = WALK_GRAPH.nodes;
            if (kind === 'arrive') {
                const way = planWalk(WALK_GRAPH, 'door', desk);
                if (way && !reducedMotion) await phase(walk(way, true));
                else
                    await phase(
                        animate(
                            move.current,
                            [
                                {offset: 0, opacity: 0},
                                {offset: 1, opacity: 1},
                            ],
                            FADE_MS * 2,
                        ),
                    );
                return;
            }
            const out = planWalk(WALK_GRAPH, desk, target);
            if (!out) return;
            await phase(reducedMotion ? fade(seat, nodes[target]!) : walk(out));
            if (cancelled) return;
            if (kind === 'water') callbacks.current.onDrinking(true);
            await phase(stay(kind === 'board' ? BOARD_STAY_MS : WATER_STAY_MS));
            if (cancelled) return;
            if (kind === 'board') callbacks.current.onStuck();
            else callbacks.current.onDrinking(false);
            const back = planWalk(WALK_GRAPH, target, desk, 0, out.arrivalFacing);
            if (!back) return;
            await phase(reducedMotion ? fade(nodes[target]!, seat) : walk(back));
        };

        run()
            .then(() => {
                if (!cancelled) callbacks.current.onDone();
            })
            .catch(() => {
                // Cancelled: the walker is going away.
            });
        return () => {
            cancelled = true;
            all.forEach((animation) => animation.cancel());
            playing.current = [];
        };
    }, [job, kind, seat, reducedMotion]);

    const height = figureHeight(FIGURE_SIZE);
    const line = kind === 'board' ? 'Note for you' : kind === 'water' ? 'Getting water' : 'Just hired';
    return (
        <>
            <div
                ref={move}
                className="office-walker"
                data-testid={`office-walker-${worker.id}`}
                style={{left: seat.x, top: seat.y, zIndex: Math.round(seat.y)}}
            >
                <span ref={shadow} className="office-walker-shadow" />
                <div ref={face} className="office-walker-face">
                    <div
                        ref={hop}
                        className="office-walker-hop"
                        style={{left: -FIGURE_SIZE / 2, top: -height * FEET}}
                    >
                        <PatchFigure kind={job} size={FIGURE_SIZE} shadow={false} />
                        {kind === 'board' && <span ref={prop} className="office-paper" />}
                        {kind === 'water' && <span ref={prop} className="office-cup" />}
                    </div>
                </div>
            </div>
            <div ref={tag} className="office-tag-anchor" style={{left: seat.x, top: seat.y}}>
                <OfficeTag
                    name={worker.name}
                    line={line}
                    tone={kind === 'board' ? 'note' : 'idle'}
                    style={{top: -(height * 0.58 + 40)}}
                />
            </div>
        </>
    );
}
