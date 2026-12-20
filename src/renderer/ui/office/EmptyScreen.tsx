/**
 * What the empty screen shows: the Patch family with Patch and the managers,
 * as always, or the office once it is shown (#572, `office-source`).
 */
import {useEffect, useRef, useState} from 'react';
import {EmptyScreenFamily} from '../patch/EmptyScreenFamily';
import {EmptyScreenPatch} from '../patch/EmptyScreenPatch';
import {EmptyScreenManagers} from '../patch/EmptyScreenManagers';
import {openRow} from '../session-list/actions';
import {openManagerPage, openMergeManagerPage} from '../inbox/actions';
import {openScheduleManager} from '../schedule-manager/actions';
import {Office} from './Office';
import {useOfficeSource} from './office-source';
import type {JSX, RefObject} from 'react';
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

function EmptyScreenOffice({model, waterAfterMs}: {model: OfficeModel; waterAfterMs?: number}): JSX.Element {
    const anchor = useRef<HTMLDivElement>(null);
    const seen = useSeen(anchor);
    const reducedMotion = useReducedMotion();

    /** A manager's desk is its page; the new jobs' desk pages come later (#567). */
    const openDesk = (workerId: string): void => {
        const job = model.workers.find((worker) => worker.id === workerId)?.job;
        if (job === 'bug' || job === 'issue') openManagerPage(job);
        else if (job === 'merge') openMergeManagerPage();
        else if (job === 'schedule') openScheduleManager();
    };

    return (
        <div ref={anchor} className="office-host">
            <Office
                model={model}
                still={!seen}
                reducedMotion={reducedMotion}
                waterAfterMs={waterAfterMs}
                onOpenDesk={openDesk}
                onOpenBoard={() => {
                    // The board's zoomed view is a later child of #567.
                }}
                onOpenSession={(sessionId) => openRow(sessionId, sessionId)}
            />
        </div>
    );
}
