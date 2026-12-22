/** Workers' memory files on disk (#571): `<root>/<worker>/<file>`, nothing outside it. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {NodeFileSystem} from '../src/infrastructure/fs/node-file-system';
import {FsWorkerMemoryFiles} from '../src/infrastructure/fs/worker-memory-files';

function files() {
    const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'worker-memory-')), 'workers');
    return {root, store: new FsWorkerMemoryFiles(new NodeFileSystem(), root)};
}

test("a write makes the worker's folder and the file, readable and listed", () => {
    /* Given */
    const {root, store} = files();

    /* When */
    store.write('reviewer', 'general.md', '# Patricia\n');
    store.write('reviewer', 'owner-repo.md', '# Repo\n');

    /* Then */
    assert.equal(fs.readFileSync(path.join(root, 'reviewer', 'general.md'), 'utf8'), '# Patricia\n');
    assert.equal(store.read('reviewer', 'owner-repo.md'), '# Repo\n');
    assert.deepEqual(store.list('reviewer'), ['general.md', 'owner-repo.md']);
    assert.equal(fs.statSync(path.join(root, 'reviewer', 'general.md')).mode & 0o777, 0o600);
});

test('a worker with no folder has no files, and a missing file reads as null', () => {
    /* Given */
    const {store} = files();

    /* When */
    const listed = store.list('runner');
    const read = store.read('runner', 'general.md');

    /* Then */
    assert.deepEqual(listed, []);
    assert.equal(read, null);
});

test('a name reaching outside the folder is refused', () => {
    /* Given */
    const {store} = files();

    /* When */
    const write = () => store.write('reviewer', '../../escape.md', 'x');

    /* Then */
    assert.throws(write, /not a memory file/);
    assert.equal(store.read('reviewer', '../../escape.md'), null);
});
