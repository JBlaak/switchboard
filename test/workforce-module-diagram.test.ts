/** Where the module diagram's boxes and arrows go. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BOX_HEIGHT, BOX_WIDTH, layoutDiagram} from '../src/domain/workforce/module-diagram';
import type {PlacedDiagram} from '../src/domain/workforce/module-diagram';
import type {ModuleDiagram} from '../src/domain/workforce/review-story';

function diagram(ids: string, ...edges: string[]): ModuleDiagram {
    return {
        caption: '',
        boxes: [...ids].map((id) => ({
            id,
            label: id,
            sub: null,
            change: 'same',
            anchor: {path: `${id}.ts`, startLine: 1, endLine: 1},
        })),
        edges: edges.map((edge) => ({from: edge[0]!, to: edge[1]!, label: `${edge} calls`})),
    };
}

const at = (placed: PlacedDiagram, id: string) => placed.boxes.find(({box}) => box.id === id)!;

function assertApart(placed: PlacedDiagram): void {
    for (const a of placed.boxes) {
        assert.ok(a.x >= 0 && a.x + BOX_WIDTH <= placed.width && a.y + BOX_HEIGHT <= placed.height, a.box.id);
        for (const b of placed.boxes) {
            if (a === b) continue;
            const apart = Math.abs(a.x - b.x) >= BOX_WIDTH || Math.abs(a.y - b.y) >= BOX_HEIGHT;
            assert.ok(apart, `${a.box.id} covers ${b.box.id}`);
        }
    }
}

test('a box is under everything that leans on it', () => {
    /* Given */
    const chain = diagram('dcba', 'ab', 'bc', 'ac', 'cd');
    /* When */
    const placed = layoutDiagram(chain);
    /* Then */
    const heights = ['a', 'b', 'c', 'd'].map((id) => at(placed, id).y);
    assert.deepEqual(
        heights,
        [...heights].sort((x, y) => x - y),
    );
    assert.equal(new Set(heights).size, 4);
    assertApart(placed);
});

test('the same diagram is always drawn the same way', () => {
    /* Given */
    const shape = () => diagram('abcdef', 'ab', 'ac', 'bd', 'cd', 'ce', 'ef');
    /* When / Then */
    assert.deepEqual(layoutDiagram(shape()), layoutDiagram(shape()));
});

test('a cycle is laid out too, its closing arrow pointing up', () => {
    /* Given */
    const cycle = diagram('abc', 'ab', 'bc', 'ca');
    /* When */
    const placed = layoutDiagram(cycle);
    /* Then */
    const ends = placed.edges.map(({path}) => path.match(/-?\d+(\.\d+)?/g)!.map(Number));
    const down = ends.map((numbers) => numbers.at(-1)! > numbers[1]!);
    assert.deepEqual(down, [true, true, false]);
    assertApart(placed);
});

test('twelve boxes on one level take rows of four, none over another', () => {
    /* Given */
    const wide = diagram('abcdefghijkl', ...[...'bcdefghijkl'].map((to) => `a${to}`));
    /* When */
    const placed = layoutDiagram(wide);
    /* Then */
    const rows = new Map<number, number>();
    for (const {y} of placed.boxes) rows.set(y, (rows.get(y) ?? 0) + 1);
    assert.deepEqual([...rows.values()].sort(), [1, 3, 4, 4]);
    assertApart(placed);
});

test('an arrow that skips a row goes round the box there', () => {
    /* Given */
    const skip = diagram('abc', 'ab', 'bc', 'ac');
    /* When */
    const placed = layoutDiagram(skip);
    /* Then: where it passes the middle row, it is outside the box */
    const numbers = placed.edges[2]!.path.match(/-?\d+(\.\d+)?/g)!.map(Number);
    const [x, y] = [numbers[6]!, numbers[7]!];
    const b = at(placed, 'b');
    assert.ok(y > b.y && y < b.y + BOX_HEIGHT);
    assert.ok(x < b.x || x > b.x + BOX_WIDTH);
});

test('boxes nothing joins are placed too, and arrows to nowhere are left out', () => {
    /* Given */
    const loose = diagram('ab', 'ax', 'aa');
    /* When */
    const placed = layoutDiagram(loose);
    /* Then */
    assert.equal(placed.edges.length, 0);
    assertApart(placed);
});
