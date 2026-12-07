/**
 * The Touch ID panel's page: Patch, under 1Password's own dialog, saying
 * which session asks and why (`domain/onepassword/touch-id.ts`).
 *
 * Patch holds what is wanted, keys for an SSH key or a padlock for a secret,
 * beside the header; under it one row per waiting request, newest first, each
 * as labelled lines: Why, Claude said, Session, Runs. Nothing to answer: the
 * request goes on to 1Password either way. The close button only hides the
 * panel; the window lets clicks through everywhere else.
 */
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {mountPatch} from '@jblaak/patch';
import '@jblaak/patch/patch.css';
import {panelHeader, rowLines} from '../../domain/onepassword/touch-id';
import {timeOfDay} from '../../domain/companion/patch';
import type {JSX} from 'react';
import type {PatchHandle, PatchScene} from '@jblaak/patch';
import type {HeadsUpShown} from '../../ipc/heads-up-api';

/** The space around the card inside the window, which the measured height includes. */
const MARGIN = 8;

export function HeadsUp(): JSX.Element {
    const stage = useRef<HTMLDivElement>(null);
    const card = useRef<HTMLDivElement>(null);
    const patch = useRef<PatchHandle | null>(null);
    const [shown, setShown] = useState<HeadsUpShown | null>(null);

    useEffect(() => window.headsUp.onShown(setShown), []);

    useEffect(() => {
        if (!stage.current) return;
        const handle = mountPatch(stage.current);
        patch.current = handle;
        return () => {
            handle.destroy();
            patch.current = null;
        };
    }, []);

    const rows = shown?.rows ?? [];
    const need = rows[0]?.need ?? null;

    useEffect(() => {
        if (need) patch.current?.appear(scene(need === 'ssh' ? 'keys' : 'padlock'));
    }, [need]);

    // Main sizes the window to the card, so it says the card's height whenever the rows change it.
    useLayoutEffect(() => {
        const element = card.current;
        if (!element || rows.length === 0) return;
        const report = (): void => window.headsUp.size(element.offsetHeight + 2 * MARGIN);
        report();
        const observer = new ResizeObserver(report);
        observer.observe(element);
        return () => observer.disconnect();
    }, [rows]);

    const header = panelHeader(rows);
    return (
        <div
            ref={card}
            className={'hu-card' + (rows.length > 0 ? ' is-shown' : '')}
            data-testid="heads-up"
            data-need={need ?? undefined}>
            <button
                type="button"
                className="hu-close"
                aria-label="Hide this panel; the request keeps waiting"
                title="Hide this panel. The request keeps waiting for Touch ID."
                onMouseEnter={() => window.headsUp.clickable(true)}
                onMouseLeave={() => window.headsUp.clickable(false)}
                onClick={() => {
                    window.headsUp.clickable(false);
                    window.headsUp.close();
                }}>
                ×
            </button>
            <div className="hu-head">
                <div className="hu-stage" ref={stage} />
                <div className="hu-title">
                    <div className="hu-eyebrow">Switchboard · 1Password</div>
                    <div className="hu-line">{header.line}</div>
                    {header.count && <div className="hu-count">{header.count}</div>}
                </div>
            </div>
            <div className="hu-rows">
                {rows.map((row, index) => (
                    <dl key={index} className={'hu-row' + (index > 0 ? ' is-older' : '')} data-testid="heads-up-row">
                        {rowLines(row).map((line) => (
                            <div key={line.kind} className={'hu-' + line.kind}>
                                <dt>{line.label}</dt>
                                <dd>{line.text}</dd>
                            </div>
                        ))}
                    </dl>
                ))}
            </div>
        </div>
    );
}

/** Patch holding `holding`, with no bubble: its line is the header beside it. */
function scene(holding: PatchScene['holding']): PatchScene {
    return {move: 'hop', mood: 'calm', line: '', time: timeOfDay(new Date().getHours()), sky: null, holding};
}
