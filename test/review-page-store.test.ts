/** The review page's row per PR in the app's own schema, and its screenshots on disk. */
import {after, test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildSync} from 'esbuild';
import electronBin from 'electron';
import {FsReviewScreenshots} from '../src/infrastructure/fs/review-screenshots';
import {EMPTY_STORED_REVIEW} from '../src/domain/workforce/review-actions';

// better-sqlite3 is compiled for Electron's ABI, so the store runs under
// Electron-as-Node, as workforce-store.test.ts does.
const APP_DIR = path.join(__dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-review-store-'));
after(() => fs.rmSync(work, {recursive: true, force: true}));

buildSync({
    entryPoints: ['schema', 'review-store'].map((name) => path.join(APP_DIR, `src/infrastructure/sqlite/${name}.ts`)),
    outdir: work,
    bundle: true,
    external: ['better-sqlite3'],
    format: 'cjs',
    platform: 'node',
    logLevel: 'silent',
});

function withStore(code: string): unknown {
    const script = `
    const Database = require('better-sqlite3');
    const {applySchema} = require(${JSON.stringify(path.join(work, 'schema.js'))});
    const {SqliteReviewStore} = require(${JSON.stringify(path.join(work, 'review-store.js'))});
    const db = new Database(':memory:');
    applySchema(db);
    const store = new SqliteReviewStore(db, () => 1);
    const out = (() => { ${code} })();
    db.close();
    console.log(JSON.stringify(out));`;
    const r = spawnSync(electronBin as unknown as string, ['-e', script], {
        cwd: APP_DIR,
        env: {...process.env, ELECTRON_RUN_AS_NODE: '1'},
        encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').pop()!);
}

test('a row is found by repository in any case, and tells when it does not read', () => {
    /* Given */
    const review = {...EMPTY_STORED_REVIEW, acted: {headSha: 'abc', baseSha: null}};

    /* When */
    const [none, found, keys, damaged, removed] = withStore(`
        const key = {repository: 'Acme/Web', number: 7};
        const none = store.read(key);
        store.save(key, ${JSON.stringify(review)});
        const found = store.read({repository: 'acme/web', number: 7});
        const keys = store.keys();
        db.prepare("UPDATE pull_request_reviews SET review = '{\\"state\\":1}'").run();
        const damaged = store.read(key);
        store.remove(key);
        return [none, found, keys, damaged, store.read(key)];
    `) as unknown[];

    /* Then */
    assert.deepEqual(none, {kind: 'none'});
    assert.deepEqual(found, {kind: 'found', review});
    assert.deepEqual(keys, [{repository: 'acme/web', number: 7}]);
    assert.deepEqual(damaged, {kind: 'unreadable'});
    assert.deepEqual(removed, {kind: 'none'});
});

test('a screenshot is read from its own folder only, links included', () => {
    /* Given */
    const root = path.join(work, 'shots');
    const folder = path.join(root, 'acme-web-7', 'abc');
    fs.mkdirSync(folder, {recursive: true});
    fs.writeFileSync(path.join(folder, 'ok.png'), 'picture');
    fs.writeFileSync(path.join(work, 'secret.png'), 'secret');
    fs.symlinkSync(path.join(work, 'secret.png'), path.join(folder, 'link.png'));
    const screenshots = new FsReviewScreenshots(root);

    /* When */
    const read = (name: string, from = 'acme-web-7/abc') => screenshots.read(from, name)?.toString() ?? null;

    /* Then */
    assert.equal(read('ok.png'), 'picture');
    assert.equal(read('link.png'), null);
    assert.equal(read('../../../secret.png'), null);
    assert.equal(read('secret.png', '..'), null);
    assert.equal(read('gone.png'), null);
});
