import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildSync} from 'esbuild';
import electronBin from 'electron';
import type {WorkErrand} from '../src/domain/workforce/finish-work';
import type {LedgerEntry} from '../src/domain/workforce/ledger';

// better-sqlite3 is compiled for Electron's ABI, so the stores run under
// Electron-as-Node against a real database with the app's schema, as
// workforce-store.test.ts does.
const APP_DIR = path.join(__dirname, '..');
const ELECTRON: string = electronBin as unknown as string;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-worker-ledger-'));
after(() => fs.rmSync(work, {recursive: true, force: true}));

buildSync({
    entryPoints: [
        path.join(APP_DIR, 'src/infrastructure/sqlite/schema.ts'),
        path.join(APP_DIR, 'src/infrastructure/sqlite/worker-ledger.ts'),
        path.join(APP_DIR, 'src/infrastructure/sqlite/work-errand-store.ts'),
    ],
    outdir: work,
    bundle: true,
    external: ['better-sqlite3'],
    format: 'cjs',
    platform: 'node',
    logLevel: 'silent',
});

/** Runs `code` against the ledger (`ledger`) and the errand store (`errands`) on a database file; answers its JSON. */
function withStores(code: string, file = ':memory:'): unknown {
    const r = spawnSync(
        ELECTRON,
        [
            '-e',
            `
    const Database = require('better-sqlite3');
    const { applySchema } = require(${JSON.stringify(path.join(work, 'schema.js'))});
    const { SqliteWorkerLedger } = require(${JSON.stringify(path.join(work, 'worker-ledger.js'))});
    const { SqliteWorkErrandStore } = require(${JSON.stringify(path.join(work, 'work-errand-store.js'))});
    const db = new Database(${JSON.stringify(file)});
    applySchema(db);
    const ledger = new SqliteWorkerLedger(db);
    const errands = new SqliteWorkErrandStore(db);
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

function entry(id: string, endedAt: number, extra: Partial<LedgerEntry> = {}): LedgerEntry {
    return {
        id,
        worker: 'reviewer',
        step: 'draft',
        model: 'claude-sonnet-5-5',
        costUsd: 0.25,
        startedAt: endedAt - 1000,
        endedAt,
        sessionId: 's1',
        weekBefore: 10,
        weekAfter: 11.5,
        quiet: true,
        ...extra,
    };
}

test('ledger entries survive closing the database and are read from a time on, oldest first', () => {
    /* Given */
    const file = path.join(work, 'ledger.db');
    const old = entry('old', 100);
    const later = entry('later', 300, {worker: 'schedule', step: 'schedule', quiet: false, weekBefore: null});
    const first = entry('first', 200);
    withStores(`[${JSON.stringify([old, later, first])}].flat().forEach((e) => ledger.record(e));`, file);

    /* When */
    const read = withStores('return ledger.since(150);', file);

    /* Then */
    assert.deepEqual(read, [first, later]);
});

test('recording an entry again by its id replaces it: an errand counted again when its session ends', () => {
    /* Given */
    const once = entry('errand-1', 100, {costUsd: 1});
    const whole = entry('errand-1', 120, {costUsd: 1.5});

    /* When */
    const read = withStores(
        `ledger.record(${JSON.stringify(once)}); ledger.record(${JSON.stringify(whole)}); return ledger.since(0);`,
    );

    /* Then */
    assert.deepEqual(read, [whole]);
});

test('work errands are kept whole and replaced by id', () => {
    /* Given */
    const errand: WorkErrand = {
        id: 'w1',
        worker: 'runner',
        sessionId: 's1',
        currentId: 's1',
        worktree: '/repo/.claude/worktrees/worker-runner-1',
        noteId: null,
        title: 'Chore',
        startedAt: 100,
        finished: null,
        stoppedAt: null,
        stoppedWhy: null,
    };
    const finished: WorkErrand = {...errand, finished: {outcome: 'done', note: 'ok', link: null, at: 200}};

    /* When */
    const read = withStores(
        `errands.save(${JSON.stringify(errand)}); errands.save(${JSON.stringify(finished)}); return errands.all();`,
    );

    /* Then */
    assert.deepEqual(read, [finished]);
});
