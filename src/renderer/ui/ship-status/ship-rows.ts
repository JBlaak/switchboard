/**
 * The Ship status page's rows: what each mode lists, what Hide shipped
 * leaves out, where a feature's rail runs and how the keyboard cursor walks
 * the rows. Pure, so the page only draws what this answers.
 *
 * - Features: one row per feature, and under an unfolded one its pieces.
 * - Issues: every issue piece as its own row.
 * - Pull requests: every piece with a pull request as its own row, titled by
 *   the piece and opening its pull request.
 *
 * Main has already ordered the features (slowest first); the piece modes keep
 * that order among equals, stopped pieces first, then by rung.
 */
import type {MarkState, Rung, ShipFeature, ShipMode, ShipPiece, ShipStatus} from '../../../domain/ship/model';

/** How long a shipped row stays while Hide shipped is on. */
export const SHIPPED_SHOWN_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

/** What a row opens on GitHub. */
export interface ShipLink {
    readonly kind: 'issue' | 'pull-request';
    readonly repository: string;
    readonly number: number;
}

/** One dot on a feature row: a piece on its rung. */
export interface ShipDot {
    readonly rung: number;
    readonly state: ShipPiece['state'];
}

interface RowBase {
    /** Unique among the rows: the cursor and React key. */
    readonly id: string;
    readonly title: string;
    readonly repository: string;
    readonly number: number;
    readonly link: ShipLink;
    readonly state: 'moving' | 'stopped' | 'done';
    readonly now: string;
}

/** A feature in Features mode: a dot per piece and a rail between them. */
export interface ShipFeatureRow extends RowBase {
    readonly kind: 'feature';
    readonly featureKind: ShipFeature['kind'];
    readonly dots: readonly ShipDot[];
    /** From the slowest piece's rung to the furthest one's; null with fewer than two rungs apart. */
    readonly rail: {readonly from: number; readonly to: number} | null;
    readonly foldable: boolean;
    readonly unfolded: boolean;
}

/** A piece: under its feature (`parent`), or a row of its own in Issues or Pull requests. */
export interface ShipPieceRow extends RowBase {
    readonly kind: 'piece';
    readonly pieceKind: ShipPiece['kind'];
    readonly marks: readonly MarkState[];
    readonly at: number;
    /** The feature row it sits under; null in Issues and Pull requests. */
    readonly parent: string | null;
}

export type ShipRow = ShipFeatureRow | ShipPieceRow;

export interface ShipRowsOptions {
    readonly mode: ShipMode;
    readonly hideShipped: boolean;
    /** The unfolded features, by feature key. */
    readonly unfolded: readonly string[];
    /** Epoch ms. */
    readonly now: number;
}

/** The rows the page shows for `status`. */
export function shipRows(status: ShipStatus, options: ShipRowsOptions): ShipRow[] {
    const shown = (item: {state: string; shippedAt: string | null}): boolean =>
        !options.hideShipped || !shippedLongAgo(item, options.now);
    switch (options.mode) {
        case 'features': {
            const rows: ShipRow[] = [];
            for (const feature of status.features) {
                if (!shown(feature)) continue;
                const unfolded = feature.pieces.length > 0 && options.unfolded.includes(feature.key);
                rows.push(featureRow(feature, unfolded));
                if (unfolded) for (const piece of feature.pieces) rows.push(pieceRow(piece, feature.key));
            }
            return rows;
        }
        case 'issues':
            return slowestFirst(allPieces(status).filter((piece) => piece.kind === 'issue' && shown(piece))).map(
                (piece) => pieceRow(piece, null),
            );
        case 'pull-requests':
            return slowestFirst(allPieces(status).filter((piece) => piece.pullRequest !== null && shown(piece))).map(
                (piece) => pullRequestRow(piece),
            );
    }
}

/** Done, and shipped more than `SHIPPED_SHOWN_DAYS` ago. A done row with no known date stays. */
export function shippedLongAgo(item: {state: string; shippedAt: string | null}, now: number): boolean {
    if (item.state !== 'done' || item.shippedAt === null) return false;
    const at = Date.parse(item.shippedAt);
    return Number.isFinite(at) && now - at > SHIPPED_SHOWN_DAYS * DAY_MS;
}

/** How many rows Hide shipped leaves out in this mode. */
export function hiddenCount(status: ShipStatus, mode: ShipMode, now: number): number {
    const all = shipRows(status, {mode, hideShipped: false, unfolded: [], now}).length;
    const shown = shipRows(status, {mode, hideShipped: true, unfolded: [], now}).length;
    return all - shown;
}

/** The rail across a feature's rungs: slowest piece to furthest piece. */
export function featureRail(feature: ShipFeature): {from: number; to: number} | null {
    if (feature.pieces.length === 0) return null;
    const rungs = feature.pieces.map((piece) => piece.at);
    const from = Math.min(...rungs);
    const to = Math.max(...rungs);
    return to > from ? {from, to} : null;
}

/**
 * How a feature row draws a piece's dot: a moving piece as a ring (as the
 * track's `now` mark), a done one filled, a stopped one as the red square.
 */
export function dotMark(state: ShipDot['state']): MarkState {
    switch (state) {
        case 'moving':
            return 'now';
        case 'done':
            return 'done';
        case 'stopped':
            return 'stopped';
    }
}

/** Width of each rung column: narrow and fixed, so the title column gets the room. */
export const RUNG_COLUMN_PX = 64;
/** Width of the Now column. */
export const NOW_COLUMN_PX = 210;

/** The matrix's grid columns: a flexible title, a fixed column per rung, the Now column. */
export function matrixColumns(rungs: number): string {
    return `minmax(220px, 1fr) repeat(${rungs}, ${RUNG_COLUMN_PX}px) ${NOW_COLUMN_PX}px`;
}

// ── Colours ──

/** A rung's colour family, which the page maps to a token. */
export type RungTone = 'idea' | 'build' | 'pr' | 'checks' | 'approved' | 'merged' | 'staging' | 'live';

/** Which colour rung `index` is drawn in: the top environment green, the ones before it teal. */
export function rungTone(ladder: readonly Rung[], index: number): RungTone {
    const rung = ladder[index];
    switch (rung?.kind) {
        case 'idea':
        case undefined:
            return 'idea';
        case 'planned':
        case 'building':
            return 'build';
        case 'pr':
            return 'pr';
        case 'checks':
            return 'checks';
        case 'approved':
            return 'approved';
        case 'merged':
            return 'merged';
        case 'environment':
            return index === ladder.length - 1 ? 'live' : 'staging';
    }
}

// ── The cursor ──

/** The row `delta` rows away from `cursor`, held at the ends; the first row when the cursor is on none. */
export function movedCursor(rows: readonly ShipRow[], cursor: string | null, delta: number): string | null {
    if (rows.length === 0) return null;
    const index = rows.findIndex((row) => row.id === cursor);
    if (index < 0) return rows[delta < 0 ? rows.length - 1 : 0].id;
    return rows[Math.max(0, Math.min(rows.length - 1, index + delta))].id;
}

/** What → does on the cursor's row: unfold its feature, or nothing. */
export function unfoldTarget(rows: readonly ShipRow[], cursor: string | null): string | null {
    const row = rows.find((r) => r.id === cursor);
    return row?.kind === 'feature' && row.foldable && !row.unfolded ? row.id : null;
}

/**
 * What ← does on the cursor's row: fold its unfolded feature, or, on a piece
 * under a feature, put the cursor on that feature. Null when it does nothing.
 */
export function foldTarget(
    rows: readonly ShipRow[],
    cursor: string | null,
): {readonly fold: string} | {readonly cursor: string} | null {
    const row = rows.find((r) => r.id === cursor);
    if (!row) return null;
    if (row.kind === 'feature') return row.unfolded ? {fold: row.id} : null;
    return row.parent ? {cursor: row.parent} : null;
}

// ── Building rows ──

function featureRow(feature: ShipFeature, unfolded: boolean): ShipFeatureRow {
    const dots: ShipDot[] =
        feature.pieces.length > 0
            ? feature.pieces.map((piece) => ({rung: piece.at, state: piece.state}))
            : [{rung: feature.at, state: feature.state}];
    return {
        kind: 'feature',
        id: feature.key,
        featureKind: feature.kind,
        title: feature.title,
        repository: feature.repository,
        number: feature.number,
        link: {
            kind: feature.kind === 'pull-request' ? 'pull-request' : 'issue',
            repository: feature.repository,
            number: feature.number,
        },
        state: feature.state,
        now: feature.now,
        dots,
        rail: featureRail(feature),
        foldable: feature.pieces.length > 0,
        unfolded,
    };
}

function pieceRow(piece: ShipPiece, parent: string | null): ShipPieceRow {
    return {
        kind: 'piece',
        id: parent ? parent + '>' + piece.key : piece.key,
        pieceKind: piece.kind,
        title: piece.title,
        repository: piece.repository,
        number: piece.number,
        link: {kind: piece.kind, repository: piece.repository, number: piece.number},
        state: piece.state,
        now: piece.now,
        marks: piece.marks,
        at: piece.at,
        parent,
    };
}

/** A piece as a row of the Pull requests mode: its title, its pull request's number and link. */
function pullRequestRow(piece: ShipPiece): ShipPieceRow {
    const number = piece.pullRequest ?? piece.number;
    return {...pieceRow(piece, null), number, link: {kind: 'pull-request', repository: piece.repository, number}};
}

/** Every piece once, in the features' order. */
function allPieces(status: ShipStatus): ShipPiece[] {
    const seen = new Set<string>();
    const pieces: ShipPiece[] = [];
    for (const feature of status.features) {
        for (const piece of feature.pieces) {
            if (seen.has(piece.key)) continue;
            seen.add(piece.key);
            pieces.push(piece);
        }
    }
    return pieces;
}

/** Stopped first, then the lowest rung; the order they came in among equals. */
function slowestFirst(pieces: ShipPiece[]): ShipPiece[] {
    const rank = (piece: ShipPiece): number => (piece.state === 'stopped' ? 0 : 1);
    return pieces
        .map((piece, index) => ({piece, index}))
        .sort((a, b) => rank(a.piece) - rank(b.piece) || a.piece.at - b.piece.at || a.index - b.index)
        .map(({piece}) => piece);
}
