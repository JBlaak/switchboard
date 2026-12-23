/**
 * The workforce on vacation: who goes, and the adventure each has.
 *
 * Everybody but the Merge manager leaves the office through the door, and is
 * then seen on the island (`island.jpg`, painted in the office's own 1440×900
 * space). Pax stays at his desk with Patch, shown in a corner beside it
 * (`OFFICE_FRAME`). Back from vacation they come in through the door again.
 */
import type {OfficeModel, OfficeWorker} from './model';
import type {OfficeJob, Point} from './scene';

/** Everyone but the Merge manager, who keeps landing. */
export type Traveller = Exclude<OfficeJob, 'merge'>;

export interface Rect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
}

/** How a Patch moves on its adventure; each is a loop of its own in `_office-vacation.scss`. */
export type AdventureMotion = 'explore' | 'cheer' | 'fly' | 'toast' | 'sail' | 'dig' | 'sunbathe';

export interface Adventure {
    /** Where its feet are, in the island's scene px. */
    readonly at: Point;
    /** How wide it is drawn. */
    readonly size: number;
    /** What it is up to, for its tag. */
    readonly line: string;
    readonly motion: AdventureMotion;
}

export const ADVENTURES: Readonly<Record<Traveller, Adventure>> = {
    reviewer: {at: {x: 598, y: 222}, size: 78, line: 'On the summit', motion: 'cheer'},
    correspondent: {at: {x: 207, y: 219}, size: 62, line: 'Delivering airmail', motion: 'fly'},
    bug: {at: {x: 318, y: 442}, size: 80, line: 'Exploring a temple', motion: 'explore'},
    schedule: {at: {x: 884, y: 442}, size: 80, line: 'Digging in the sand', motion: 'dig'},
    secretary: {at: {x: 668, y: 512}, size: 78, line: 'Toasting marshmallows', motion: 'toast'},
    issue: {at: {x: 412, y: 584}, size: 78, line: 'Counting seashells', motion: 'sunbathe'},
    runner: {at: {x: 578, y: 640}, size: 66, line: 'Sailing the lagoon', motion: 'sail'},
};

/** The balloon Pattie flies in, drawn larger than it was painted. */
export const BALLOON: Rect = {x: 137, y: 28, w: 142, h: 216};

/** The boat's near side, in front of whoever sails it. */
export const HULL: Rect = {x: 552, y: 607, w: 81, h: 42};

/** Where the office is shown during a vacation, in the island's scene px, and the part of the room seen there. */
export const OFFICE_FRAME: Rect = {x: 990, y: 420, w: 420, h: 340};
export const OFFICE_CORNER: Rect = {x: 548, y: 378, w: 531, h: 430};

/** The whole room. */
export const WHOLE_SCENE: Rect = {x: 0, y: 0, w: 1440, h: 900};

/** Patch's place while the hires are away: the big desk at the front. */
export const PATCH_SEAT: Point = {x: 630, y: 726};

export function isTraveller(job: OfficeJob): job is Traveller {
    return job !== 'merge';
}

export interface TravellingWorker {
    readonly worker: OfficeWorker;
    readonly adventure: Adventure;
}

export function isOnVacation(model: OfficeModel): boolean {
    return model.break.on && model.break.reason === 'vacation';
}

/** Who is away and what each is doing, furthest back first. */
export function travellersOf(model: OfficeModel): TravellingWorker[] {
    if (!isOnVacation(model)) return [];
    return model.workers
        .flatMap((worker) => (isTraveller(worker.job) ? [{worker, adventure: ADVENTURES[worker.job]}] : []))
        .sort((a, b) => a.adventure.at.y - b.adventure.at.y);
}

/** The office with everybody gone but the Merge manager; the sofa empties too, only Patch is in with him. */
export function officeWhileAway(model: OfficeModel): OfficeModel {
    return {...model, workers: model.workers.filter((worker) => !isTraveller(worker.job)), sofa: []};
}

/** Who comes back: in the office again right after a vacation. */
export function returned(previous: OfficeModel | null, next: OfficeModel): boolean {
    return previous !== null && isOnVacation(previous) && !next.break.on;
}

/** Between two coming in, so they do not walk in as one. */
export const ARRIVE_EVERY_MS = 550;
