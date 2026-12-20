/**
 * A worker Patch in the office (#572): Patch's body and face with its job's
 * costume, a hat and a prop, and a sleeping face for breaks and the sofa.
 *
 * Ported from the office design's PatchFigure; to move into @jblaak/patch
 * later. The feet stand at 91% of the height (the shadow's centre), which is
 * where the office places a figure's floor point.
 */
import type {JSX} from 'react';
import type {OfficeJob} from '../../../domain/office/scene';

export type FigureKind = OfficeJob | 'patch';

type Part =
    | 'baton'
    | 'satchel'
    | 'beard'
    | 'brows'
    | 'monocle'
    | 'specs'
    | 'halfmoon'
    | 'cap'
    | 'beret'
    | 'pith'
    | 'visor'
    | 'conductor'
    | 'postcap'
    | 'bow'
    | 'softcap'
    | 'magnifier'
    | 'ledger'
    | 'hourglass'
    | 'quill'
    | 'pigeon'
    | 'scroll'
    | 'spanner';

const COSTUMES: Record<FigureKind, {body: string; parts: readonly Part[]; label: string}> = {
    patch: {body: '#8fd8bf', parts: ['cap'], label: 'Patch'},
    bug: {body: '#c8b8e8', parts: ['pith', 'magnifier'], label: 'Patrick, Bug manager'},
    issue: {body: '#f0cf7e', parts: ['visor', 'specs', 'ledger'], label: 'Patience, Issue manager'},
    merge: {body: '#9cc5e8', parts: ['conductor', 'baton'], label: 'Pax, Merge manager'},
    schedule: {body: '#a9d39e', parts: ['beard', 'brows', 'monocle', 'hourglass'], label: 'Pa, Schedule manager'},
    reviewer: {body: '#ee8b8b', parts: ['beret', 'halfmoon', 'quill'], label: 'Patricia, Reviewer'},
    correspondent: {body: '#f6a95e', parts: ['postcap', 'satchel', 'pigeon'], label: 'Pattie, Correspondent'},
    secretary: {body: '#f4bccb', parts: ['bow', 'scroll'], label: 'Patsy, Secretary'},
    runner: {body: '#5fc1cf', parts: ['softcap', 'spanner'], label: 'Paz, Task runner'},
};

/** The figure's height for a width: the art's 220×200 box. */
export function figureHeight(size: number): number {
    return (size * 200) / 220;
}

/** Where the feet are, as a share of the figure's height. */
export const FEET = 0.91;

export interface PatchFigureProps {
    kind: FigureKind;
    size: number;
    sleep?: boolean;
    shadow?: boolean;
}

export function PatchFigure({kind, size, sleep = false, shadow = true}: PatchFigureProps): JSX.Element {
    const costume = COSTUMES[kind];
    const has = (part: Part): boolean => costume.parts.includes(part);
    const body = costume.body;
    return (
        <svg
            className="office-figure-art"
            width={size}
            height={Math.round(figureHeight(size))}
            viewBox="-10 -10 220 200"
            overflow="visible"
            aria-hidden="true"
        >
            {shadow && <ellipse cx="100" cy="172" rx="40" ry="6" fill="rgba(0,0,0,.35)" />}
            {/* The arm */}
            <path d="M138 130 Q156 116 160 98" stroke={body} strokeWidth="10" strokeLinecap="round" fill="none" />
            <path
                d="M50 138 C 46 96, 72 68, 100 68 C 132 68, 152 96, 148 138 C 146 158, 128 166, 100 166 C 70 166, 52 158, 50 138 Z"
                fill={body}
            />
            <path d="M68 96 C 74 84, 86 78, 96 78" stroke="rgba(255,255,255,.35)" strokeWidth="5" strokeLinecap="round" fill="none" />
            {has('satchel') && (
                <g>
                    <rect x="44" y="138" width="30" height="24" rx="5" fill="#8a5a32" />
                    <rect x="50" y="130" width="18" height="12" fill="#f4f3ef" transform="rotate(-8 59 136)" />
                    <path d="M44 147 H74" stroke="#6b4426" strokeWidth="2" />
                </g>
            )}
            <circle cx="76" cy="134" r="5" fill="#eeab94" opacity=".45" />
            <circle cx="124" cy="134" r="5" fill="#eeab94" opacity=".45" />
            {has('beard') && <path d="M76 138 C 78 170, 122 170, 124 138 C 112 146, 88 146, 76 138 Z" fill="#f4f3ef" />}
            {sleep ? (
                <g stroke="#141517" strokeWidth="3" strokeLinecap="round" fill="none" data-face="asleep">
                    <path d="M79 118 Q86 124 93 118" />
                    <path d="M107 118 Q114 124 121 118" />
                    <ellipse cx="100" cy="137" rx="3.5" ry="2.5" fill="#141517" stroke="none" />
                </g>
            ) : (
                <g data-face="awake">
                    <ellipse cx="86" cy="118" rx="5" ry="7" fill="#141517" />
                    <ellipse cx="114" cy="118" rx="5" ry="7" fill="#141517" />
                    <circle cx="88" cy="115" r="1.6" fill="#ecebe8" />
                    <circle cx="116" cy="115" r="1.6" fill="#ecebe8" />
                    <path d="M93 134 Q100 140 107 134" stroke="#141517" strokeWidth="3" strokeLinecap="round" fill="none" />
                </g>
            )}
            {has('brows') && (
                <path
                    d="M77 105 Q86 98 95 105 M105 105 Q114 98 123 105"
                    stroke="#f4f3ef"
                    strokeWidth="4.5"
                    fill="none"
                    strokeLinecap="round"
                />
            )}
            {has('monocle') && (
                <g>
                    <circle cx="114" cy="118" r="11" stroke="#d4a52f" strokeWidth="2.5" fill="rgba(255,255,255,.15)" />
                    <path d="M125 122 Q132 138 127 152" stroke="#d4a52f" strokeWidth="1.5" fill="none" />
                </g>
            )}
            {has('specs') && (
                <g stroke="#3d434c" strokeWidth="2.5" fill="none">
                    <circle cx="86" cy="118" r="11" />
                    <circle cx="114" cy="118" r="11" />
                    <path d="M97 118 H103" />
                </g>
            )}
            {has('halfmoon') && (
                <g stroke="#3d434c" strokeWidth="2.2" fill="rgba(255,255,255,.12)">
                    <path d="M77 120 A9 9 0 0 0 95 120 Z" />
                    <path d="M105 120 A9 9 0 0 0 123 120 Z" />
                    <path d="M95 120 H105" fill="none" />
                </g>
            )}
            {has('cap') && (
                <g>
                    <path
                        d="M70 82 C 82 66, 116 62, 132 80 C 140 64, 150 52, 162 54 C 150 62, 142 76, 136 88 C 116 78, 88 78, 70 82 Z"
                        fill="#c8b8e8"
                    />
                    <circle cx="164" cy="54" r="7" fill="#ecebe8" />
                </g>
            )}
            {has('beret') && (
                <g>
                    <path d="M58 88 C 54 66, 96 56, 134 68 C 148 73, 146 88, 136 90 C 112 82, 82 82, 58 88 Z" fill="#2f3a5a" />
                    <rect x="98" y="56" width="5" height="8" rx="2" fill="#2f3a5a" />
                </g>
            )}
            {has('pith') && (
                <g>
                    <path d="M70 86 C 70 56, 130 56, 130 86 Z" fill="#d8c48e" />
                    <path d="M56 88 C 72 80, 128 80, 144 88 C 140 95, 60 95, 56 88 Z" fill="#c4ad72" />
                    <path d="M71 80 H129" stroke="#8a6d3b" strokeWidth="4" />
                </g>
            )}
            {has('visor') && (
                <g>
                    <path d="M64 84 C 80 72, 120 72, 136 84 L136 90 C 120 80, 80 80, 64 90 Z" fill="#3f7f6a" />
                    <path d="M60 90 C 80 84, 120 84, 140 90 C 132 100, 68 100, 60 90 Z" fill="rgba(94,158,136,.85)" />
                </g>
            )}
            {has('conductor') && (
                <g>
                    <path d="M70 86 C 70 64, 130 64, 130 86 Z" fill="#2f4f7a" />
                    <path d="M62 86 H138 L132 95 H68 Z" fill="#1f3554" />
                    <path
                        transform="translate(100 76)"
                        d="M0 -5 L1.5 -1.5 L5 0 L1.5 1.5 L0 5 L-1.5 1.5 L-5 0 L-1.5 -1.5 Z"
                        fill="#f0cf7e"
                    />
                </g>
            )}
            {has('postcap') && (
                <g>
                    <path d="M70 86 C 70 62, 130 62, 130 86 Z" fill="#3f6fc4" />
                    <path d="M98 88 C 112 82, 138 84, 148 91 C 138 97, 112 95, 98 92 Z" fill="#2c4f8f" />
                    <rect x="92" y="70" width="16" height="9" rx="2" fill="#f0cf7e" />
                </g>
            )}
            {has('bow') && (
                <g fill="#d64570">
                    <path d="M100 74 L78 60 L80 88 Z" />
                    <path d="M100 74 L122 60 L120 88 Z" />
                    <circle cx="100" cy="74" r="6.5" />
                </g>
            )}
            {has('softcap') && (
                <g>
                    <path
                        d="M64 90 C 68 58, 100 50, 122 56 C 140 40, 160 46, 166 62 C 152 55, 142 64, 136 90 C 112 82, 88 82, 64 90 Z"
                        fill="#2f7a55"
                    />
                    <circle cx="167" cy="63" r="5" fill="#f0cf7e" />
                </g>
            )}
            {has('magnifier') && (
                <g>
                    <path d="M158 100 L150 110" stroke="#8a6d3b" strokeWidth="6" strokeLinecap="round" />
                    <circle cx="168" cy="84" r="14" fill="rgba(200,230,255,.35)" stroke="#8a6d3b" strokeWidth="4" />
                </g>
            )}
            {has('ledger') && (
                <g transform="rotate(12 166 96)">
                    <rect x="152" y="76" width="30" height="38" rx="3" fill="#7a4b2a" />
                    <rect x="156" y="80" width="22" height="30" fill="#f3e6c4" />
                    <path d="M160 88 H174 M160 94 H174 M160 100 H170" stroke="#8a7a5a" strokeWidth="1.5" />
                </g>
            )}
            {has('hourglass') && (
                <g transform="translate(168 90)">
                    <rect x="-13" y="-24" width="26" height="5" rx="2" fill="#8a5a32" />
                    <rect x="-13" y="19" width="26" height="5" rx="2" fill="#8a5a32" />
                    <path
                        d="M-9 -19 L9 -19 L1.5 0 L9 19 L-9 19 L-1.5 0 Z"
                        fill="rgba(220,235,255,.45)"
                        stroke="#8a5a32"
                        strokeWidth="1.5"
                    />
                    <path d="M-6 16 L6 16 L0 7 Z" fill="#f0cf7e" />
                    <path d="M-4 -15 L4 -15 L0 -9 Z" fill="#f0cf7e" />
                </g>
            )}
            {has('quill') && (
                <g>
                    <path d="M158 102 L188 48 C 198 58, 194 80, 172 94 Z" fill="#d84b4b" />
                    <path d="M158 104 L186 54" stroke="#7a2020" strokeWidth="1.6" />
                </g>
            )}
            {has('pigeon') && (
                <g transform="translate(166 78)">
                    <ellipse cx="2" cy="6" rx="15" ry="12" fill="#9aa3b0" />
                    <path d="M12 4 L26 10 L12 12 Z" fill="#7d8694" />
                    <circle cx="-8" cy="-6" r="9" fill="#8a93a2" />
                    <path d="M-6 0 Q2 4 8 0 L6 8 Q0 10 -6 6 Z" fill="#7fb59a" opacity=".8" />
                    <circle cx="-10" cy="-8" r="2" fill="#141517" />
                    <path d="M-17 -6 L-22 -4 L-17 -3 Z" fill="#d9a07a" />
                    <path d="M-2 18 V24 M4 18 V24" stroke="#d9a07a" strokeWidth="2" />
                    <rect x="-14" y="10" width="20" height="12" rx="1" fill="#f4f3ef" transform="rotate(-10)" />
                    <circle cx="-4" cy="17" r="2.3" fill="#d84b4b" transform="rotate(-10)" />
                </g>
            )}
            {has('scroll') && (
                <g transform="translate(170 86) rotate(-10)">
                    <rect x="-14" y="-20" width="28" height="40" fill="#f3e6c4" />
                    <rect x="-17" y="-25" width="34" height="8" rx="4" fill="#d9c59a" />
                    <rect x="-17" y="17" width="34" height="8" rx="4" fill="#d9c59a" />
                    <path d="M-8 -8 H8 M-8 0 H8 M-8 8 H3" stroke="#8a7a5a" strokeWidth="1.6" />
                </g>
            )}
            {has('spanner') && (
                <g>
                    <path d="M158 100 L180 66" stroke="#8a929c" strokeWidth="7" strokeLinecap="round" />
                    <path d="M174 56 C 172 46, 182 40, 190 44 L184 52 L188 58 L196 54 C 198 64, 190 70, 182 66 Z" fill="#8a929c" />
                </g>
            )}
            {has('baton') && (
                <g>
                    <path d="M160 100 L168 60" stroke="#5a3a22" strokeWidth="4.5" strokeLinecap="round" />
                    <circle cx="170" cy="48" r="15" fill="#4fa36f" stroke="#fbf6ea" strokeWidth="3" />
                    <path
                        d="M162 48 H176 M171 42 L177 48 L171 54"
                        stroke="#fbf6ea"
                        strokeWidth="3"
                        fill="none"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                </g>
            )}
        </svg>
    );
}

/** What a figure is called, for its button's label. */
export function figureLabel(kind: FigureKind): string {
    return COSTUMES[kind].label;
}
