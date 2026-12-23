/**
 * What the empty screen shows: the Patch family with Patch and the managers,
 * as always, or the office once it is shown (#572, `office-source`).
 *
 * On vacation the office first plays everyone walking out, and then stands in
 * a frame beside their island with only Pax and Patch in it. It is one and the
 * same office all along, so on Bring them back they walk in at its door.
 */
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {EmptyScreenFamily} from '../patch/EmptyScreenFamily';
import {EmptyScreenPatch} from '../patch/EmptyScreenPatch';
import {EmptyScreenManagers} from '../patch/EmptyScreenManagers';
import {openRow} from '../session-list/actions';
import {backToWork, openBoard} from '../workforce/board-actions';
import {openDesk, openManagerOwnPage} from '../workforce/desk-actions';
import {jobSpec} from '../../../domain/workforce/catalogue';
import {SCENE_HEIGHT, SCENE_WIDTH} from '../../../domain/office/scene';
import {
    OFFICE_CORNER,
    OFFICE_FRAME,
    isOnVacation,
    officeWhileAway,
    travellersOf,
} from '../../../domain/office/vacation';
import {Adventures} from './Adventures';
import {Office} from './Office';
import {useFit} from './use-fit';
import {useOfficeSource} from './office-source';
import type {CSSProperties, JSX, RefObject} from 'react';
import type {OfficeModel} from '../../../domain/office/model';

export function EmptyScreen(): JSX.Element {
    const {model, waterAfterMs} = useOfficeSource();
    if (!model.shown) {
        return (
            <>
                <EmptyScreenFamily />
                <EmptyScreenPatch />
                <EmptyScreenManagers />
            </>
        );
    }
    return <EmptyScreenOffice model={model} waterAfterMs={waterAfterMs} />;
}

/** Seen: the window shown and focused, and the empty screen itself not put away. */
function useSeen(anchor: RefObject<HTMLDivElement | null>): boolean {
    const [seen, setSeen] = useState(true);
    useEffect(() => {
        const placeholder = anchor.current?.parentElement;
        const sync = (): void =>
            setSeen(!document.hidden && document.hasFocus() && placeholder?.style.display !== 'none');
        sync();
        window.addEventListener('focus', sync);
        window.addEventListener('blur', sync);
        document.addEventListener('visibilitychange', sync);
        const observer = new MutationObserver(sync);
        if (placeholder) observer.observe(placeholder, {attributes: true, attributeFilter: ['style']});
        return () => {
            window.removeEventListener('focus', sync);
            window.removeEventListener('blur', sync);
            document.removeEventListener('visibilitychange', sync);
            observer.disconnect();
        };
    }, [anchor]);
    return seen;
}

function useReducedMotion(): boolean {
    const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
    useEffect(() => {
        const query = matchMedia('(prefers-reduced-motion: reduce)');
        const sync = (): void => setReduced(query.matches);
        query.addEventListener('change', sync);
        return () => query.removeEventListener('change', sync);
    }, []);
    return reduced;
}

/** A place in the scene, on the host the scene is fitted in, centred. */
function onScreen(x: number, y: number, scale: number): {left: string; top: string} {
    return {
        left: `calc(50% + ${((x - SCENE_WIDTH / 2) * scale).toFixed(1)}px)`,
        top: `calc(50% + ${((y - SCENE_HEIGHT / 2) * scale).toFixed(1)}px)`,
    };
}

/** Whether the hires are away on their island: once the last is out of the door, at once when nobody sees them go. */
function useAway(onVacation: boolean, watched: boolean): [away: boolean, everyoneOut: () => void] {
    const [out, setOut] = useState(onVacation);
    useEffect(() => {
        if (!onVacation) setOut(false);
        else if (!watched) setOut(true);
    }, [onVacation, watched]);
    return [onVacation && out, useCallback(() => setOut(true), [])];
}

function EmptyScreenOffice({model, waterAfterMs}: {model: OfficeModel; waterAfterMs?: number}): JSX.Element {
    const anchor = useRef<HTMLDivElement>(null);
    const seen = useSeen(anchor);
    const reducedMotion = useReducedMotion();
    const scale = useFit(anchor, SCENE_WIDTH, SCENE_HEIGHT);
    const [away, everyoneOut] = useAway(isOnVacation(model), seen && !reducedMotion);
    const inOffice = useMemo(() => (away ? officeWhileAway(model) : model), [away, model]);
    const frame: CSSProperties | undefined = away
        ? {
              ...onScreen(OFFICE_FRAME.x, OFFICE_FRAME.y, scale),
              width: OFFICE_FRAME.w * scale,
              height: OFFICE_FRAME.h * scale,
          }
        : undefined;

    /** A new job's desk page (#574); a manager's own page straight away (its desk is in Settings › Workforce). */
    const openWorkerDesk = (workerId: string): void => {
        const job = model.workers.find((worker) => worker.id === workerId)?.job;
        if (!job) return;
        if (jobSpec(job).manager) openManagerOwnPage(job);
        else openDesk(job, 'office');
    };

    return (
        <div ref={anchor} className="office-host">
            {away && (
                <Adventures travellers={travellersOf(model)} scale={scale} still={!seen} onOpenDesk={openWorkerDesk} />
            )}
            <div className={`office-frame${away ? ' is-inset' : ''}`} style={frame}>
                <Office
                    model={inOffice}
                    still={!seen}
                    reducedMotion={reducedMotion}
                    waterAfterMs={waterAfterMs}
                    view={away ? OFFICE_CORNER : undefined}
                    onEveryoneOut={everyoneOut}
                    onOpenDesk={openWorkerDesk}
                    onOpenBoard={openBoard}
                    onOpenSession={(sessionId) => openRow(sessionId, sessionId)}
                />
            </div>
            {away && (
                <section
                    className="office-vacation-panel"
                    aria-label="On vacation"
                    style={{
                        ...onScreen(OFFICE_FRAME.x, OFFICE_FRAME.y, scale),
                        width: OFFICE_FRAME.w * scale,
                        transform: 'translateY(calc(-100% - 18px))',
                    }}>
                    <h2>On vacation</h2>
                    <p>Pax keeps landing pull requests and Patch minds the office.</p>
                    <button type="button" onClick={backToWork}>
                        Bring them back
                    </button>
                </section>
            )}
        </div>
    );
}
