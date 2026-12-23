/**
 * The hires on vacation: an island painted like the office, each of them at
 * its own adventure. Clicked, one opens its desk, as in the office.
 *
 * Every loop follows `--loop-state`, paused while the window is unseen, and
 * none runs with reduced motion.
 */
import islandArt from './art/island.jpg';
import balloonArt from './art/balloon.png';
import hullArt from './art/hull.png';
import {SCENE_HEIGHT, SCENE_WIDTH} from '../../../domain/office/scene';
import {BALLOON, HULL} from '../../../domain/office/vacation';
import {FEET, PatchFigure, figureHeight} from './PatchFigure';
import {OfficeTag} from './OfficeTag';
import type {CSSProperties, JSX} from 'react';
import type {Rect, TravellingWorker} from '../../../domain/office/vacation';

export interface AdventuresProps {
    travellers: readonly TravellingWorker[];
    scale: number;
    /** The window is unseen: hold everything. */
    still: boolean;
    onOpenDesk(workerId: string): void;
}

function placed({x, y, w, h}: Rect): CSSProperties {
    return {left: x, top: y, width: w, height: h};
}

export function Adventures({travellers, scale, still, onOpenDesk}: AdventuresProps): JSX.Element {
    const flying = travellers.find(({adventure}) => adventure.motion === 'fly');
    return (
        <div className={`office-island${still ? ' is-still' : ''}`} data-testid="office-adventures">
            <div
                className="office-stage"
                style={{width: SCENE_WIDTH, height: SCENE_HEIGHT, transform: `translate(-50%, -50%) scale(${scale})`}}>
                <img
                    className="office-painting"
                    src={islandArt}
                    alt="An island with a snowy mountain, a jungle temple, a desert pyramid, a campsite, a beach and a lagoon"
                    width={SCENE_WIDTH}
                    height={SCENE_HEIGHT}
                />
                <span className="office-campfire" />

                {/* The balloon drifts with whoever flies it, who stands behind the basket's near side. */}
                <div className="office-balloon">
                    <img src={balloonArt} alt="" style={placed(BALLOON)} />
                    {flying && <AdventurePatch {...flying} onOpenDesk={onOpenDesk} />}
                    {flying && <img className="office-basket" src={balloonArt} alt="" style={placed(BALLOON)} />}
                    {flying && <AdventureTag {...flying} />}
                </div>

                {travellers
                    .filter((traveller) => traveller !== flying)
                    .map((traveller) => (
                        <AdventurePatch key={traveller.worker.id} {...traveller} onOpenDesk={onOpenDesk} />
                    ))}
                <img className="office-hull" src={hullArt} alt="" style={placed(HULL)} />
                {travellers
                    .filter((traveller) => traveller !== flying)
                    .map((traveller) => (
                        <AdventureTag key={traveller.worker.id} {...traveller} />
                    ))}
            </div>
        </div>
    );
}

function AdventurePatch({
    worker,
    adventure,
    onOpenDesk,
}: TravellingWorker & {onOpenDesk(workerId: string): void}): JSX.Element {
    const {at, size, line, motion} = adventure;
    return (
        <button
            type="button"
            className="office-traveller"
            data-testid={`office-traveller-${worker.id}`}
            aria-label={`${worker.name}, on vacation: ${line}`}
            style={{left: at.x - size / 2, top: at.y - figureHeight(size) * FEET}}
            onClick={() => onOpenDesk(worker.id)}>
            <span className={`office-adventure is-${motion}`}>
                <PatchFigure kind={worker.job} size={size} shadow={motion !== 'fly' && motion !== 'sail'} />
            </span>
        </button>
    );
}

function AdventureTag({worker, adventure}: TravellingWorker): JSX.Element {
    const {at, line, motion} = adventure;
    return (
        <span className="office-tag-anchor is-adventure" style={{left: at.x, top: at.y}}>
            <OfficeTag name={worker.name} line={line} tone="idle" style={{top: motion === 'fly' ? 30 : 6}} />
        </span>
    );
}
