import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildSync} from 'esbuild';
import electronBin from 'electron';
import type {Note} from '../src/domain/workforce/notes';

// better-sqlite3 is compiled for Electron's ABI (see db-schema-reconcile.test.ts),
// so the store runs under Electron-as-Node against a real database with the
// app's schema, as fix-errand-store.test.ts does.
const APP_DIR = path.join(__dirname, '..');
const ELECTRON: string = electronBin as unknown as string;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-workforce-store-'));
after(() => fs.rmSync(work, {recursive: true, force: true}));

buildSync({
    entryPoints: [
        path.join(APP_DIR, 'src/infrastructure/sqlite/schema.ts'),
        path.join(APP_DIR, 'src/infrastructure/sqlite/workforce-store.ts'),
    ],
    outdir: work,
    bundle: true,
    external: ['better-sqlite3'],
    format: 'cjs',
    platform: 'node',
    logLevel: 'silent',
});

/** Runs `code` against a SqliteWorkforceStore (as `store`, with its `db`) on a database file; answers its JSON. */
function withStore(code: string, file = ':memory:'): unknown {
    const r = spawnSync(
        ELECTRON,
        [
            '-e',
            `
    const Database = require('better-sqlite3');
    const { applySchema } = require(${JSON.stringify(path.join(work, 'schema.js'))});
    const { SqliteWorkforceStore } = require(${JSON.stringify(path.join(work, 'workforce-store.js'))});
    const db = new Database(${JSON.stringify(file)});
    applySchema(db);
    const store = new SqliteWorkforceStore(db, () => 1);
    const out = (() => { ${code} })();
    db.close();
    console.log(JSON.stringify(out ?? null));
  `,
        ],
        {cwd: APP_DIR, env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, encoding: 'utf8'},
    );
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').pop() ?? 'null');
}

function note(id: string, extra: Partial<Note> = {}): Note {
    return {
        id,
        worker: 'reviewer',
        kind: 'prepared',
        title: 'Review #12',
        detail: 'Two comments',
        draft: {verdict: 'comment', comments: ['Rename this']},
        source: {key: 'pr:owner/repo#12', version: 'oid-1'},
        sessionId: 's1',
        createdAt: 100,
        answeredAt: null,
        state: 'for-you',
        outcome: null,
        sentLink: null,
        reason: null,
        changes: [],
        redrafting: false,
        memoryDiff: null,
        ...extra,
    };
}

test("notes, their snoozes and workers' sessions survive closing the database", () => {
    /* Given */
    const file = path.join(work, 'restart.db');
    const open = note('open', {snoozedUntil: '2026-12-21T07:00:00.000Z'});
    const answered = note('answered', {state: 'done', outcome: 'sent', answeredAt: 500, sentLink: 'https://x'});
    withStore(
        `store.save(${JSON.stringify(open)}); store.save(${JSON.stringify(answered)}); store.tagSession('s1', 'reviewer');`,
        file,
    );

    /* When */
    const read = withStore(`return {notes: store.current(0), sessions: [...store.workerSessions()]};`, file) as {
        notes: Note[];
        sessions: [string, string][];
    };

    /* Then */
    assert.deepEqual(read.notes, [open, answered]);
    assert.deepEqual(read.sessions, [['s1', 'reviewer']]);
});

test('current leaves out notes answered before the day began', () => {
    /* Given */
    const old = note('old', {state: 'done', outcome: 'dropped', answeredAt: 50, createdAt: 10});
    const today = note('today', {state: 'done', outcome: 'dropped', answeredAt: 500, createdAt: 20});
    const open = note('open', {createdAt: 30});

    /* When */
    const ids = withStore(
        `${[old, today, open].map((n) => `store.save(${JSON.stringify(n)});`).join('')}
         return store.current(100).map((n) => n.id);`,
    );

    /* Then */
    assert.deepEqual(ids, ['today', 'open']);
});

test("saving a note again replaces it, and history lists a worker's notes newest first", () => {
    /* Given */
    const first = note('a', {createdAt: 10});
    const second = note('b', {createdAt: 20});
    const theirs = note('c', {worker: 'runner', createdAt: 30});
    const answered = {...first, state: 'done', outcome: 'dropped', answeredAt: 40, reason: 'no'};

    /* When */
    const history = withStore(
        `${[first, second, theirs, answered].map((n) => `store.save(${JSON.stringify(n)});`).join('')}
         return store.history('reviewer', 10);`,
    ) as Note[];

    /* Then */
    assert.deepEqual(
        history.map((n) => [n.id, n.state]),
        [
            ['b', 'for-you'],
            ['a', 'done'],
        ],
    );
});

test("a session taken over is no longer a worker's", () => {
    /* When */
    const sessions = withStore(
        `store.tagSession('s1', 'reviewer'); store.tagSession('s2', 'runner'); store.untagSession('s1');
         return [...store.workerSessions()];`,
    );

    /* Then */
    assert.deepEqual(sessions, [['s2', 'runner']]);
});

test('a row that is not a note is skipped', () => {
    /* When */
    const ids = withStore(
        `db.prepare("INSERT INTO worker_notes (id, worker, state, note, created_at, updated_at) VALUES ('bad', 'reviewer', 'for-you', 'not json', 1, 1)").run();
         db.prepare("INSERT INTO worker_notes (id, worker, state, note, created_at, updated_at) VALUES ('odd', 'mayor', 'for-you', ?, 1, 1)").run(JSON.stringify({id: 'odd', worker: 'mayor', kind: 'prepared', state: 'for-you', title: 't', createdAt: 1}));
         store.save(${JSON.stringify(note('good'))});
         return store.current(0).map((n) => n.id);`,
    );

    /* Then */
    assert.deepEqual(ids, ['good']);
});

test("a note's memory change survives the database, and a row from before it reads as none", () => {
    /* Given */
    const proposing = note('mem', {memoryDiff: {file: 'general.md', diff: '@@ -1 +1 @@\n-a\n+b\n'}});
    const {memoryDiff: _, ...older} = note('old');

    /* When */
    const read = withStore(
        `store.save(${JSON.stringify(proposing)}); store.save(${JSON.stringify(older)});
         return store.current(0).map((n) => n.memoryDiff);`,
    );

    /* Then */
    assert.deepEqual(read, [{file: 'general.md', diff: '@@ -1 +1 @@\n-a\n+b\n'}, null]);
});

test('the newest note about a source is found however many came after it, through its index', () => {
    /* Given */
    const about = (id: string, key: string, extra: Partial<Note>) => note(id, {source: {key, version: id}, ...extra});
    const notes = [
        about('first', 'review:a#1', {createdAt: 1, state: 'done', outcome: 'dismissed', answeredAt: 2}),
        about('second', 'review:a#1', {createdAt: 3, state: 'done', outcome: 'sent', answeredAt: 4}),
        about('theirs', 'review:a#1', {createdAt: 5, worker: 'runner'}),
        ...Array.from({length: 150}, (_, i) => about(`n${i}`, `review:b#${i}`, {createdAt: 10 + i})),
    ];

    /* When */
    const read = withStore(
        `db.prepare("INSERT INTO worker_notes (id, worker, state, note, created_at, updated_at) VALUES ('bad', 'reviewer', 'done', 'not json', 9, 9)").run();
         for (const n of ${JSON.stringify(notes)}) store.save(n);
         const {NOTE_SOURCE_KEY} = require(${JSON.stringify(path.join(work, 'schema.js'))});
         const plan = db.prepare('EXPLAIN QUERY PLAN SELECT id FROM worker_notes WHERE worker = ? AND ' + NOTE_SOURCE_KEY + ' = ? ORDER BY created_at DESC LIMIT 1').all('reviewer', 'x');
         return {
             found: store.latestAbout('reviewer', 'review:a#1')?.id,
             none: store.latestAbout('reviewer', 'review:c#1'),
             plan: plan.map((row) => row.detail).join(),
         };`,
    ) as {found: string; none: null; plan: string};

    /* Then */
    assert.deepEqual([read.found, read.none], ['second', null]);
    assert.match(read.plan, /^SEARCH worker_notes USING INDEX idx_worker_notes_source/);
});
