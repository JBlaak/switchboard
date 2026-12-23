/**
 * How one Patch gets about the office, played with the Web Animations API.
 *
 * It always knows where it is (`Place`), also halfway along an aisle, and
 * the only way to be somewhere else is `go`, which walks there from that very
 * point. So whatever changes its plans (a talk, a break, being called back),
 * it never jumps. With reduced motion it fades out where it is and in where
 * it is going instead.
 *
 * `begin` starts a new plan and stops the one going: a step of an old plan
 * answers false, and its script ends there.
 */
import {WALK_GRAPH} from '../../../domain/office/scene';
import {
    FADE_MS,
    depthAt,
    facingFrames,
    fadeFrames,
    hopFrames,
    moveFrames,
    placeOf,
    placeOn,
    planWalkFrom,
    shadowFrames,
} from '../../../domain/office/walk';
import type {Facing, Frame, Place, Walk} from '../../../domain/office/walk';
import type {Point} from '../../../domain/office/scene';

/** Everything is placed from the scene's corner. */
const ORIGIN: Point = {x: 0, y: 0};

export interface ActorParts {
    /** Moves over the floor, its z-index following. */
    move: HTMLElement;
    /** Its tag, on the layer above everything. */
    tag: HTMLElement;
    face: HTMLElement;
    hop: HTMLElement;
    shadow: HTMLElement;
}

export interface Plan {
    /** Walk to a node; false when another plan took over on the way. */
    go(node: string): Promise<boolean>;
    /** Play something on the spot. */
    act(ms: number, body: Frame[] | null, prop: HTMLElement | null, propFrames: Frame[]): Promise<boolean>;
    face(facing: Facing): void;
}

function translateOnly(frames: Frame[]): Frame[] {
    return frames.map(({zIndex: _z, ...rest}) => rest as Frame);
}

export class ActorMotion {
    private place: Place;
    private facing: Facing = 1;
    private playing: Animation[] = [];
    /** The walk or fade going on, to know where it got to when it is stopped. */
    private leg: {move: Animation; walk: Walk | null; to: string} | null = null;
    /** Where in a hop the last plan was stopped, so the next one lifts off from there. */
    private hopFrom: string | null = null;
    private plan = 0;
    private paused = false;

    constructor(
        private readonly parts: ActorParts,
        node: string,
        private reducedMotion: boolean,
    ) {
        this.place = placeOf(WALK_GRAPH, node);
        this.settle();
    }

    public isAt(node: string): boolean {
        return !this.leg && 'node' in this.place && this.place.node === node;
    }

    public setReducedMotion(reduced: boolean): void {
        this.reducedMotion = reduced;
    }

    public pause(paused: boolean): void {
        this.paused = paused;
        for (const animation of this.playing) {
            if (paused) animation.pause();
            else if (animation.playState === 'paused') animation.play();
        }
    }

    /** Fade in where it stands, after `delay`: someone coming in at the door. */
    public appear(delay = 0): void {
        const frames: Frame[] = [
            {offset: 0, opacity: 0},
            {offset: 1, opacity: 1},
        ];
        for (const part of [this.parts.face, this.parts.shadow, this.parts.tag]) {
            part.animate(frames as Keyframe[], {duration: FADE_MS, delay, fill: 'backwards'});
        }
    }

    public begin(): Plan {
        this.stop();
        const plan = ++this.plan;
        const step = async (animations: Animation[]): Promise<boolean> => {
            this.playing = animations;
            if (this.paused) animations.forEach((animation) => animation.pause());
            try {
                await Promise.all(animations.map((animation) => animation.finished));
            } catch {
                return false; // Stopped: `stop` has kept where it was.
            }
            return plan === this.plan;
        };
        return {
            go: async (node) => {
                if (plan !== this.plan) return false;
                if (this.isAt(node)) return true;
                const animations = this.setOut(node);
                if (!animations || !(await step(animations))) return false;
                this.arrive();
                return true;
            },
            act: async (ms, body, prop, propFrames) => {
                if (plan !== this.plan) return false;
                const done = await step([
                    ...(body ? this.animate(this.parts.hop, body, ms) : []),
                    ...(prop ? this.animate(prop, propFrames, ms) : []),
                ]);
                // The prop keeps its last frame (the note is stuck up) until it is put away.
                if (done) this.playing = [];
                return done;
            },
            face: (facing) => {
                if (plan !== this.plan) return;
                this.facing = facing;
                this.settle();
            },
        };
    }

    public dispose(): void {
        this.plan++;
        this.playing.forEach((animation) => animation.cancel());
        this.playing = [];
        this.leg = null;
    }

    private animate(element: HTMLElement, frames: Frame[], duration: number): Animation[] {
        const animation = element.animate(frames as Keyframe[], {duration: Math.max(1, duration), fill: 'forwards'});
        // Started now, not when the browser gets to it: left pending, a slow frame holds it still and
        // then starts it in the past, so it lurches ahead to catch up.
        animation.startTime = document.timeline.currentTime;
        return [animation];
    }

    /** Start on the way to `node`; null when there is none. */
    private setOut(node: string): Animation[] | null {
        const {move, tag, face, hop, shadow} = this.parts;
        if (this.reducedMotion) {
            const frames = fadeFrames(this.place.point, WALK_GRAPH.nodes[node]!, ORIGIN);
            const moving = this.animate(move, frames, FADE_MS * 2);
            this.leg = {move: moving[0]!, walk: null, to: node};
            return [...moving, ...this.animate(tag, translateOnly(frames), FADE_MS * 2)];
        }
        const walk = planWalkFrom(WALK_GRAPH, this.place, node, this.facing);
        if (!walk) return null;
        const frames = moveFrames(walk, ORIGIN);
        const hops = hopFrames(walk.durationMs);
        if (this.hopFrom) hops[0] = {...hops[0]!, transform: this.hopFrom};
        this.hopFrom = null;
        const moving = this.animate(move, frames, walk.durationMs);
        this.leg = {move: moving[0]!, walk, to: node};
        return [
            ...moving,
            ...this.animate(tag, translateOnly(frames), walk.durationMs),
            ...this.animate(face, facingFrames(walk), walk.durationMs),
            ...this.animate(hop, hops, walk.durationMs),
            ...this.animate(shadow, shadowFrames(walk.durationMs), walk.durationMs),
        ];
    }

    private arrive(): void {
        const {leg} = this;
        if (!leg) return;
        this.place = placeOf(WALK_GRAPH, leg.to);
        if (leg.walk) this.facing = leg.walk.arrivalFacing;
        this.leg = null;
        this.settle();
        this.playing.forEach((animation) => animation.cancel());
        this.playing = [];
    }

    /** Stop where it is, wherever that is. */
    private stop(): void {
        const {leg} = this;
        if (leg) {
            const ms = Number(leg.move.currentTime ?? 0);
            if (leg.walk) ({place: this.place, facing: this.facing} = placeOn(leg.walk, ms));
            else if (ms >= FADE_MS) this.place = placeOf(WALK_GRAPH, leg.to);
        }
        if (this.playing.length) this.hopFrom = getComputedStyle(this.parts.hop).transform;
        this.leg = null;
        this.settle();
        this.playing.forEach((animation) => animation.cancel());
        this.playing = [];
    }

    /** Write where it is to the elements themselves, so it stays put between animations. */
    private settle(): void {
        const {x, y} = this.place.point;
        const at = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`;
        this.parts.move.style.transform = at;
        this.parts.move.style.zIndex = String(depthAt(this.place.point));
        this.parts.tag.style.transform = at;
        this.parts.face.style.transform = `scaleX(${this.facing})`;
    }
}
