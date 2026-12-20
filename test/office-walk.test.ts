/**
 * How a Patch walks across the office (domain/office/walk): the shortest way
 * along the aisles, never through someone else's desk, at an even pace in
 * whole hops, with its depth following its feet so it passes behind the
 * desks and plants nearer than it.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SLICES, WALK_GRAPH, deskNode} from '../src/domain/office/scene';
import {
    FADE_MS,
    HOP_MS,
    WALK_SPEED,
    depthAt,
    facingFrames,
    fadeFrames,
    hopCount,
    hopFrames,
    moveFrames,
    planWalk,
    positionAt,
    shortestPath,
} from '../src/domain/office/walk';
import type {WalkGraph} from '../src/domain/office/scene';

/** A little square: a — b — c along the top, a — d — c along the bottom, the top shorter. */
const SQUARE: WalkGraph = {
    nodes: {a: {x: 0, y: 0}, b: {x: 100, y: 0}, c: {x: 200, y: 0}, d: {x: 100, y: 300}, 'desk:x': {x: 100, y: 10}},
    edges: [
        ['a', 'b'],
        ['b', 'c'],
        ['a', 'd'],
        ['d', 'c'],
    ],
};

function slice(name: string): (typeof SLICES)[number] {
    return SLICES.find((s) => s.name === name)!;
}

test('the shortest way between two nodes goes along the shorter side', () => {
    /* Given */
    const graph = SQUARE;

    /* When */
    const path = shortestPath(graph, 'a', 'c');

    /* Then */
    assert.deepEqual(path, ['a', 'b', 'c']);
});

test('a way never passes through a desk, even when that is shorter', () => {
    /* Given */
    const graph: WalkGraph = {
        nodes: {a: {x: 0, y: 0}, 'desk:x': {x: 50, y: 0}, c: {x: 100, y: 0}, d: {x: 50, y: 200}},
        edges: [
            ['a', 'desk:x'],
            ['desk:x', 'c'],
            ['a', 'd'],
            ['d', 'c'],
        ],
    };

    /* When */
    const path = shortestPath(graph, 'a', 'c');

    /* Then */
    assert.deepEqual(path, ['a', 'd', 'c']);
});

test('there is no way to an unknown node, or to one nothing joins', () => {
    /* Given */
    const graph = SQUARE;

    /* When */
    const unknown = shortestPath(graph, 'a', 'nowhere');
    const unjoined = shortestPath(graph, 'a', 'desk:x');

    /* Then */
    assert.equal(unknown, null);
    assert.equal(unjoined, null);
});

test('every desk in the office reaches the board, the cooler and the door', () => {
    /* Given */
    const desks = Object.keys(WALK_GRAPH.nodes).filter((node) => node.startsWith('desk:'));

    /* When */
    const unreachable = desks.flatMap((desk) =>
        ['board', 'cooler', 'door'].filter((goal) => shortestPath(WALK_GRAPH, desk, goal) === null).map((goal) => `${desk}→${goal}`),
    );

    /* Then */
    assert.equal(desks.length, 8);
    assert.deepEqual(unreachable, []);
});

test('Patricia walks a note from her desk up the long aisle to the board, as the design', () => {
    /* Given */
    const from = deskNode('reviewer');

    /* When */
    const walk = planWalk(WALK_GRAPH, from, 'board')!;

    /* Then */
    assert.deepEqual(walk.nodes, [from, 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'board']);
});

test('a walk takes each segment at 105 px a second, one after the other', () => {
    /* Given */
    const graph = SQUARE;

    /* When */
    const walk = planWalk(graph, 'a', 'c', 1000)!;

    /* Then */
    const segmentMs = (100 / WALK_SPEED) * 1000;
    assert.equal(walk.segments.length, 2);
    assert.equal(walk.segments[0]!.startMs, 1000);
    assert.ok(Math.abs(walk.segments[0]!.endMs - (1000 + segmentMs)) < 1e-9);
    assert.equal(walk.segments[1]!.startMs, walk.segments[0]!.endMs);
    assert.ok(Math.abs(walk.durationMs - 2 * segmentMs) < 1e-9);
});

test('a Patch faces the way it walks, and keeps facing that way going straight up or down', () => {
    /* Given */
    const graph: WalkGraph = {
        nodes: {a: {x: 200, y: 0}, b: {x: 100, y: 0}, c: {x: 100, y: 100}, d: {x: 300, y: 100}},
        edges: [
            ['a', 'b'],
            ['b', 'c'],
            ['c', 'd'],
        ],
    };

    /* When */
    const walk = planWalk(graph, 'a', 'd')!;

    /* Then */
    assert.deepEqual(
        walk.segments.map((segment) => segment.facing),
        [-1, -1, 1],
    );
    assert.equal(walk.arrivalFacing, 1);
    const frames = facingFrames(walk);
    assert.deepEqual(
        frames.map((frame) => frame.transform),
        ['scaleX(-1)', 'scaleX(1)', 'scaleX(1)'],
    );
    assert.equal(frames[0]!.offset, 0);
    assert.equal(frames[frames.length - 1]!.offset, 1);
});

test('a walk is whole hops of about 320 ms, landing as it arrives', () => {
    /* Given */
    const durationMs = 10 * HOP_MS + 40;

    /* When */
    const frames = hopFrames(durationMs);

    /* Then */
    assert.equal(hopCount(durationMs), 10);
    assert.equal(hopCount(50), 1);
    assert.equal(frames.length, 1 + 2 * 10);
    assert.equal(frames[1]!.offset, 0.05);
    assert.match(String(frames[1]!.transform), /translateY\(-12px\)/);
    assert.equal(frames[frames.length - 1]!.offset, 1);
    assert.equal(frames[frames.length - 1]!.transform, 'none');
});

test('the walker moves from where its element stands, with its floor y as its depth at every corner', () => {
    /* Given */
    const walk = planWalk(SQUARE, 'a', 'c')!;
    const origin = {x: 0, y: 0};

    /* When */
    const frames = moveFrames(walk, origin);

    /* Then */
    assert.deepEqual(
        frames.map((frame) => [frame.offset, frame.transform, frame.zIndex]),
        [
            [0, 'translate(0px, 0px)', 0],
            [0.5, 'translate(100px, 0px)', 0],
            [1, 'translate(200px, 0px)', 0],
        ],
    );
});

test('walking up the aisle to the board, a Patch passes behind the desks and the front plant', () => {
    /* Given */
    const walk = planWalk(WALK_GRAPH, deskNode('reviewer'), 'board')!;
    const plant = slice('plant_front');
    const r2 = slice('r2');
    const r1 = slice('r1');

    /* When */
    const besidePlant = WALK_GRAPH.nodes['a1']!;
    const besideDesk = WALK_GRAPH.nodes['a5']!;
    const behindLamp = WALK_GRAPH.nodes['a6']!;

    /* Then */
    assert.ok(walk.nodes.includes('a1') && walk.nodes.includes('a5') && walk.nodes.includes('a6'));
    assert.ok(depthAt(besidePlant) < plant.z, 'behind the front plant');
    assert.ok(depthAt(besideDesk) < r2.z, 'behind the middle desk');
    assert.ok(depthAt(behindLamp) < r1.z, 'behind the lamp desk');
    // Everywhere along the way the depth is the feet's floor line.
    for (const ms of [0, walk.durationMs / 3, walk.durationMs / 2, walk.durationMs]) {
        const at = positionAt(walk, ms);
        assert.equal(depthAt(at), Math.round(at.y));
    }
});

test('a Patch at a nearer desk is drawn in front of a farther one', () => {
    /* Given */
    const bug = WALK_GRAPH.nodes[deskNode('bug')]!;
    const issue = WALK_GRAPH.nodes[deskNode('issue')]!;

    /* When */
    const order = [
        {name: 'bug', z: depthAt(bug)},
        {name: 'issue', z: depthAt(issue)},
        {name: 'r2', z: slice('r2').z},
    ].sort((a, b) => a.z - b.z);

    /* Then */
    assert.deepEqual(
        order.map((layer) => layer.name),
        ['issue', 'r2', 'bug'],
    );
});

test('with reduced motion a Patch fades out where it is and in where it goes, without hops', () => {
    /* Given */
    const from = {x: 100, y: 200};
    const to = {x: 300, y: 150};

    /* When */
    const frames = fadeFrames(from, to, from);

    /* Then */
    assert.deepEqual(
        frames.map((frame) => [frame.offset, frame.transform, frame.zIndex, frame.opacity]),
        [
            [0, 'translate(0px, 0px)', 200, 1],
            [0.5, 'translate(0px, 0px)', 200, 0],
            [0.5, 'translate(200px, -50px)', 150, 0],
            [1, 'translate(200px, -50px)', 150, 1],
        ],
    );
    assert.equal(FADE_MS, 300);
});
