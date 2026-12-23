/**
 * The module diagram of "How does it fit?": what the PR touches and what
 * leans on what, laid out by `layoutDiagram`. A box opens its code. New,
 * changed and outside are told apart by a word on the box and its outline
 * (heavy, plain, dashed), not only by colour.
 */
import {useId, useMemo} from 'react';
import {BOX_HEIGHT, BOX_WIDTH, layoutDiagram} from '../../../domain/workforce/module-diagram';
import type {JSX, KeyboardEvent} from 'react';
import type {DiagramBox, ModuleDiagram} from '../../../domain/workforce/review-story';

const CHANGE_WORDS: Record<DiagramBox['change'], string | null> = {
    new: 'New',
    changed: 'Changed',
    same: null,
    outside: 'Outside',
};
/** What fits in a box. */
const LABEL_CHARS = 22;
/** The second line: its word, if any, and what the box is. */
const SUB_CHARS = 28;

export function ModuleDiagramView({
    diagram,
    current,
    onOpen,
}: {
    diagram: ModuleDiagram;
    /** The path open beside the story. */
    current: string | null;
    onOpen(box: DiagramBox): void;
}): JSX.Element {
    const placed = useMemo(() => layoutDiagram(diagram), [diagram]);
    const arrow = useId();
    return (
        <figure className="rs-diagram">
            <svg
                viewBox={`0 0 ${placed.width} ${placed.height}`}
                style={{maxWidth: placed.width}}
                role="group"
                aria-label={diagram.caption || 'The modules it touches'}>
                <defs>
                    <marker
                        id={arrow}
                        viewBox="0 0 8 8"
                        refX="7"
                        refY="4"
                        markerWidth="8"
                        markerHeight="8"
                        orient="auto">
                        <path d="M 0.5 0.5 L 7 4 L 0.5 7.5" className="rs-dg-head" />
                    </marker>
                </defs>
                {placed.edges.map((edge) => (
                    <path
                        key={`${edge.from} ${edge.to}`}
                        d={edge.path}
                        className="rs-dg-edge"
                        markerEnd={`url(#${arrow})`}
                    />
                ))}
                {placed.boxes.map(({box, x, y}) => (
                    <Box
                        key={box.id}
                        box={box}
                        x={x}
                        y={y}
                        open={current === box.anchor.path}
                        onOpen={() => onOpen(box)}
                    />
                ))}
                {placed.edges.map(
                    (edge) =>
                        edge.label && (
                            <text
                                key={`${edge.from} ${edge.to}`}
                                x={edge.label.x}
                                y={edge.label.y + 4}
                                className="rs-dg-says">
                                {edge.label.text}
                            </text>
                        ),
                )}
            </svg>
            {diagram.caption && <figcaption>{diagram.caption}</figcaption>}
        </figure>
    );
}

function Box({
    box,
    x,
    y,
    open,
    onOpen,
}: {
    box: DiagramBox;
    x: number;
    y: number;
    open: boolean;
    onOpen(): void;
}): JSX.Element {
    const word = CHANGE_WORDS[box.change];
    const second = [word, box.sub].filter(Boolean).join(' · ');
    return (
        <g
            className={`rs-dg-box is-${box.change}` + (open ? ' is-open' : '')}
            transform={`translate(${x} ${y})`}
            role="button"
            tabIndex={0}
            aria-label={[box.label, second].filter(Boolean).join(', ')}
            onClick={onOpen}
            onKeyDown={(e: KeyboardEvent) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                onOpen();
            }}>
            <title>{[box.label, box.sub, box.anchor.path].filter(Boolean).join('\n')}</title>
            <rect width={BOX_WIDTH} height={BOX_HEIGHT} rx={10} />
            <text x={BOX_WIDTH / 2} y={second ? 22 : 30} className="rs-dg-label">
                {cut(box.label, LABEL_CHARS)}
            </text>
            {second && (
                <text x={BOX_WIDTH / 2} y={38} className="rs-dg-sub">
                    {word && <tspan className="rs-dg-word">{word}</tspan>}
                    {word && box.sub && ' · '}
                    {box.sub && cut(box.sub, SUB_CHARS - (word ? word.length + 3 : 0))}
                </text>
            )}
        </g>
    );
}

function cut(text: string, chars: number): string {
    return text.length > chars ? `${text.slice(0, chars - 1)}…` : text;
}
