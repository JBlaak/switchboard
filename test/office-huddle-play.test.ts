/**
 * How the office plays a talk between hires (domain/office/huddle-play), and
 * that whatever they are asked to do halfway, they only ever walk there.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HUDDLE_SPOTS, OFFICE_JOBS, WALK_GRAPH, deskNode, huddleNode} from '../src/domain/office/scene';
import {BUBBLE_CHARS, bubbleText, gathered, nextHuddle, playedOut, speechMs} from '../src/domain/office/huddle-play';
import {WALK_SPEED, placeOf, placeOn, planWalkFrom, positionAt} from '../src/domain/office/walk';
import type {HuddlePart} from '../src/domain/office/huddle-play';
import type {Point} from '../src/domain/office/scene';
import type {Place} from '../src/domain/office/walk';

const TALK: HuddlePart = {
    id: 'h1',
    lead: 'correspondent',
    lines: [
        {from: 'correspondent', to: 'secretary', text: 'When?'},
        {from: 'secretary', to: 'runner', text: 'What is due?'},
        {from: 'runner', to: 'secretary', text: 'One chore.'},
    ],
    ended: true,
};

const apart = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

test('hires join the huddle as they are spoken to, each keeping its spot', () => {
    /* When */
    const byLine = [0, 1, 2].map((line) => gathered(TALK, line));

    /* Then */
    assert.deepEqual(byLine, [
        ['correspondent', 'secretary'],
        ['correspondent', 'secretary', 'runner'],
        ['correspondent', 'secretary', 'runner'],
    ]);
});

test('talks play one after another, each until all was said and the work is done', () => {
    /* Given */
    const second = {...TALK, id: 'h2', ended: false};

    /* When */
    const next = nextHuddle([TALK, second], new Set(['h1']));

    /* Then */
    assert.equal(next?.id, 'h2');
    assert.equal(nextHuddle([TALK], new Set(['h1'])), null);
    assert.equal(playedOut(TALK, {id: 'h1', line: 2}), false);
    assert.equal(playedOut(TALK, {id: 'h1', line: 3}), true);
    assert.equal(playedOut(second, {id: 'h2', line: 3}), false);
});

test('a bubble is cut to what it holds and stays long enough to read', () => {
    /* Given */
    const long = 'word '.repeat(80);

    /* Then */
    assert.ok(bubbleText(long).length <= BUBBLE_CHARS);
    assert.ok(bubbleText(long).endsWith('word…'));
    assert.equal(bubbleText(' Thursday\n10:00 '), 'Thursday 10:00');
    assert.ok(speechMs('Yes.') < speechMs(long));
});

test('every desk, the board, the cooler and the door have a way to every spot of the huddle and back', () => {
    /* Given */
    const from = [...OFFICE_JOBS.map(deskNode), 'board', 'cooler', 'door'];

    /* Then */
    for (const node of from) {
        for (const spot of HUDDLE_SPOTS.keys()) {
            const walk = planWalkFrom(WALK_GRAPH, placeOf(WALK_GRAPH, node), huddleNode(spot));
            assert.ok(walk, `${node} to spot ${spot}`);
            assert.ok(planWalkFrom(WALK_GRAPH, placeOf(WALK_GRAPH, huddleNode(spot)), node), `back to ${node}`);
        }
    }
});

test('a change of plan at any moment goes on from that very point, at walking pace', () => {
    /* Given */
    const stops = [...OFFICE_JOBS.map(deskNode), 'board', 'cooler', 'door', ...HUDDLE_SPOTS.keys()].map((s) =>
        typeof s === 'number' ? huddleNode(s) : s,
    );
    const STEP_MS = 16;
    let seed = 7;
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let place: Place = placeOf(WALK_GRAPH, 'door');
    let last: Point = place.point;
    let farthest = 0;

    /* When */
    for (let turn = 0; turn < 400; turn++) {
        const walk = planWalkFrom(WALK_GRAPH, place, stops[Math.floor(random() * stops.length)]!);
        if (!walk) continue;
        const until = walk.durationMs * random() * 1.3;
        for (let ms = 0; ms <= until; ms += STEP_MS) {
            const here = positionAt(walk, ms);
            farthest = Math.max(farthest, apart(last, here));
            last = here;
        }
        ({place} = placeOn(walk, until));
        farthest = Math.max(farthest, apart(last, place.point));
        last = place.point;
    }

    /* Then */
    assert.ok(farthest <= (WALK_SPEED * STEP_MS) / 1000 + 0.01, `moved ${farthest}px in one frame`);
});

test('already there is no walk', () => {
    /* Then */
    assert.equal(planWalkFrom(WALK_GRAPH, placeOf(WALK_GRAPH, 'board'), 'board'), null);
});
