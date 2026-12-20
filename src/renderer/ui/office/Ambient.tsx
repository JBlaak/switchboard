/**
 * The office's ambient life (#572): bubbles in the water cooler (a glug while
 * someone drinks), steam off the coffee machine, dust in the sunlight, a
 * sheet out of the printer and code scrolling on Pax's laptop. All of it is
 * CSS loops that follow `--loop-state`, so it holds still while the window is
 * unseen or the office is still, and none of it runs with reduced motion
 * (`_office.scss`). The break view leaves it out altogether.
 */
import type {JSX} from 'react';

const BUBBLES: readonly [number, number][] = [
    [7, 0],
    [15, 0.9],
    [21, 1.7],
    [11, 2.2],
];

const GLUG: readonly [number, number][] = [
    [6, 0],
    [16, 0.35],
    [12, 0.7],
];

const STEAM: readonly [number, number][] = [
    [0, 0],
    [4, 0.9],
    [-3, 1.8],
];

const MOTES: readonly [number, number, number][] = [
    [270, 470, 0],
    [320, 430, 1.2],
    [360, 500, 2.5],
    [410, 455, 3.6],
    [455, 410, 4.4],
    [300, 540, 5.1],
    [500, 470, 1.9],
    [390, 560, 3.1],
    [540, 430, 6.0],
    [470, 520, 0.7],
    [350, 400, 4.9],
    [520, 560, 2.2],
];

export interface AmbientProps {
    /** Someone is drinking at the cooler. */
    glug: boolean;
    /** Pax is at work: code scrolls on the laptop. */
    laptopBusy: boolean;
}

export function Ambient({glug, laptopBusy}: AmbientProps): JSX.Element {
    return (
        <>
            <div className="office-bottle">
                {BUBBLES.map(([x, delay]) => (
                    <span key={x} className="office-bubble" style={{left: x, animationDelay: `-${delay}s`}} />
                ))}
                {glug && (
                    <div className="office-glug" data-testid="office-glug">
                        {GLUG.map(([x, delay]) => (
                            <span key={x} className="office-bubble" style={{left: x, animationDelay: `-${delay}s`}} />
                        ))}
                    </div>
                )}
            </div>
            {STEAM.map(([dx, delay]) => (
                <span key={dx} className="office-steam" style={{left: 636 + dx, top: 218, animationDelay: `-${delay}s`}} />
            ))}
            <span className="office-sheet" />
            <span className={`office-screen${laptopBusy ? ' is-busy' : ''}`} />
            {MOTES.map(([x, y, delay]) => (
                <span key={`${x}-${y}`} className="office-mote" style={{left: x, top: y, animationDelay: `-${delay}s`}} />
            ))}
        </>
    );
}
