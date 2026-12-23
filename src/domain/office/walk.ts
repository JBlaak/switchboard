/**
 * How a Patch walks across the office (#572): the shortest way along the
 * aisles, at an easy pace, in little hops.
 *
 * Pure: the planner answers a timeline (segments with their start and end in
 * ms and the way the Patch faces), and the keyframe builders turn it into the
 * frames the renderer hands to the Web Animations API unchanged. The walker's
 * depth follows its feet: its z is its floor y all along the way, so it
 * passes behind a desk or a plant whose floor line is nearer.
 */
import {isDeskNode} from './scene';
import type {Point, WalkGraph} from './scene';

/** Walking pace, in scene px per second. */
export const WALK_SPEED = 105;

/** One hop: up, land with a squash, ready for the next. */
export const HOP_MS = 320;

/** How far a hop lifts a Patch, in scene px. */
export const HOP_LIFT = 12;

/** Right is the way the figure is drawn; left mirrors it. */
export type Facing = 1 | -1;

export interface WalkSegment {
    from: Point;
    to: Point;
    startMs: number;
    endMs: number;
    facing: Facing;
    /** The two nodes of the aisle it runs along. */
    edge: readonly [string, string];
}

export interface Walk {
    /** The graph nodes passed, from start to goal. */
    nodes: string[];
    segments: WalkSegment[];
    durationMs: number;
    /** Which way the Patch faces when it gets there. */
    arrivalFacing: Facing;
}

/** A Patch's depth where it stands: its floor line. */
export function depthAt(point: Point): number {
    return Math.round(point.y);
}

function distance(a: Point, b: Point): number {
    return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * The shortest way from one node to another, as the nodes passed. Desks are
 * dead ends: a way may start or end at one, never pass through it. Answers
 * null when there is no way (or a node is unknown).
 */
export function shortestPath(graph: WalkGraph, from: string, to: string): string[] | null {
    if (!graph.nodes[from] || !graph.nodes[to]) return null;
    const neighbours = new Map<string, string[]>();
    for (const [a, b] of graph.edges) {
        neighbours.set(a, [...(neighbours.get(a) ?? []), b]);
        neighbours.set(b, [...(neighbours.get(b) ?? []), a]);
    }
    const best = new Map<string, number>([[from, 0]]);
    const previous = new Map<string, string>();
    const open = new Set<string>([from]);
    while (open.size) {
        let here = '';
        let hereCost = Infinity;
        for (const node of open) {
            const cost = best.get(node)!;
            if (cost < hereCost) [here, hereCost] = [node, cost];
        }
        open.delete(here);
        if (here === to) break;
        if (here !== from && isDeskNode(here)) continue;
        for (const next of neighbours.get(here) ?? []) {
            const cost = hereCost + distance(graph.nodes[here]!, graph.nodes[next]!);
            if (cost < (best.get(next) ?? Infinity)) {
                best.set(next, cost);
                previous.set(next, here);
                open.add(next);
            }
        }
    }
    if (!best.has(to)) return null;
    const path = [to];
    while (path[0] !== from) path.unshift(previous.get(path[0]!)!);
    return path;
}

/**
 * The walk from one node to another, starting at `startMs`, facing
 * `facing` before it sets out. A segment straight up or down keeps the way
 * the Patch faced. Answers null when there is no way.
 */
export function planWalk(graph: WalkGraph, from: string, to: string, startMs = 0, facing: Facing = 1): Walk | null {
    const nodes = shortestPath(graph, from, to);
    if (!nodes) return null;
    const segments: WalkSegment[] = [];
    let t = startMs;
    let face = facing;
    for (let i = 1; i < nodes.length; i++) {
        const a = graph.nodes[nodes[i - 1]!]!;
        const b = graph.nodes[nodes[i]!]!;
        const ms = (distance(a, b) / WALK_SPEED) * 1000;
        if (b.x !== a.x) face = b.x > a.x ? 1 : -1;
        segments.push({from: a, to: b, startMs: t, endMs: t + ms, facing: face, edge: [nodes[i - 1]!, nodes[i]!]});
        t += ms;
    }
    return {nodes, segments, durationMs: t - startMs, arrivalFacing: face};
}

/** Where along the walk the Patch is at `ms` after it set out (clamped to the ends). */
export function positionAt(walk: Walk, ms: number): Point {
    const first = walk.segments[0];
    if (!first) return {x: 0, y: 0};
    const t = first.startMs + ms;
    for (const segment of walk.segments) {
        if (t <= segment.endMs) {
            const span = segment.endMs - segment.startMs;
            const k = span > 0 ? Math.max(0, (t - segment.startMs) / span) : 1;
            return {
                x: segment.from.x + (segment.to.x - segment.from.x) * k,
                y: segment.from.y + (segment.to.y - segment.from.y) * k,
            };
        }
    }
    return walk.segments[walk.segments.length - 1]!.to;
}

// ── From wherever it is ──

/** Where a Patch is: on a node, or on its way along the aisle between two. */
export type Place =
    | {readonly node: string; readonly point: Point}
    | {readonly between: readonly [string, string]; readonly point: Point};

export function placeOf(graph: WalkGraph, node: string): Place {
    return {node, point: graph.nodes[node]!};
}

/** The place reached `ms` into a walk, and the way the Patch faces there. */
export function placeOn(walk: Walk, ms: number): {place: Place; facing: Facing} {
    const last = walk.segments[walk.segments.length - 1]!;
    const t = walk.segments[0]!.startMs + ms;
    const segment = walk.segments.find((one) => t < one.endMs);
    if (!segment) return {place: {node: walk.nodes[walk.nodes.length - 1]!, point: last.to}, facing: last.facing};
    return {place: {between: segment.edge, point: positionAt(walk, ms)}, facing: segment.facing};
}

const HERE = 'here';

/**
 * The walk from wherever a Patch is, also halfway along an aisle: it starts
 * at that very point, so a change of plan never moves it any other way than
 * walking. Null when there is no way, or it is there already.
 */
export function planWalkFrom(graph: WalkGraph, place: Place, to: string, facing: Facing = 1): Walk | null {
    if ('node' in place) return place.node === to ? null : planWalk(graph, place.node, to, 0, facing);
    const [a, b] = place.between;
    const walk = planWalk(
        {
            nodes: {...graph.nodes, [HERE]: place.point},
            edges: [...graph.edges, [HERE, a], [HERE, b]],
        },
        HERE,
        to,
        0,
        facing,
    );
    if (!walk) return null;
    const [first, ...rest] = walk.segments;
    return {...walk, segments: [{...first!, edge: place.between}, ...rest]};
}

// ── Keyframes for the Web Animations API ──

/** A Web Animations keyframe: an offset plus CSS properties. */
export interface Frame {
    offset: number;
    [property: string]: string | number;
}

function offsetOf(ms: number, start: number, total: number): number {
    return total > 0 ? Math.min(1, Math.max(0, (ms - start) / total)) : 1;
}

/**
 * The walker's way across the floor: a translate from `origin` (where its
 * element stands) and its z-index, the floor y, at every corner. Played
 * linearly, so the pace is even and the depth follows the feet.
 */
export function moveFrames(walk: Walk, origin: Point): Frame[] {
    const start = walk.segments[0]?.startMs ?? 0;
    const frame = (ms: number, p: Point): Frame => ({
        offset: offsetOf(ms, start, walk.durationMs),
        transform: `translate(${Math.round(p.x - origin.x)}px, ${Math.round(p.y - origin.y)}px)`,
        zIndex: depthAt(p),
    });
    const frames = walk.segments.map((segment) => frame(segment.startMs, segment.from));
    const last = walk.segments[walk.segments.length - 1];
    if (last) frames.push(frame(last.endMs, last.to));
    return frames;
}

/**
 * Which way the walker faces: a flip at each turn, held in between (each
 * frame's easing steps rather than tweens).
 */
export function facingFrames(walk: Walk): Frame[] {
    const start = walk.segments[0]?.startMs ?? 0;
    const frames: Frame[] = [];
    let face: Facing | null = null;
    for (const segment of walk.segments) {
        if (segment.facing === face) continue;
        face = segment.facing;
        frames.push({
            offset: offsetOf(segment.startMs, start, walk.durationMs),
            transform: `scaleX(${face})`,
            easing: 'step-end',
        });
    }
    if (!frames.length) frames.push({offset: 0, transform: 'scaleX(1)', easing: 'step-end'});
    frames[0]!.offset = 0;
    frames.push({offset: 1, transform: `scaleX(${face ?? 1})`});
    return frames;
}

/** How many whole hops fit in a walk of `ms`, at least one. */
export function hopCount(ms: number): number {
    return Math.max(1, Math.round(ms / HOP_MS));
}

/**
 * The hops: up and a little stretched at each hop's middle, landing with a
 * squash at its end. Hops are spread evenly over the walk so it lands at the
 * end of the last one.
 */
export function hopFrames(durationMs: number): Frame[] {
    const hops = hopCount(durationMs);
    const frames: Frame[] = [{offset: 0, transform: 'none'}];
    for (let i = 0; i < hops; i++) {
        frames.push({offset: (i + 0.5) / hops, transform: `translateY(-${HOP_LIFT}px) scale(0.95, 1.06)`});
        frames.push({offset: (i + 1) / hops, transform: i + 1 === hops ? 'none' : 'translateY(0) scale(1.07, 0.94)'});
    }
    return frames;
}

/** The shadow under a hop: it shrinks as the Patch leaves the floor. */
export function shadowFrames(durationMs: number): Frame[] {
    const hops = hopCount(durationMs);
    const frames: Frame[] = [{offset: 0, transform: 'scale(1)'}];
    for (let i = 0; i < hops; i++) {
        frames.push({offset: (i + 0.5) / hops, transform: 'scale(0.7)'});
        frames.push({offset: (i + 1) / hops, transform: 'scale(1)'});
    }
    return frames;
}

/** How long a fade takes when motion is reduced. */
export const FADE_MS = 300;

/**
 * With reduced motion there are no hops: the Patch fades out where it is and
 * fades in where it is going. Answers the frames for the walker's element
 * (translate and opacity) over `FADE_MS * 2`.
 */
export function fadeFrames(from: Point, to: Point, origin: Point): Frame[] {
    const at = (p: Point): string => `translate(${Math.round(p.x - origin.x)}px, ${Math.round(p.y - origin.y)}px)`;
    return [
        {offset: 0, transform: at(from), zIndex: depthAt(from), opacity: 1},
        {offset: 0.5, transform: at(from), zIndex: depthAt(from), opacity: 0},
        {offset: 0.5, transform: at(to), zIndex: depthAt(to), opacity: 0},
        {offset: 1, transform: at(to), zIndex: depthAt(to), opacity: 1},
    ];
}
