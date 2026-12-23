/**
 * The office (#572): the painted room with a desk per hired worker, the
 * idle sessions dozing on the sofa and the board, shown on the empty screen
 * in place of the Patch family once the office is shown.
 *
 * The scene is laid out in the painting's 1440×900 space and scaled to fit.
 * Every Patch and every slice of the painting (desks, plants) is drawn at its
 * floor line as its z-index, so a Patch walking the aisles passes behind the
 * desks and plants nearer than it. Patches walk only when they earn it: a
 * note to the board (`earnedWalks`), a new hire in from the door, a talk
 * between hires (`useHuddlePlay`), or after sitting idle a while (water).
 * Each hire is one `Actor` all along, which only ever moves by walking.
 *
 * What the office plays runs behind what really happens and never holds it
 * up: a note a talk led to is on the board while they are still talking.
 *
 * `still` holds everything (the window unseen): running walks pause, no new
 * walk starts and the loops stop. A break is still too, once whoever was out
 * has walked back, and draws the break view instead: lights down, everyone
 * asleep at their desk but the Merge manager, an "On a break" sign on the board. Reduced motion keeps the walks
 * as fades and drops the loops.
 *
 * On vacation everyone but the Merge manager walks out of the door, and
 * `onEveryoneOut` is told; from then on the host gives a model without them
 * (`officeWhileAway`) and shows them on their island (`Adventures`), with
 * `view` zoomed in on Pax and Patch. Back again, they walk in at the door.
 */
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import officeArt from './art/office.jpg';
import r1Art from './art/r1.png';
import r2Art from './art/r2.png';
import r3Art from './art/r3.png';
import plantFrontArt from './art/plant_front.png';
import plantSofaArt from './art/plant_sofa.png';
import plantCabArt from './art/plant_cab.png';
import {HUDDLE_SPOTS, SCENE_HEIGHT, SCENE_WIDTH, SLICES, SOFA_SEATS, huddleNode} from '../../../domain/office/scene';
import {admitWalks, assignDesks, earnedWalks, newcomers, thirstiest} from '../../../domain/office/model';
import {
    ARRIVE_EVERY_MS,
    PATCH_SEAT,
    WHOLE_SCENE,
    isOnVacation,
    isTraveller,
    returned,
} from '../../../domain/office/vacation';
import {FEET, PatchFigure, figureHeight} from './PatchFigure';
import {Actor, FIGURE_SIZE} from './Actor';
import {useHuddlePlay} from './use-huddle-play';
import {OfficeTag} from './OfficeTag';
import {useFit} from './use-fit';
import {Ambient} from './Ambient';
import {BreakLights, BreakSign, breakTagLine} from './BreakLights';
import type {JSX} from 'react';
import type {OfficeModel, OfficeWorker, WalkKind, WalkRequest} from '../../../domain/office/model';
import type {Rect} from '../../../domain/office/vacation';
import type {Doing, Errand} from './Actor';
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

/** On vacation: out, whatever they were at. */
const TO_THE_DOOR: Errand = {kind: 'door', node: 'door'};

export interface OfficeProps {
    model: OfficeModel;
    /** The window is unseen: hold everything. */
    still: boolean;
    reducedMotion: boolean;
    /** How long a worker sits idle before it goes for water (shorter in the preview). */
    waterAfterMs?: number;
    /** The part of the room to show; all of it when absent. */
    view?: Rect;
    /** On vacation: the last one is out of the door. */
    onEveryoneOut?(): void;
    onOpenDesk(workerId: string): void;
    onOpenBoard(): void;
    onOpenSession(sessionId: string): void;
}

/** Who is away from its desk. */
function away(doing: ReadonlyMap<string, Doing>): string[] {
    return [...doing].filter(([, what]) => what !== 'desk').map(([id]) => id);
}

function toneOf(worker: OfficeWorker): TagTone {
    return worker.state === 'busy' ? 'working' : worker.state === 'note' ? 'note' : 'idle';
}

export function Office({
    model,
    still,
    reducedMotion,
    waterAfterMs,
    view = WHOLE_SCENE,
    onEveryoneOut,
    onOpenDesk,
    onOpenBoard,
    onOpenSession,
}: OfficeProps): JSX.Element {
    const box = useRef<HTMLDivElement>(null);
    const scale = useFit(box, view.w, view.h);
    const onVacation = isOnVacation(model);
    /** Asleep at their desks, the lights down; a vacation leaves the office as it is. */
    const onBreak = model.break.on && !onVacation;
    const hold = still || model.break.on;
    const {seated} = useMemo(() => assignDesks(model.workers), [model.workers]);

    // ── Walks ──
    const [walking, setWalking] = useState<ReadonlyMap<string, WalkKind>>(new Map());
    const [queue, setQueue] = useState<readonly WalkRequest[]>([]);
    const [unstuck, setUnstuck] = useState<ReadonlySet<string>>(new Set());
    const [doing, setDoing] = useState<ReadonlyMap<string, Doing>>(new Map());
    const previous = useRef<OfficeModel | null>(null);
    const idleSince = useRef(new Map<string, number>());
    /** Who was not there at the last look: they come in from the door. */
    const entering = still ? [] : newcomers(previous.current, model);
    const comingBack = returned(previous.current, model);

    /** Who was called to the huddle at the last render, so standing at the board is not taken for it. */
    const huddling = useRef<ReadonlySet<string>>(new Set());
    const inOffice = new Set(seated.map((s) => s.worker.id));
    const huddle = useHuddlePlay(model.huddles, {
        still,
        onBreak: model.break.on,
        isThere: (id) => !inOffice.has(id) || (huddling.current.has(id) && doing.get(id) === 'there'),
    });
    const members = huddle.members.filter((id) => inOffice.has(id));
    const {leads} = huddle;

    const request = useCallback((requests: WalkRequest[]) => {
        if (requests.length) setQueue((waiting) => [...waiting, ...requests]);
    }, []);

    // The walks a change earns; none while held, so a return does not replay what happened unseen.
    useEffect(() => {
        const talking = new Set(model.workers.map((worker) => worker.id).filter(leads));
        const earned = earnedWalks(previous.current, model, talking);
        previous.current = model;
        if (!hold) request(earned);
        const now = Date.now();
        for (const worker of model.workers) {
            if (worker.state !== 'idle') idleSince.current.delete(worker.id);
            else if (!idleSince.current.has(worker.id)) idleSince.current.set(worker.id, now);
        }
        // `leads` is read as it stands when the model changes.
    }, [model, hold, request]);

    // A talk comes before an errand: whoever is called sets off from where it is, its note just goes up.
    const called = members.join(' ');
    useEffect(() => {
        const ids = new Set(called.split(' ').filter(Boolean));
        huddling.current = ids;
        const without = <T,>(from: ReadonlyMap<string, T>): ReadonlyMap<string, T> =>
            [...from.keys()].some((id) => ids.has(id)) ? new Map([...from].filter(([id]) => !ids.has(id))) : from;
        setWalking(without);
        setQueue((now) => (now.some((r) => ids.has(r.workerId)) ? now.filter((r) => !ids.has(r.workerId)) : now));
        setUnstuck((now) =>
            [...now].some((id) => ids.has(id)) ? new Set([...now].filter((id) => !ids.has(id))) : now,
        );
    }, [called]);

    // A break sends everyone back to their desk, a vacation out of the door; both forget the queue.
    useEffect(() => {
        if (!model.break.on) return;
        setQueue([]);
        setWalking(new Map());
        setUnstuck(new Set());
    }, [model.break.on]);

    const everyoneOut =
        onVacation && seated.every(({worker, job}) => !isTraveller(job) || doing.get(worker.id) === 'out');
    useEffect(() => {
        if (everyoneOut) onEveryoneOut?.();
    }, [everyoneOut, onEveryoneOut]);

    // Start what may start: at most two walking, one walk each.
    useEffect(() => {
        if (hold || !queue.length) return;
        const known = new Set(seated.map((s) => s.worker.id));
        const {start, waiting} = admitWalks(
            queue.filter((r) => known.has(r.workerId)),
            new Set([...walking.keys(), ...away(doing)]),
        );
        if (!start.length) return;
        setQueue(waiting);
        setWalking((now) => new Map([...now, ...start.map((r): [string, WalkKind] => [r.workerId, r.kind])]));
        const boards = start.filter((r) => r.kind === 'board').map((r) => r.workerId);
        if (boards.length) setUnstuck((now) => new Set([...now, ...boards]));
    }, [queue, walking, doing, hold, seated]);

    // Idle a while: off for some water.
    useEffect(() => {
        if (hold) return;
        const timer = setInterval(() => {
            const sitting = model.workers.filter(
                (worker) => !walking.has(worker.id) && (doing.get(worker.id) ?? 'desk') === 'desk',
            );
            const thirsty = thirstiest(sitting, idleSince.current, Date.now(), waterAfterMs);
            if (!thirsty) return;
            idleSince.current.set(thirsty, Date.now());
            request([{workerId: thirsty, kind: 'water'}]);
        }, THIRST_CHECK_MS);
        return () => clearInterval(timer);
    }, [hold, model.workers, walking, doing, waterAfterMs, request]);

    /** Its note is up, or it did not take one there after all. */
    const stuck = (workerId: string): void =>
        setUnstuck((now) => (now.has(workerId) ? new Set([...now].filter((id) => id !== workerId)) : now));

    /** Done where it went: back to its desk. */
    const finish = (workerId: string): void => {
        stuck(workerId);
        setWalking((now) => new Map([...now].filter(([id]) => id !== workerId)));
    };

    const nowDoing = (workerId: string, what: Doing): void => {
        setDoing((now) => (now.get(workerId) === what ? now : new Map([...now, [workerId, what]])));
        if (what === 'desk' && idleSince.current.has(workerId)) idleSince.current.set(workerId, Date.now());
    };

    const errandOf = (workerId: string): Errand | null => {
        if (onVacation) return seated.some((s) => s.worker.id === workerId && isTraveller(s.job)) ? TO_THE_DOOR : null;
        const spot = members.indexOf(workerId);
        if (spot >= 0) return {kind: 'huddle', node: huddleNode(spot), facing: HUDDLE_SPOTS[spot]!.facing};
        const kind = walking.get(workerId);
        return kind ? {kind, node: kind === 'board' ? 'board' : 'cooler'} : null;
    };

    const tagOf = (worker: OfficeWorker): {line: string; tone: TagTone} => {
        const kind = errandOf(worker.id)?.kind;
        if (kind === 'huddle') return {line: '', tone: 'idle'};
        if (kind === 'door') return {line: 'Off on vacation', tone: 'idle'};
        if (kind)
            return {
                line: kind === 'board' ? 'Note for you' : 'Getting water',
                tone: kind === 'board' ? 'note' : 'idle',
            };
        return {line: worker.status, tone: toneOf(worker)};
    };

    const isOut = (workerId: string): boolean => (doing.get(workerId) ?? 'desk') !== 'desk';
    const drinking = [...walking].some(([id, kind]) => kind === 'water' && doing.get(id) === 'there');
    const notesUp = Math.max(0, model.boardNotes - unstuck.size);
    const merge = seated.find((s) => s.job === 'merge');
    const height = figureHeight(FIGURE_SIZE);

    return (
        <div
            ref={box}
            className={`office${still || onBreak ? ' is-still' : ''}${onBreak ? ' is-break' : ''}`}
            data-testid="office"
            data-break={onBreak ? 'on' : 'off'}
            data-vacation={onVacation ? 'on' : 'off'}>
            <div
                className="office-stage"
                style={{
                    width: SCENE_WIDTH,
                    height: SCENE_HEIGHT,
                    transform: `translate(-50%, -50%) scale(${scale}) translate(${SCENE_WIDTH / 2 - view.x - view.w / 2}px, ${SCENE_HEIGHT / 2 - view.y - view.h / 2}px)`,
                }}>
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
                    onClick={onOpenBoard}>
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

                {!onBreak && <Ambient glug={drinking} laptopBusy={merge?.worker.state === 'busy'} />}

                {SLICES.map((slice) => (
                    <span
                        key={slice.name}
                        className="office-slice"
                        style={{left: slice.x, top: slice.y, zIndex: slice.z}}>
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

                {seated.map(({worker, job}, i) => {
                    const asleep = onBreak && job !== 'merge' && !isOut(worker.id);
                    const busy = worker.state === 'busy' && !isOut(worker.id);
                    return (
                        <Actor
                            key={worker.id}
                            worker={worker}
                            job={job}
                            entering={
                                entering.includes(worker.id)
                                    ? {
                                          line: comingBack ? 'Back from vacation' : 'Just hired',
                                          afterMs: entering.indexOf(worker.id) * ARRIVE_EVERY_MS,
                                      }
                                    : null
                            }
                            errand={onBreak ? null : errandOf(worker.id)}
                            paused={still}
                            reducedMotion={reducedMotion}
                            asleep={asleep}
                            pose={
                                onBreak
                                    ? {
                                          className: 'office-pose',
                                          style: asleep
                                              ? {transform: `rotate(${i % 2 ? -7 : 6}deg) scale(1.02, 0.96)`}
                                              : undefined,
                                      }
                                    : {
                                          className: `office-pose ${busy ? 'office-busy' : 'office-breathe'}`,
                                          style: {animationDelay: `-${(i * 0.7).toFixed(1)}s`},
                                      }
                            }
                            tag={(onBreak && job !== 'merge') || doing.get(worker.id) === 'out' ? null : tagOf(worker)}
                            speech={!onBreak && huddle.speech?.workerId === worker.id ? huddle.speech.text : null}
                            onDoing={(what) => nowDoing(worker.id, what)}
                            onStuck={() => stuck(worker.id)}
                            onDone={() => finish(worker.id)}
                            onOpen={() => onOpenDesk(worker.id)}
                        />
                    );
                })}

                {onVacation && (
                    <span
                        className="office-patch-in"
                        data-testid="office-patch-in"
                        style={{
                            left: PATCH_SEAT.x - FIGURE_SIZE / 2,
                            top: PATCH_SEAT.y - height * FEET,
                            zIndex: PATCH_SEAT.y,
                        }}>
                        <span className="office-pose office-breathe">
                            <PatchFigure kind="patch" size={FIGURE_SIZE} />
                        </span>
                    </span>
                )}
                {onVacation && (
                    <span className="office-tag-anchor" style={{left: PATCH_SEAT.x, top: PATCH_SEAT.y}}>
                        <OfficeTag
                            name="Patch"
                            line="Minding the office"
                            tone="idle"
                            style={{top: -(height * 0.58 + 40)}}
                        />
                    </span>
                )}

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
                            onClick={() => onOpenSession(session.id)}>
                            <span
                                className={onBreak ? 'office-pose' : 'office-pose office-doze'}
                                style={onBreak ? undefined : {animationDelay: `-${i * 1.7}s`}}>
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
                            style={{
                                left: SOFA_SEATS[i]!.x + 16,
                                top: SOFA_SEATS[i]!.y - 54,
                                animationDelay: `${i * 1.5}s`,
                            }}>
                            z
                        </span>
                    ))}
                {onBreak &&
                    seated
                        .filter(({job, worker}) => job !== 'merge' && !isOut(worker.id))
                        .map(({worker, seat}) => (
                            <span
                                key={worker.id}
                                className="office-z-pair"
                                style={{left: seat.x + 18, top: seat.y - height * 0.62}}>
                                <span className="office-z">z</span>
                                <span className="office-z is-small">z</span>
                            </span>
                        ))}

                {/* The other tags; each hire has its own (Actor) */}
                {!onBreak && model.sofa.length > 0 && (
                    <span className="office-tag-anchor" style={{left: 800, top: 196}}>
                        <OfficeTag
                            name="On the sofa"
                            line={`${model.sofa.length} session${model.sofa.length === 1 ? '' : 's'} idle`}
                            tone="idle"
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
