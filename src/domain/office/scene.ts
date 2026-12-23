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
    /** The shape cut out of the painting: CSS polygon points from the slice's top left. */
    outline: string;
}

/** The desks and plants cut out of the painting, each drawn at its floor line. */
export const SLICES: readonly Slice[] = [
    {
        name: 'r2',
        x: 713, y: 513, w: 165, h: 151, z: 617,
        sways: false,
        outline:
            '68px 0px, 124px 3px, 150px 33px, 164px 66px, 164px 78px, 112px 100px, 112px 150px, 15px 143px, 4px 101px, 1px 39px, 60px 17px',
    },
    {
        name: 'r1',
        x: 860, y: 412, w: 163, h: 172, z: 500,
        sways: false,
        outline:
            '52px 0px, 78px 11px, 73px 38px, 107px 33px, 115px 51px, 144px 58px, 163px 87px, 160px 109px, 114px 172px, 69px 165px, 39px 163px, 13px 154px, 4px 120px, 0px 56px, 41px 55px, 42px 35px',
    },
    {
        name: 'r3',
        x: 985, y: 495, w: 166, h: 145, z: 600,
        sways: false,
        outline:
            '69px 1px, 121px 14px, 154px 40px, 166px 70px, 164px 83px, 110px 145px, 1px 145px, 1px 42px',
    },
    {
        name: 'plant_front',
        x: 483, y: 644, w: 83, h: 108, z: 750,
        sways: true,
        outline:
            '0px 1px, 82px 6px, 83px 58px, 83px 69px, 66px 75px, 62px 106px, 24px 108px, 24px 75px, 12px 69px',
    },
    {
        name: 'plant_sofa',
        x: 866, y: 260, w: 54, h: 87, z: 345,
        sways: true,
        outline:
            '0px 0px, 54px 0px, 54px 45px, 47px 52px, 47px 87px, 11px 87px, 10px 52px',
    },
    {
        name: 'plant_cab',
        x: 1302, y: 411, w: 31, h: 42, z: 451,
        sways: true,
        outline:
            '1px 0px, 31px 0px, 30px 42px, 3px 42px',
    },
];

/** The room's outer edge in the painting, as CSS polygon points: around it the painting is transparent. */
export const ROOM_OUTLINE =
    '64px 340px, 717px 23px, 723px 23px, 1376px 345px, 1376px 557px, 723px 885px, 717px 885px, 480px 766px, ' +
    '428px 790px, 290px 721px, 290px 703px, 321px 687px, 64px 558px';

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
