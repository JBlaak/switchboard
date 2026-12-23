/**
 * The office scene as data (#572): where everything stands in the painting.
 *
 * Everything is in scene px, the painting's 1440×900 space, with y the floor
 * line a thing stands on. Depth is that floor y: a Patch or a slice of the
 * painting with a larger y is nearer, so it is drawn in front. The painting
 * itself is the back layer; the slices are the desks and plants cut out of it,
 * so a Patch whose feet are above a desk's floor line passes behind it.
 *
 * The walk graph joins every desk, the board, the water cooler and the door
 * through the aisles. Desks are dead ends: a walker only enters one to sit
 * down or leaves it to set out (`walk.ts`).
 */

export interface Point {
    x: number;
    y: number;
}

/** The painting's own size, the space everything here is in. */
export const SCENE_WIDTH = 1440;
export const SCENE_HEIGHT = 900;

/** Every job with a desk: the four managers and the four new jobs. */
export type OfficeJob = 'bug' | 'issue' | 'merge' | 'schedule' | 'reviewer' | 'correspondent' | 'secretary' | 'runner';

/** The fixed order desks are handed out in, and the order the office lists its workers. */
export const OFFICE_JOBS: readonly OfficeJob[] = [
    'merge',
    'bug',
    'issue',
    'schedule',
    'reviewer',
    'correspondent',
    'secretary',
    'runner',
];

/** Where each desk's Patch sits: the feet on its chair. */
export const DESK_SEATS: Readonly<Record<OfficeJob, Point>> = {
    runner: {x: 658, y: 526},
    issue: {x: 780, y: 467},
    bug: {x: 752, y: 619},
    schedule: {x: 879, y: 689},
    merge: {x: 900, y: 526},
    reviewer: {x: 415, y: 661},
    correspondent: {x: 537, y: 584},
    secretary: {x: 1024, y: 604},
};

/** Who would sit at each desk, free or not. */
export const JOB_NAMES: Readonly<Record<OfficeJob, string>> = {
    bug: 'Patrick',
    issue: 'Patience',
    merge: 'Pax',
    schedule: 'Pa',
    reviewer: 'Patricia',
    correspondent: 'Pattie',
    secretary: 'Patsy',
    runner: 'Paz',
};

export interface Slice {
    name: string;
    /** Top left and size of the cut-out, in scene px. */
    x: number;
    y: number;
    w: number;
    h: number;
    /** Its floor line: the depth it is drawn at. */
    z: number;
    /** Plants sway a little; desks hold still. */
    sways: boolean;
}

/** The desks and plants cut out of the painting, each drawn at its floor line. */
export const SLICES: readonly Slice[] = [
    {name: 'r2', x: 713, y: 513, w: 165, h: 151, z: 617, sways: false},
    {name: 'r1', x: 860, y: 412, w: 163, h: 172, z: 500, sways: false},
    {name: 'r3', x: 985, y: 495, w: 166, h: 145, z: 600, sways: false},
    {name: 'plant_front', x: 483, y: 644, w: 83, h: 108, z: 750, sways: true},
    {name: 'plant_sofa', x: 866, y: 260, w: 54, h: 87, z: 345, sways: true},
    {name: 'plant_cab', x: 1302, y: 411, w: 31, h: 42, z: 451, sways: true},
];

/** Where a walker stands at the board, at the cooler and when it comes in. */
export const BOARD_SPOT: Point = {x: 1045, y: 432};
export const COOLER_SPOT: Point = {x: 1222, y: 553};
export const DOOR_SPOT: Point = {x: 330, y: 712};

export interface HuddleSpot extends Point {
    /** Towards the others: 1 faces right, -1 left. */
    facing: 1 | -1;
}

/** Where hires stand to talk something through: in a half circle on the open floor by the bookcase, filled in this order. */
export const HUDDLE_SPOTS: readonly HuddleSpot[] = [
    {x: 838, y: 392, facing: 1},
    {x: 978, y: 398, facing: -1},
    {x: 908, y: 366, facing: 1},
    {x: 1042, y: 420, facing: -1},
];

/** Where idle sessions doze on the sofa; there is room for two. */
export const SOFA_SEATS: readonly Point[] = [
    {x: 770, y: 290},
    {x: 830, y: 281},
];

/** The Merge manager's lamp, the one light left on during a break. */
export const LAMP_SPOT: Point = {x: 900, y: 500};

export interface WalkGraph {
    nodes: Readonly<Record<string, Point>>;
    edges: readonly (readonly [string, string])[];
}

/** The node a desk sits at in the walk graph. */
export function deskNode(job: OfficeJob): string {
    return `desk:${job}`;
}

/** The node of a place in the huddle. */
export function huddleNode(spot: number): string {
    return `huddle:${spot}`;
}

export function isDeskNode(node: string): boolean {
    return node.startsWith('desk:');
}

/**
 * The aisles: one long one running from the front left, behind the middle
 * desks, up to the board and on to the cooler, with a branch between the
 * middle clusters and one down the right side for the desk there.
 */
const AISLE: Readonly<Record<string, Point>> = {
    a1: {x: 452, y: 678},
    a2: {x: 560, y: 622},
    a3: {x: 650, y: 580},
    a4: {x: 700, y: 562},
    a5: {x: 760, y: 520},
    a6: {x: 850, y: 478},
    a7: {x: 900, y: 452},
    a8: {x: 990, y: 440},
    a9: {x: 1100, y: 470},
    a10: {x: 1170, y: 520},
    m1: {x: 700, y: 612},
    m2: {x: 805, y: 668},
    e1: {x: 1180, y: 612},
    e2: {x: 1010, y: 662},
};

export const WALK_GRAPH: WalkGraph = {
    nodes: {
        ...AISLE,
        ...Object.fromEntries(OFFICE_JOBS.map((job) => [deskNode(job), DESK_SEATS[job]])),
        ...Object.fromEntries(HUDDLE_SPOTS.map(({x, y}, i) => [huddleNode(i), {x, y}])),
        board: BOARD_SPOT,
        cooler: COOLER_SPOT,
        door: DOOR_SPOT,
    },
    edges: [
        ['door', 'a1'],
        ['a1', 'a2'],
        ['a2', 'a3'],
        ['a3', 'a4'],
        ['a4', 'a5'],
        ['a5', 'a6'],
        ['a6', 'a7'],
        ['a7', 'a8'],
        ['a8', 'a9'],
        ['a9', 'a10'],
        ['a8', 'board'],
        ['a10', 'cooler'],
        ['a3', 'm1'],
        ['m1', 'm2'],
        ['a10', 'e1'],
        ['e1', 'e2'],
        ['a6', huddleNode(0)],
        ['a8', huddleNode(3)],
        ['a7', huddleNode(0)],
        ['a7', huddleNode(1)],
        ['a8', huddleNode(1)],
        [huddleNode(0), huddleNode(2)],
        [huddleNode(1), huddleNode(2)],
        [deskNode('reviewer'), 'a1'],
        [deskNode('correspondent'), 'a2'],
        [deskNode('runner'), 'a4'],
        [deskNode('issue'), 'a5'],
        [deskNode('merge'), 'a6'],
        [deskNode('bug'), 'm1'],
        [deskNode('schedule'), 'm2'],
        [deskNode('secretary'), 'e2'],
    ],
};
