/**
 * One hire in the office: at its desk, on its way, at the board or the
 * cooler, or in a huddle. It is the same element all along, and only
 * `ActorMotion` moves it, by walking from where it is; so it never jumps,
 * whatever it is asked to do halfway.
 *
 * `errand` is where it should be. Without one it is at its desk, or on its
 * way back to it. At the board it sticks its note up and at the cooler it
 * takes two sips, then says `onDone`; in a huddle it stays until the errand
 * goes. `paused` holds whatever is playing.
 */
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {deskNode} from '../../../domain/office/scene';
import {FEET, PatchFigure, figureHeight} from './PatchFigure';
import {OfficeTag} from './OfficeTag';
import {ActorMotion} from './actor-motion';
import type {CSSProperties, JSX} from 'react';
import type {OfficeJob} from '../../../domain/office/scene';
import type {Facing, Frame} from '../../../domain/office/walk';
import type {OfficeWorker} from '../../../domain/office/model';
import type {TagTone} from './OfficeTag';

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

/** The note leaves its hand as it is stuck up. */
const PAPER_FRAMES: Frame[] = [
    {offset: 0, opacity: 1},
    {offset: 0.62, opacity: 1, easing: 'step-end'},
    {offset: 0.63, opacity: 0},
    {offset: 1, opacity: 0},
];

const CUP_FRAMES: Frame[] = [
    {offset: 0, opacity: 0, easing: 'step-end'},
    {offset: 0.15, opacity: 1},
    {offset: 1, opacity: 1},
];

/** `out`: gone through the door. */
export type Doing = 'desk' | 'walking' | 'there' | 'out';

export interface Errand {
    kind: 'board' | 'water' | 'huddle' | 'door';
    /** The node in the walk graph to be at. */
    node: string;
    /** Which way to face there; the way it came when absent. */
    facing?: Facing;
}

export interface Entering {
    /** Its tag until it sits. */
    line: string;
    /** How long it waits outside, so several do not come in as one. */
    afterMs: number;
}

export interface ActorProps {
    worker: OfficeWorker;
    job: OfficeJob;
    /** It comes in from the door: just hired, or back from vacation. Read once, when it first shows. */
    entering: Entering | null;
    errand: Errand | null;
    paused: boolean;
    reducedMotion: boolean;
    asleep: boolean;
    /** How its figure sits or stands: the pose's class and style. */
    pose: {className: string; style?: CSSProperties};
    /** Its tag; null hides it (a break). */
    tag: {line: string; tone: TagTone} | null;
    /** What it is saying. */
    speech: string | null;
    onDoing(doing: Doing): void;
    /** At the board: the note is up. */
    onStuck(): void;
    /** Done at the board or the cooler. */
    onDone(): void;
    onOpen(): void;
}

export function Actor({
    worker,
    job,
    entering,
    errand,
    paused,
    reducedMotion,
    asleep,
    pose,
    tag,
    speech,
    onDoing,
    onStuck,
    onDone,
    onOpen,
}: ActorProps): JSX.Element {
    const move = useRef<HTMLDivElement>(null);
    const tagAnchor = useRef<HTMLDivElement>(null);
    const face = useRef<HTMLDivElement>(null);
    const hop = useRef<HTMLDivElement>(null);
    const shadow = useRef<HTMLSpanElement>(null);
    const prop = useRef<HTMLSpanElement>(null);
    const motion = useRef<ActorMotion | null>(null);
    const [doing, setDoing] = useState<Doing>(entering ? 'walking' : 'desk');
    const [arriving, setArriving] = useState(entering !== null);
    const callbacks = useRef({onDoing, onStuck, onDone});
    callbacks.current = {onDoing, onStuck, onDone};
    const desk = deskNode(job);
    const start = useRef({node: entering && !reducedMotion ? 'door' : desk, entering, reducedMotion});
    /** Still to wait before it comes in; none once it set off. */
    const waitMs = useRef(entering && !reducedMotion ? entering.afterMs : 0);

    // Placed before the first paint, so it is never seen anywhere it is not.
    useLayoutEffect(() => {
        const {node, entering: fadeIn, reducedMotion: reduced} = start.current;
        const actor = new ActorMotion(
            {
                move: move.current!,
                tag: tagAnchor.current!,
                face: face.current!,
                hop: hop.current!,
                shadow: shadow.current!,
            },
            node,
            reduced,
        );
        motion.current = actor;
        if (fadeIn) actor.appear(reduced ? 0 : fadeIn.afterMs);
        return () => {
            actor.dispose();
            motion.current = null;
        };
    }, []);

    useEffect(() => motion.current?.pause(paused), [paused]);
    useEffect(() => motion.current?.setReducedMotion(reducedMotion), [reducedMotion]);

    const kind = errand?.kind ?? null;
    const node = errand?.node ?? desk;
    const facing = errand?.facing;
    useEffect(() => {
        const actor = motion.current!;
        const tell = (now: Doing): void => {
            setDoing(now);
            if (now !== 'walking') setArriving(false);
            callbacks.current.onDoing(now);
        };
        const run = async (): Promise<void> => {
            if (!actor.isAt(node)) tell('walking');
            const plan = actor.begin();
            if (waitMs.current > 0) {
                await new Promise((resolve) => setTimeout(resolve, waitMs.current));
                waitMs.current = 0;
            }
            if (!(await plan.go(node))) return;
            if (!kind) {
                tell('desk');
                return;
            }
            if (kind === 'door') {
                tell('out');
                return;
            }
            if (facing) plan.face(facing);
            tell('there');
            if (kind === 'huddle') return;
            const board = kind === 'board';
            const body = board ? STICK_FRAMES : SIP_FRAMES;
            const stayed = await plan.act(
                board ? BOARD_STAY_MS : WATER_STAY_MS,
                reducedMotion ? null : body,
                prop.current,
                board ? PAPER_FRAMES : CUP_FRAMES,
            );
            if (!stayed) return;
            if (board) callbacks.current.onStuck();
            callbacks.current.onDone();
        };
        void run();
    }, [kind, node, facing, reducedMotion]);

    const height = figureHeight(FIGURE_SIZE);
    const line = arriving && !kind ? start.current.entering?.line : tag?.line;
    return (
        <>
            <div
                ref={move}
                className="office-actor"
                data-testid={`office-actor-${worker.id}`}
                data-doing={doing}
                data-errand={kind ?? undefined}>
                <span ref={shadow} className="office-actor-shadow" />
                <div ref={face} className="office-actor-face">
                    <div ref={hop} className="office-actor-hop" style={{left: -FIGURE_SIZE / 2, top: -height * FEET}}>
                        <button
                            type="button"
                            className="office-seat"
                            data-testid={`office-seat-${worker.id}`}
                            aria-label={`${worker.name}: ${worker.status}`}
                            onClick={onOpen}>
                            <span className={pose.className} style={pose.style}>
                                <PatchFigure kind={job} size={FIGURE_SIZE} sleep={asleep} shadow={false} />
                            </span>
                        </button>
                        {kind === 'board' && <span ref={prop} className="office-paper" />}
                        {kind === 'water' && <span ref={prop} className="office-cup" />}
                    </div>
                </div>
            </div>
            <div ref={tagAnchor} className={`office-tag-anchor${speech ? ' is-speaking' : ''}`} onClick={onOpen}>
                {tag && (
                    <OfficeTag
                        name={worker.name}
                        line={line ?? ''}
                        tone={tag.tone}
                        style={{top: -(height * 0.58 + (line ? 40 : 26))}}
                    />
                )}
                {speech && (
                    <span
                        className="office-speech"
                        data-testid={`office-speech-${worker.id}`}
                        style={{bottom: height * 0.58 + 34}}>
                        {speech}
                    </span>
                )}
            </div>
        </>
    );
}
