/** References to code in the story: each opens those lines beside it. */
import {anchorLabel} from '../../../domain/workforce/review-code';
import type {JSX} from 'react';
import type {Anchor} from '../../../domain/workforce/review-story';
import type {CodeTarget} from '../../../domain/workforce/review-view';

export interface CodeOpener {
    /** What is open beside the story. */
    readonly current: CodeTarget | null;
    open(target: CodeTarget): void;
}

export function CodeRefs({anchors, code}: {anchors: readonly Anchor[]; code: CodeOpener}): JSX.Element | null {
    if (anchors.length === 0) return null;
    return (
        <span className="rs-refs">
            {anchors.map((anchor, i) => (
                <button
                    key={i}
                    type="button"
                    className="rs-ref"
                    title={anchor.path}
                    aria-pressed={sameAnchor(code.current?.anchor ?? null, anchor)}
                    onClick={() => code.open({path: anchor.path, anchor})}>
                    {anchorLabel(anchor)}
                </button>
            ))}
        </span>
    );
}

function sameAnchor(a: Anchor | null, b: Anchor): boolean {
    return a !== null && a.path === b.path && a.startLine === b.startLine && a.endLine === b.endLine;
}
