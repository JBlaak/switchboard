/**
 * The Ship status page: which rows each mode lists, what Hide shipped leaves
 * out, a feature's rail and dots, the rung colours and the cursor's walk
 * (ui/ship-status/ship-rows); and the page's own state (ship-status-slice).
 * The route into the page is tested in test/main-area-slice.test.ts.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    dotMark,
    matrixColumns,
    featureRail,
    foldTarget,
    hiddenCount,
    movedCursor,
    rungTone,
    shipRows,
    shippedLongAgo,
    unfoldTarget,
} from '../src/renderer/ui/ship-status/ship-rows';
import type {ShipRowsOptions} from '../src/renderer/ui/ship-status/ship-rows';
import {initialRendererState, rootReducer} from '../src/renderer/state/root';
import type {RendererEvent} from '../src/renderer/state/events';
import type {RendererState} from '../src/renderer/state/root';
import type {MarkState, Rung, ShipFeature, ShipPiece, ShipStatus} from '../src/domain/ship/model';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

const LADDER: Rung[] = [
    {kind: 'idea', label: 'Idea'},
    {kind: 'planned', label: 'Planned'},
    {kind: 'building', label: 'Building'},
    {kind: 'pr', label: 'PR'},
    {kind: 'checks', label: 'Checks'},
    {kind: 'approved', label: 'Approved'},
    {kind: 'merged', label: 'Merged'},
    {kind: 'environment', label: 'Staging', environment: 'staging'},
    {kind: 'environment', label: 'Production', environment: 'production'},
];
const TOP = LADDER.length - 1;

function marks(at: number, state: ShipPiece['state']): MarkState[] {
    return LADDER.map((_, i) => {
        if (state === 'done') return 'done';
        if (i < at) return 'done';
        if (i === at) return state === 'stopped' ? 'stopped' : 'now';
        return 'todo';
    });
}

function piece(number: number, at: number, extra: Partial<ShipPiece> = {}): ShipPiece {
    const state = extra.state ?? (at === TOP ? 'done' : 'moving');
    return {
        key: 'acme/app#' + number,
        kind: 'issue',
        repository: 'acme/app',
        number,
        title: 'Piece ' + number,
        pullRequest: null,
        marks: marks(at, state),
        at,
        state,
        stop: null,
        now: 'now ' + number,
        shippedAt: null,
        ...extra,
    };
}

function feature(number: number, pieces: ShipPiece[], extra: Partial<ShipFeature> = {}): ShipFeature {
    return {
        key: 'acme/app#' + number,
        kind: 'plan',
        repository: 'acme/app',
        number,
        title: 'Feature ' + number,
        pieces,
        at: Math.min(...pieces.map((p) => p.at)),
        state: 'moving',
        now: 'feature ' + number,
        shippedAt: null,
        ...extra,
    };
}

function status(...features: ShipFeature[]): ShipStatus {
    return {repository: 'acme/app', source: 'deployments', ladder: LADDER, features};
}

function options(extra: Partial<ShipRowsOptions> = {}): ShipRowsOptions {
    return {mode: 'features', hideShipped: false, unfolded: [], now: NOW, ...extra};
}

const daysAgo = (days: number): string => new Date(NOW - days * DAY).toISOString();

// ── Features ──

test('Features lists a row per feature with a dot per piece on its rung and a rail from the slowest to the furthest', () => {
    /* Given */
    const plan = feature(10, [piece(11, 2), piece(12, 4), piece(13, 4, {state: 'stopped'})]);

    /* When */
    const rows = shipRows(status(plan), options());

    /* Then */
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.kind, 'feature');
    if (row.kind !== 'feature') return;
    assert.deepEqual(row.dots, [
        {rung: 2, state: 'moving'},
        {rung: 4, state: 'moving'},
        {rung: 4, state: 'stopped'},
    ]);
    assert.deepEqual(row.rail, {from: 2, to: 4});
    assert.equal(row.foldable, true);
    assert.equal(row.unfolded, false);
    assert.deepEqual(row.link, {kind: 'issue', repository: 'acme/app', number: 10});
});

test('a feature whose pieces share one rung has no rail, and one with no pieces is a single dot on its own rung', () => {
    /* Given */
    const same = feature(10, [piece(11, 3), piece(12, 3)]);
    const empty = feature(20, [], {at: 1, kind: 'issue'});

    /* When */
    const rows = shipRows(status(same, empty), options());

    /* Then */
    assert.equal(featureRail(same), null);
    const [first, second] = rows;
    assert.ok(first.kind === 'feature' && second.kind === 'feature');
    assert.equal(first.rail, null);
    assert.deepEqual(second.dots, [{rung: 1, state: 'moving'}]);
    assert.equal(second.foldable, false);
});

test('an unfolded feature is followed by its pieces, each a full track keyed under the feature', () => {
    /* Given */
    const plan = feature(10, [piece(11, 2), piece(12, 5)]);
    const other = feature(20, [piece(21, 1)]);

    /* When */
    const rows = shipRows(status(plan, other), options({unfolded: ['acme/app#10']}));

    /* Then */
    assert.deepEqual(
        rows.map((r) => r.id),
        ['acme/app#10', 'acme/app#10>acme/app#11', 'acme/app#10>acme/app#12', 'acme/app#20'],
    );
    const nested = rows[1];
    assert.ok(nested.kind === 'piece');
    assert.equal(nested.parent, 'acme/app#10');
    assert.deepEqual(nested.marks, marks(2, 'moving'));
});

test('a loose pull request feature opens its pull request', () => {
    /* Given */
    const loose = feature(30, [piece(30, 3, {kind: 'pull-request', pullRequest: 30})], {kind: 'pull-request'});

    /* When */
    const [row] = shipRows(status(loose), options());

    /* Then */
    assert.deepEqual(row.link, {kind: 'pull-request', repository: 'acme/app', number: 30});
});

// ── Issues and Pull requests ──

test('Issues lists every issue piece once, stopped first and then by rung, leaving pull request pieces out', () => {
    /* Given */
    const shared = piece(12, 4);
    const plan = feature(10, [piece(11, 5), shared, piece(13, 6, {state: 'stopped'})]);
    const map = feature(20, [shared, piece(21, 1)], {kind: 'map'});
    const loose = feature(30, [piece(30, 3, {kind: 'pull-request', pullRequest: 30})], {kind: 'pull-request'});

    /* When */
    const rows = shipRows(status(plan, map, loose), options({mode: 'issues'}));

    /* Then */
    assert.deepEqual(
        rows.map((r) => r.id),
        ['acme/app#13', 'acme/app#21', 'acme/app#12', 'acme/app#11'],
    );
    assert.ok(rows.every((r) => r.kind === 'piece' && r.parent === null));
});

test('Pull requests lists every piece with a pull request, titled by the piece and opening its pull request', () => {
    /* Given */
    const plan = feature(10, [piece(11, 4, {pullRequest: 40}), piece(12, 2)]);
    const loose = feature(30, [piece(30, 3, {kind: 'pull-request', pullRequest: 30})], {kind: 'pull-request'});

    /* When */
    const rows = shipRows(status(plan, loose), options({mode: 'pull-requests'}));

    /* Then */
    assert.deepEqual(
        rows.map((r) => [r.title, r.number, r.link.kind, r.link.number]),
        [
            ['Piece 30', 30, 'pull-request', 30],
            ['Piece 11', 40, 'pull-request', 40],
        ],
    );
});

// ── Hide shipped ──

test('Hide shipped leaves out done rows shipped more than 14 days ago and keeps newer or undated ones', () => {
    /* Given */
    const old = feature(10, [piece(11, TOP, {shippedAt: daysAgo(20)})], {state: 'done', shippedAt: daysAgo(20)});
    const fresh = feature(20, [piece(21, TOP, {shippedAt: daysAgo(3)})], {state: 'done', shippedAt: daysAgo(3)});
    const undated = feature(30, [piece(31, TOP)], {state: 'done', shippedAt: null});
    const moving = feature(40, [piece(41, 2)]);
    const all = status(old, fresh, undated, moving);

    /* When */
    const hidden = shipRows(all, options({hideShipped: true}));
    const shown = shipRows(all, options({hideShipped: false}));

    /* Then */
    assert.deepEqual(
        hidden.map((r) => r.number),
        [20, 30, 40],
    );
    assert.equal(shown.length, 4);
    assert.equal(hiddenCount(all, 'features', NOW), 1);
    assert.equal(hiddenCount(all, 'issues', NOW), 1);
});

test('only a done row counts as shipped long ago', () => {
    /* Given */
    const stopped = {state: 'stopped', shippedAt: daysAgo(30)};
    const done = {state: 'done', shippedAt: daysAgo(15)};

    /* When */
    const answers = [shippedLongAgo(stopped, NOW), shippedLongAgo(done, NOW)];

    /* Then */
    assert.deepEqual(answers, [false, true]);
});

test('a feature row draws a moving piece as a ring, a done one filled and a stopped one as the red square', () => {
    /* Given */
    const plan = feature(10, [piece(11, 7), piece(12, TOP), piece(13, 4, {state: 'stopped'})]);
    const [row] = shipRows(status(plan), options());
    assert.ok(row.kind === 'feature');

    /* When */
    const drawn = row.dots.map((dot) => [dot.rung, dotMark(dot.state)]);

    /* Then */
    assert.deepEqual(drawn, [
        [7, 'now'],
        [TOP, 'done'],
        [4, 'stopped'],
    ]);
});

test('the matrix gives the title the room: fixed narrow rung columns, a fixed Now column', () => {
    /* When */
    const columns = matrixColumns(8);

    /* Then */
    assert.equal(columns, 'minmax(220px, 1fr) repeat(8, 64px) 210px');
});

// ── Colours ──

test('each rung has its colour: the top environment green, the ones before it teal', () => {
    /* When */
    const tones = LADDER.map((_, i) => rungTone(LADDER, i));

    /* Then */
    assert.deepEqual(tones, ['idea', 'build', 'build', 'pr', 'checks', 'approved', 'merged', 'staging', 'live']);
});

test('a ladder with no environments tops out at Merged, in purple', () => {
    /* Given */
    const ladder = LADDER.slice(0, 7);

    /* When */
    const tone = rungTone(ladder, 6);

    /* Then */
    assert.equal(tone, 'merged');
});

// ── The cursor ──

test('the cursor starts on the first row going down, the last going up, and holds at the ends', () => {
    /* Given */
    const rows = shipRows(status(feature(10, [piece(11, 1)]), feature(20, [piece(21, 2)])), options());

    /* When */
    const down = movedCursor(rows, null, 1);
    const up = movedCursor(rows, null, -1);
    const pastEnd = movedCursor(rows, 'acme/app#20', 1);
    const next = movedCursor(rows, 'acme/app#10', 1);

    /* Then */
    assert.equal(down, 'acme/app#10');
    assert.equal(up, 'acme/app#20');
    assert.equal(pastEnd, 'acme/app#20');
    assert.equal(next, 'acme/app#20');
    assert.equal(movedCursor([], null, 1), null);
});

test('→ unfolds a folded feature and does nothing on a piece or an unfolded one', () => {
    /* Given */
    const all = status(feature(10, [piece(11, 1)]));
    const folded = shipRows(all, options());
    const open = shipRows(all, options({unfolded: ['acme/app#10']}));

    /* When */
    const onFolded = unfoldTarget(folded, 'acme/app#10');
    const onOpen = unfoldTarget(open, 'acme/app#10');
    const onPiece = unfoldTarget(open, 'acme/app#10>acme/app#11');

    /* Then */
    assert.equal(onFolded, 'acme/app#10');
    assert.equal(onOpen, null);
    assert.equal(onPiece, null);
});

test('← folds an unfolded feature, or goes from a piece to its feature', () => {
    /* Given */
    const all = status(feature(10, [piece(11, 1)]));
    const open = shipRows(all, options({unfolded: ['acme/app#10']}));
    const issues = shipRows(all, options({mode: 'issues'}));

    /* When */
    const onFeature = foldTarget(open, 'acme/app#10');
    const onPiece = foldTarget(open, 'acme/app#10>acme/app#11');
    const onLoosePiece = foldTarget(issues, 'acme/app#11');

    /* Then */
    assert.deepEqual(onFeature, {fold: 'acme/app#10'});
    assert.deepEqual(onPiece, {cursor: 'acme/app#10'});
    assert.equal(onLoosePiece, null);
});

// ── The slice ──

function run(state: RendererState, ...events: RendererEvent[]): RendererState {
    return events.reduce((s, e) => rootReducer(Object.freeze(s), e), state);
}

const SHIP: RendererEvent = {type: 'projectOpened', projectPath: '/dev/app', view: {kind: 'ship'}};

test('the page opens on a project with Features, Hide shipped on and nothing unfolded', () => {
    /* When */
    const state = run(initialRendererState(), SHIP);

    /* Then */
    assert.equal(state.shipStatus.projectPath, '/dev/app');
    assert.equal(state.shipStatus.mode, 'features');
    assert.equal(state.shipStatus.hideShipped, true);
    assert.deepEqual(state.shipStatus.unfolded, []);
});

test('an answer for the open project is kept, and one for another project is not', () => {
    /* Given */
    const answer = {ok: true as const, status: status(), fetchedAt: NOW, stale: false};
    const asked = run(initialRendererState(), SHIP, {type: 'shipStatusAsked', projectPath: '/dev/app'});

    /* When */
    const answered = run(asked, {type: 'shipStatusAnswered', projectPath: '/dev/app', answer});
    const elsewhere = run(asked, {type: 'shipStatusAnswered', projectPath: '/dev/other', answer});

    /* Then */
    assert.equal(asked.shipStatus.loading, true);
    assert.equal(answered.shipStatus.answer, answer);
    assert.equal(answered.shipStatus.loading, false);
    assert.equal(elsewhere.shipStatus.answer, null);
});

test('a failed call keeps the answer shown and marks it failed', () => {
    /* Given */
    const answer = {ok: true as const, status: status(), fetchedAt: NOW, stale: false};
    const answered = run(initialRendererState(), SHIP, {type: 'shipStatusAnswered', projectPath: '/dev/app', answer});

    /* When */
    const failed = run(
        answered,
        {type: 'shipStatusAsked', projectPath: '/dev/app'},
        {
            type: 'shipStatusFailed',
            projectPath: '/dev/app',
        },
    );

    /* Then */
    assert.equal(failed.shipStatus.answer, answer);
    assert.equal(failed.shipStatus.failed, true);
    assert.equal(failed.shipStatus.loading, false);
});

test('folding a feature with the cursor on one of its pieces puts the cursor on the feature', () => {
    /* Given */
    const open = run(
        initialRendererState(),
        SHIP,
        {type: 'shipFeatureFolded', feature: 'acme/app#10', unfolded: true},
        {type: 'shipCursorMoved', row: 'acme/app#10>acme/app#11'},
    );

    /* When */
    const folded = run(open, {type: 'shipFeatureFolded', feature: 'acme/app#10', unfolded: false});

    /* Then */
    assert.deepEqual(open.shipStatus.unfolded, ['acme/app#10']);
    assert.deepEqual(folded.shipStatus.unfolded, []);
    assert.equal(folded.shipStatus.cursor, 'acme/app#10');
});

test('switching the mode clears the cursor; opening the same project again keeps the page as it was', () => {
    /* Given */
    const used = run(
        initialRendererState(),
        SHIP,
        {type: 'shipHideShippedToggled'},
        {type: 'shipCursorMoved', row: 'acme/app#10'},
    );

    /* When */
    const switched = run(used, {type: 'shipModeChosen', mode: 'issues'});
    const again = run(used, {type: 'projectOpened', projectPath: '/dev/app', view: {kind: 'overview'}}, SHIP);
    const other = run(used, {type: 'projectOpened', projectPath: '/dev/other', view: {kind: 'ship'}});

    /* Then */
    assert.equal(switched.shipStatus.mode, 'issues');
    assert.equal(switched.shipStatus.cursor, null);
    assert.equal(again.shipStatus.hideShipped, false);
    assert.equal(again.shipStatus.cursor, 'acme/app#10');
    assert.equal(other.shipStatus.hideShipped, true);
    assert.equal(other.shipStatus.cursor, null);
});
