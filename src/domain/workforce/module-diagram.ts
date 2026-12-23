/**
 * Where the module diagram's boxes and arrows go. Pure and deterministic: the
 * same diagram is always drawn the same way.
 *
 * Layered, top to bottom: a box sits under everything that leans on it, at
 * most `MAX_PER_ROW` to a row (a full row pushes the next box down). An arrow
 * that skips rows bends through them at a place of its own, so it never runs
 * behind a box. In a cycle the arrow that closes it points up.
 */
import type {DiagramBox, ModuleDiagram} from './review-story';

export const BOX_WIDTH = 176;
export const BOX_HEIGHT = 50;
const MAX_PER_ROW = 4;
const GAP_X = 20;
const GAP_Y = 58;
/** Room an arrow takes where it passes a row. */
const PASS_WIDTH = 14;
const PAD = 6;
/** About how wide a character of an arrow's label is, and how high its line. */
const LABEL_CHAR = 6;
const LABEL_HEIGHT = 15;
const MAX_LABEL = 26;

export interface PlacedBox {
    readonly box: DiagramBox;
    readonly x: number;
    readonly y: number;
}

export interface PlacedEdge {
    readonly from: string;
    readonly to: string;
    /** SVG path data, ending where the arrowhead goes. */
    readonly path: string;
    readonly label: {readonly text: string; readonly x: number; readonly y: number} | null;
}

export interface PlacedDiagram {
    readonly width: number;
    readonly height: number;
    readonly boxes: readonly PlacedBox[];
    readonly edges: readonly PlacedEdge[];
}

interface Edge {
    readonly from: string;
    readonly to: string;
    readonly label: string | null;
    /** It closes a cycle: laid out from `to` down to `from`, drawn upwards. */
    readonly up: boolean;
}

/** A box, or an arrow's place in a row it passes. */
interface Cell {
    readonly id: string;
    readonly row: number;
    readonly width: number;
    x: number;
}

interface Point {
    readonly x: number;
    readonly y: number;
}

export function layoutDiagram(diagram: ModuleDiagram): PlacedDiagram {
    const ids = diagram.boxes.map((box) => box.id);
    const edges = orient(ids, diagram.edges);
    const row = rowsOf(ids, edges);

    const cells = new Map<string, Cell>();
    const rows: Cell[][] = [];
    const add = (id: string, at: number, width: number): Cell => {
        const cell = {id, row: at, width, x: 0};
        cells.set(id, cell);
        (rows[at] ??= []).push(cell);
        return cell;
    };
    for (const id of ids) add(id, row.get(id)!, BOX_WIDTH);

    // Each arrow as the cells it runs through, top to bottom.
    const runs = edges.map((edge, i) => {
        const [top, bottom] = edge.up ? [edge.to, edge.from] : [edge.from, edge.to];
        const run = [cells.get(top)!];
        for (let at = row.get(top)! + 1; at < row.get(bottom)!; at++) run.push(add(`pass:${i}:${at}`, at, PASS_WIDTH));
        run.push(cells.get(bottom)!);
        return run;
    });

    const above = new Map<Cell, Cell[]>();
    const below = new Map<Cell, Cell[]>();
    for (const run of runs) {
        for (let i = 0; i + 1 < run.length; i++) {
            push(below, run[i]!, run[i + 1]!);
            push(above, run[i + 1]!, run[i]!);
        }
    }
    order(rows, above, below);
    place(rows, above, below);

    const left = Math.min(...rows.flat().map((cell) => cell.x));
    for (const cell of cells.values()) cell.x = Math.round(cell.x - left + PAD);
    const width = Math.max(...rows.flat().map((cell) => cell.x + cell.width)) + PAD;
    const top = (cell: Cell): number => PAD + cell.row * (BOX_HEIGHT + GAP_Y);

    const boxes = diagram.boxes.map((box) => ({box, x: cells.get(box.id)!.x, y: top(cells.get(box.id)!)}));
    return {
        width,
        height: rows.length * (BOX_HEIGHT + GAP_Y) - GAP_Y + 2 * PAD,
        boxes,
        edges: draw(edges, runs, top),
    };
}

function push(map: Map<Cell, Cell[]>, key: Cell, value: Cell): void {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
}

/** Turn round the arrows that close a cycle; drop doubles. */
function orient(ids: readonly string[], edges: ModuleDiagram['edges']): Edge[] {
    const known = new Set(ids);
    const seen = new Set<string>();
    const kept = edges.filter(({from, to}) => {
        const key = JSON.stringify([from, to]);
        if (from === to || !known.has(from) || !known.has(to) || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    const state = new Map<string, 'open' | 'done'>();
    const up = new Set<(typeof kept)[number]>();
    const visit = (id: string): void => {
        state.set(id, 'open');
        for (const edge of kept) {
            if (edge.from !== id) continue;
            if (state.get(edge.to) === 'open') up.add(edge);
            else if (!state.has(edge.to)) visit(edge.to);
        }
        state.set(id, 'done');
    };
    // From the boxes nothing leans on, so a cycle is cut where it is entered.
    const entered = ids.filter((id) => !kept.some((edge) => edge.to === id));
    for (const id of [...entered, ...ids]) if (!state.has(id)) visit(id);
    return kept.map((edge) => ({...edge, up: up.has(edge)}));
}

/** Each box's row: under all that leans on it, and never more than `MAX_PER_ROW` to one. */
function rowsOf(ids: readonly string[], edges: readonly Edge[]): Map<string, number> {
    const parents = new Map(ids.map((id) => [id, [] as string[]]));
    for (const edge of edges) parents.get(edge.up ? edge.from : edge.to)!.push(edge.up ? edge.to : edge.from);
    const row = new Map<string, number>();
    const taken: number[] = [];
    let left = [...ids];
    while (left.length > 0) {
        const ready = left.filter((id) => parents.get(id)!.every((parent) => row.has(parent)));
        for (const id of ready) {
            let at = Math.max(-1, ...parents.get(id)!.map((parent) => row.get(parent)!)) + 1;
            while ((taken[at] ?? 0) >= MAX_PER_ROW) at++;
            taken[at] = (taken[at] ?? 0) + 1;
            row.set(id, at);
        }
        left = left.filter((id) => !row.has(id));
    }
    return row;
}

/** Fewer crossings: each row sorted by the middle of what it is joined to, down and up a few times. */
function order(rows: Cell[][], above: Map<Cell, Cell[]>, below: Map<Cell, Cell[]>): void {
    const sort = (cells: Cell[], other: Cell[] | undefined, joined: Map<Cell, Cell[]>): void => {
        if (!other) return;
        const middle = new Map(
            cells.map((cell, i) => {
                const at = (joined.get(cell) ?? []).map((to) => other.indexOf(to) / other.length);
                return [cell, at.length ? mean(at) : i / cells.length];
            }),
        );
        cells.sort((a, b) => middle.get(a)! - middle.get(b)!);
    };
    for (let sweep = 0; sweep < 4; sweep++) {
        for (let r = 1; r < rows.length; r++) sort(rows[r]!, rows[r - 1], above);
        for (let r = rows.length - 2; r >= 0; r--) sort(rows[r]!, rows[r + 1], below);
    }
}

/** Across: each cell as near the middle of what it is joined to as its neighbours allow. */
function place(rows: Cell[][], above: Map<Cell, Cell[]>, below: Map<Cell, Cell[]>): void {
    const centre = (cell: Cell): number => cell.x + cell.width / 2;
    const settle = (cells: Cell[], wanted: number[]): void => {
        let edge = -Infinity;
        cells.forEach((cell, i) => {
            cell.x = Math.max(wanted[i]!, edge);
            edge = cell.x + cell.width + GAP_X;
        });
        // Pushing only goes right: move the row back by what it drifted.
        const drift = mean(cells.map((cell, i) => cell.x - wanted[i]!));
        for (const cell of cells) cell.x -= drift;
    };
    for (const cells of rows) {
        const width = cells.reduce((sum, cell) => sum + cell.width + GAP_X, -GAP_X);
        let x = -width / 2;
        for (const cell of cells) {
            cell.x = x;
            x += cell.width + GAP_X;
        }
    }
    const pull = (cells: Cell[], joined: Map<Cell, Cell[]>): void =>
        settle(
            cells,
            cells.map((cell) => {
                const to = joined.get(cell);
                return to ? mean(to.map(centre)) - cell.width / 2 : cell.x;
            }),
        );
    for (let sweep = 0; sweep < 3; sweep++) {
        for (let r = 1; r < rows.length; r++) pull(rows[r]!, above);
        for (let r = rows.length - 2; r >= 0; r--) pull(rows[r]!, below);
    }
}

function mean(values: readonly number[]): number {
    return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function draw(edges: readonly Edge[], runs: readonly Cell[][], top: (cell: Cell) => number): PlacedEdge[] {
    const start = ports(
        runs,
        (run) => run[0]!,
        (run) => run[1]!,
    );
    const end = ports(
        runs,
        (run) => run.at(-1)!,
        (run) => run.at(-2)!,
    );
    const placed: {x: number; y: number; w: number}[] = [];
    return edges.map((edge, i) => {
        const run = runs[i]!;
        const points: Point[] = run.map((cell, at) => {
            if (at === 0) return {x: start[i]!, y: top(cell) + BOX_HEIGHT};
            if (at === run.length - 1) return {x: end[i]!, y: top(cell)};
            return {x: cell.x + cell.width / 2, y: top(cell) + BOX_HEIGHT / 2};
        });
        return {
            from: edge.from,
            to: edge.to,
            path: curve(edge.up ? points.reverse() : points),
            label: edge.label ? labelAt(edge.label, points, placed) : null,
        };
    });
}

/** Where each arrow meets its box: side by side, in the order of where they go. */
function ports(runs: readonly Cell[][], at: (run: Cell[]) => Cell, next: (run: Cell[]) => Cell): number[] {
    const out: number[] = [];
    const byBox = new Map<Cell, number[]>();
    runs.forEach((run, i) => byBox.set(at(run), [...(byBox.get(at(run)) ?? []), i]));
    for (const [box, mine] of byBox) {
        const sorted = [...mine].sort((a, b) => next(runs[a]!).x - next(runs[b]!).x);
        const step = Math.min(26, (BOX_WIDTH - 40) / Math.max(1, sorted.length - 1));
        sorted.forEach((i, n) => {
            out[i] = Math.round(box.x + BOX_WIDTH / 2 + (n - (sorted.length - 1) / 2) * step);
        });
    }
    return out;
}

function curve(points: readonly Point[]): string {
    let path = `M ${points[0]!.x} ${points[0]!.y}`;
    for (let i = 1; i < points.length; i++) {
        const from = points[i - 1]!;
        const to = points[i]!;
        const middle = (from.y + to.y) / 2;
        path += ` C ${from.x} ${middle}, ${to.x} ${middle}, ${to.x} ${to.y}`;
    }
    return path;
}

/** On its arrow's first stretch, at the first height where it covers no other label. */
function labelAt(
    text: string,
    points: readonly Point[],
    placed: {x: number; y: number; w: number}[],
): {text: string; x: number; y: number} {
    const short = text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text;
    const [from, to] = points[0]!.y < points[1]!.y ? [points[0]!, points[1]!] : [points[1]!, points[0]!];
    const w = short.length * LABEL_CHAR + 6;
    const spots = [0.5, 0.28, 0.72].map((t) => {
        // The curve's own x at that height, close enough: it eases in and out.
        const ease = t * t * (3 - 2 * t);
        return {x: Math.round(from.x + (to.x - from.x) * ease), y: Math.round(from.y + (to.y - from.y) * t), w};
    });
    const free = spots.find(
        (spot) => !placed.some((p) => Math.abs(p.y - spot.y) < LABEL_HEIGHT && Math.abs(p.x - spot.x) < (p.w + w) / 2),
    );
    const spot = free ?? spots[0]!;
    placed.push(spot);
    return {text: short, x: spot.x, y: spot.y};
}
