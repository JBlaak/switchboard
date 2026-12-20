/**
 * The office (#572): the painted room with a desk per hired worker, the
 * idle sessions dozing on the sofa and the board, shown on the empty screen
 * in place of the Patch family once the office is shown.
 *
 * The scene is laid out in the painting's 1440×900 space and scaled to fit.
 * Every Patch and every slice of the painting (desks, plants) is drawn at its
 * floor line as its z-index, so a Patch walking the aisles passes behind the
 * desks and plants nearer than it. Patches walk only when they earn it
 * (`earnedWalks`: a note to the board, a new hire in from the door) or after
 * sitting idle a while (water), at most two at once.
 *
 * `still` holds everything (the window unseen): running walks pause, no new
 * walk starts and the loops stop. A break is still too, and draws the break
 * view instead: lights down, everyone asleep at their desk but the Merge
 * manager, an "On a break" sign on the board. Reduced motion keeps the walks
 * as fades and drops the loops.
 */
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import officeArt from './art/office.jpg';
import r1Art from './art/r1.png';
import r2Art from './art/r2.png';
import r3Art from './art/r3.png';
import plantFrontArt from './art/plant_front.png';
import plantSofaArt from './art/plant_sofa.png';
import plantCabArt from './art/plant_cab.png';
import {SCENE_HEIGHT, SCENE_WIDTH, SLICES, SOFA_SEATS} from '../../../domain/office/scene';
import {admitWalks, assignDesks, earnedWalks, thirstiest} from '../../../domain/office/model';
import {FEET, PatchFigure, figureHeight} from './PatchFigure';
import {FIGURE_SIZE, Walker} from './Walker';
import {OfficeTag} from './OfficeTag';
import {Ambient} from './Ambient';
import {BreakLights, BreakSign, breakTagLine} from './BreakLights';
import type {CSSProperties, JSX, RefObject} from 'react';
import type {OfficeModel, OfficeWorker, WalkKind, WalkRequest} from '../../../domain/office/model';
import type {TagTone} from './OfficeTag';

const SLICE_ART: Record<string, string> = {
    r1: r1Art,
    r2: r2Art,
    r3: r3Art,
    plant_front: plantFrontArt,
    plant_sofa: plantSofaArt,
    plant_cab: plantCabArt,
};

/** How often a seen office checks whether someone has sat idle long enough for water. */
const THIRST_CHECK_MS = 15_000;

const SOFA_SIZE = 76;

export interface OfficeProps {
    model: OfficeModel;
    /** The window is unseen: hold everything. */
    still: boolean;
    reducedMotion: boolean;
    /** How long a worker sits idle before it goes for water (shorter in the preview). */
    waterAfterMs?: number;
    onOpenDesk(workerId: string): void;
    onOpenBoard(): void;
    onOpenSession(sessionId: string): void;
}

function tagStyle(y: number): CSSProperties {
    return {top: y - (figureHeight(FIGURE_SIZE) * 0.58 + 40)};
}

function toneOf(worker: OfficeWorker): TagTone {
    return worker.state === 'busy' ? 'working' : worker.state === 'note' ? 'note' : 'idle';
}

/** Fit the scene in its box, centred: answers the scale. */
function useFit(box: RefObject<HTMLDivElement | null>): number {
    const [scale, setScale] = useState(1);
    useLayoutEffect(() => {
        const element = box.current;
        if (!element) return;
        const fit = (): void => {
            const {width, height} = element.getBoundingClientRect();
            if (width > 0 && height > 0) setScale(Math.min(width / SCENE_WIDTH, height / SCENE_HEIGHT));
        };
        fit();
        const observer = new ResizeObserver(fit);
        observer.observe(element);
        return () => observer.disconnect();
    }, [box]);
    return scale;
}

export function Office({
    model,
    still,
    reducedMotion,
    waterAfterMs,
    onOpenDesk,
    onOpenBoard,
    onOpenSession,
}: OfficeProps): JSX.Element {
    const box = useRef<HTMLDivElement>(null);
    const scale = useFit(box);
    const onBreak = model.break.on;
    const hold = still || onBreak;
    const {seated, free} = useMemo(() => assignDesks(model.workers), [model.workers]);

    // ── Walks ──
    const [walking, setWalking] = useState<ReadonlyMap<string, WalkKind>>(new Map());
    const [queue, setQueue] = useState<readonly WalkRequest[]>([]);
    const [unstuck, setUnstuck] = useState<ReadonlySet<string>>(new Set());
    const [drinking, setDrinking] = useState(0);
    const previous = useRef<OfficeModel | null>(null);
    const idleSince = useRef(new Map<string, number>());

    const request = useCallback((requests: WalkRequest[]) => {
        if (requests.length) setQueue((waiting) => [...waiting, ...requests]);
    }, []);

    // The walks a change earns; none while held, so a return does not replay what happened unseen.
    useEffect(() => {
        const earned = earnedWalks(previous.current, model);
        previous.current = model;
        if (!hold) request(earned);
        const now = Date.now();
        for (const worker of model.workers) {
            if (worker.state !== 'idle') idleSince.current.delete(worker.id);
            else if (!idleSince.current.has(worker.id)) idleSince.current.set(worker.id, now);
        }
    }, [model, hold, request]);

    // A break sends everyone back to their desk and forgets the queue.
    useEffect(() => {
        if (!onBreak) return;
        setQueue([]);
        setWalking(new Map());
        setUnstuck(new Set());
        setDrinking(0);
    }, [onBreak]);

    // Start what may start: at most two walking, one walk each.
    useEffect(() => {
        if (hold || !queue.length) return;
        const known = new Set(seated.map((s) => s.worker.id));
        const {start, waiting} = admitWalks(
            queue.filter((r) => known.has(r.workerId)),
            new Set(walking.keys()),
        );
        if (!start.length) return;
        setQueue(waiting);
        setWalking((now) => new Map([...now, ...start.map((r): [string, WalkKind] => [r.workerId, r.kind])]));
        const boards = start.filter((r) => r.kind === 'board').map((r) => r.workerId);
        if (boards.length) setUnstuck((now) => new Set([...now, ...boards]));
    }, [queue, walking, hold, seated]);

    // Idle a while: off for some water.
    useEffect(() => {
        if (hold) return;
        const timer = setInterval(() => {
            const sitting = model.workers.filter((worker) => !walking.has(worker.id));
            const thirsty = thirstiest(sitting, idleSince.current, Date.now(), waterAfterMs);
            if (!thirsty) return;
            idleSince.current.set(thirsty, Date.now());
            request([{workerId: thirsty, kind: 'water'}]);
        }, THIRST_CHECK_MS);
        return () => clearInterval(timer);
    }, [hold, model.workers, walking, waterAfterMs, request]);

    const finish = (workerId: string): void => {
        setWalking((now) => {
            const next = new Map(now);
            next.delete(workerId);
            return next;
        });
        setUnstuck((now) => {
            if (!now.has(workerId)) return now;
            const next = new Set(now);
            next.delete(workerId);
            return next;
        });
        if (idleSince.current.has(workerId)) idleSince.current.set(workerId, Date.now());
    };

    const notesUp = Math.max(0, model.boardNotes - unstuck.size);
    const merge = seated.find((s) => s.job === 'merge');
    const height = figureHeight(FIGURE_SIZE);

    return (
        <div
            ref={box}
            className={`office${hold ? ' is-still' : ''}${onBreak ? ' is-break' : ''}`}
            data-testid="office"
            data-break={onBreak ? 'on' : 'off'}
        >
            <div
                className="office-stage"
                style={{width: SCENE_WIDTH, height: SCENE_HEIGHT, transform: `translate(-50%, -50%) scale(${scale})`}}
            >
                <img
                    className="office-painting"
                    src={officeArt}
                    alt="The office: desks, a coffee corner with a sofa, bookshelves, the board, a printer and a water cooler"
                    width={SCENE_WIDTH}
                    height={SCENE_HEIGHT}
                />

                <button
                    type="button"
                    className="office-board"
                    aria-label={onBreak ? 'The board: on a break' : `The board: ${notesUp} notes for you`}
                    onClick={onOpenBoard}
                >
                    {onBreak ? (
                        <BreakSign pause={model.break} />
                    ) : (
                        Array.from({length: Math.min(notesUp, 8)}, (_, i) => (
                            <span
                                key={i}
                                className="office-sticky"
                                style={{left: 8 + (i % 3) * 30, top: 10 + Math.floor(i / 3) * 30}}
                            />
                        ))
                    )}
                </button>

                {!onBreak && <Ambient glug={drinking > 0} laptopBusy={merge?.worker.state === 'busy'} />}

                {SLICES.map((slice) => (
                    <span
                        key={slice.name}
                        className="office-slice"
                        style={{left: slice.x, top: slice.y, zIndex: slice.z}}
                    >
                        <img
                            className={slice.sways && !onBreak ? 'office-sway' : undefined}
                            src={SLICE_ART[slice.name]}
                            alt=""
                            width={slice.w}
                            height={slice.h}
                            style={slice.sways ? {animationDelay: `-${slice.name.length % 4}s`} : undefined}
                        />
                    </span>
                ))}

                {seated.map(({worker, job, seat}, i) => {
                    if (walking.has(worker.id)) return null;
                    const asleep = onBreak && job !== 'merge';
                    const tilt = asleep ? (i % 2 ? -7 : 6) : 0;
                    return (
                        <button
                            key={worker.id}
                            type="button"
                            className="office-seat"
                            data-testid={`office-seat-${worker.id}`}
                            aria-label={`${worker.name}: ${worker.status}`}
                            style={{left: seat.x - FIGURE_SIZE / 2, top: seat.y - height * FEET, zIndex: seat.y}}
                            onClick={() => onOpenDesk(worker.id)}
                        >
                            <span
                                className={
                                    onBreak ? 'office-pose' : `office-pose ${worker.state === 'busy' ? 'office-busy' : 'office-breathe'}`
                                }
                                style={
                                    onBreak
                                        ? {transform: asleep ? `rotate(${tilt}deg) scale(1.02, 0.96)` : undefined}
                                        : {animationDelay: `-${(i * 0.7).toFixed(1)}s`}
                                }
                            >
                                <PatchFigure kind={job} size={FIGURE_SIZE} sleep={asleep} />
                            </span>
                        </button>
                    );
                })}

                {!onBreak &&
                    seated
                        .filter(({worker}) => walking.has(worker.id))
                        .map(({worker, job, seat}) => (
                            <Walker
                                key={worker.id}
                                worker={worker}
                                job={job}
                                seat={seat}
                                kind={walking.get(worker.id)!}
                                paused={still}
                                reducedMotion={reducedMotion}
                                onStuck={() =>
                                    setUnstuck((now) => {
                                        const next = new Set(now);
                                        next.delete(worker.id);
                                        return next;
                                    })
                                }
                                onDrinking={(on) => setDrinking((n) => Math.max(0, n + (on ? 1 : -1)))}
                                onDone={() => finish(worker.id)}
                            />
                        ))}

                {model.sofa.map((session, i) => {
                    const seat = SOFA_SEATS[i]!;
                    return (
                        <button
                            key={session.id}
                            type="button"
                            className="office-dozer"
                            aria-label={`${session.name}, idle on the sofa`}
                            style={{
                                left: seat.x - SOFA_SIZE / 2,
                                top: seat.y - figureHeight(SOFA_SIZE) * FEET,
                                zIndex: 340,
                            }}
                            onClick={() => onOpenSession(session.id)}
                        >
                            <span
                                className={onBreak ? 'office-pose' : 'office-pose office-doze'}
                                style={onBreak ? undefined : {animationDelay: `-${i * 1.7}s`}}
                            >
                                <PatchFigure kind="patch" size={SOFA_SIZE} sleep />
                            </span>
                        </button>
                    );
                })}

                {onBreak && <BreakLights />}

                {/* The z's over the sleepers: drifting on the sofa, still over the desks during a break. */}
                {!onBreak &&
                    model.sofa.map((session, i) => (
                        <span
                            key={session.id}
                            className="office-z is-drifting"
                            style={{left: SOFA_SEATS[i]!.x + 16, top: SOFA_SEATS[i]!.y - 54, animationDelay: `${i * 1.5}s`}}
                        >
                            z
                        </span>
                    ))}
                {onBreak &&
                    seated
                        .filter(({job}) => job !== 'merge')
                        .map(({worker, seat}) => (
                            <span key={worker.id} className="office-z-pair" style={{left: seat.x + 18, top: seat.y - height * 0.62}}>
                                <span className="office-z">z</span>
                                <span className="office-z is-small">z</span>
                            </span>
                        ))}

                {/* Tags, above everything */}
                {!onBreak &&
                    seated
                        .filter(({worker}) => !walking.has(worker.id))
                        .map(({worker, seat}) => (
                            <span
                                key={worker.id}
                                className="office-tag-anchor"
                                style={{left: seat.x, ...tagStyle(seat.y)}}
                                onClick={() => onOpenDesk(worker.id)}
                            >
                                <OfficeTag name={worker.name} line={worker.status} tone={toneOf(worker)} />
                            </span>
                        ))}
                {!onBreak &&
                    free.map((desk) => (
                        <span key={desk.job} className="office-tag-anchor" style={{left: desk.seat.x, ...tagStyle(desk.seat.y)}}>
                            <OfficeTag name="Desk free" line={`${desk.name} · not hired`} tone="off" />
                        </span>
                    ))}
                {!onBreak && model.sofa.length > 0 && (
                    <span className="office-tag-anchor" style={{left: 800, top: 196}}>
                        <OfficeTag
                            name="On the sofa"
                            line={`${model.sofa.length} session${model.sofa.length === 1 ? '' : 's'} idle`}
                            tone="idle"
                        />
                    </span>
                )}
                {onBreak && merge && (
                    <span className="office-tag-anchor" style={{left: merge.seat.x, ...tagStyle(merge.seat.y)}}>
                        <OfficeTag
                            name={merge.worker.name}
                            line={merge.worker.status}
                            tone={merge.worker.state === 'busy' ? 'working' : 'idle'}
                        />
                    </span>
                )}
                {onBreak && seated.some(({job}) => job !== 'merge') && (
                    <span className="office-tag-anchor" style={{left: 560, top: 360}}>
                        <OfficeTag name="Everyone else" line="Asleep at their desks" tone="break" />
                    </span>
                )}
                <span className="office-tag-anchor" style={{left: 1088, top: onBreak ? 200 : 214}}>
                    {onBreak ? (
                        <OfficeTag name="On a break" line={breakTagLine(model.break)} tone="break" />
                    ) : (
                        <OfficeTag
                            name="The board"
                            line={notesUp ? `${notesUp} note${notesUp === 1 ? '' : 's'} for you` : 'Nothing for you'}
                            tone={notesUp ? 'you' : 'idle'}
                        />
                    )}
                </span>
            </div>
        </div>
    );
}
