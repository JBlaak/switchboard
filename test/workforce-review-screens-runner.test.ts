/** Running a PR's app for its pictures: what is run, what is refused, and that all of it is undone. */
import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {deflateSync} from 'node:zlib';
import type {CaptureRequest, CaptureResult, ScreenCommand, ScreenTools} from '../src/application/ports/screen-tools';
import {createCanvas} from '@napi-rs/canvas';
import {ReviewScreens, type ScreensRequest} from '../src/application/services/workforce/review-screens';
import {NodeFileSystem} from '../src/infrastructure/fs/node-file-system';
import {picturesDiffer} from '../src/infrastructure/screens/compare-pictures';
import {jailProfile, toolFolder} from '../src/infrastructure/screens/jail';
import {NodeScreenTools} from '../src/infrastructure/screens/node-screen-tools';
import {decodePng} from '../src/infrastructure/screens/support/png';
import {fakeTimers, silentLog} from './support/fakes';

const HEAD = 'b'.repeat(40);
const FILES: Record<string, string> = {
    artisan: '',
    'composer.json': '{"require": {"laravel/framework": "^13"}}',
    'package.json': '{"scripts": {"build": "vite build"}}',
    'package-lock.json': '{}',
    '.env.example': 'APP_NAME=Web\nSTRIPE_SECRET=x\n',
    'config/app.php': '<?php',
    'app/Http/Controllers/HomeController.php':
        "<?php\nnamespace App\\Http\\Controllers;\nclass HomeController\n{\n public function index() { return view('home'); }\n}\n",
    'resources/views/home.blade.php': 'hi',
};
const ROUTES = JSON.stringify([
    {method: 'GET|HEAD', uri: '/', action: 'App\\Http\\Controllers\\HomeController@index', middleware: ['web']},
]);

interface Options {
    /** Answers instead of the usual one when it is not null. */
    answer?: (line: string, command: ScreenCommand) => {code: number; stdout?: string; stderr?: string} | null;
    capture?: (request: CaptureRequest) => Partial<CaptureResult>;
    differs?: boolean;
    changes?: string;
    /** More of `git ls-files --stage`. */
    listed?: string[];
    /** More files in the clones; `@link` is a link to `secret` beside the work folder. */
    files?: Record<string, string>;
}

function setUp(t: TestContext, options: Options = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-screens-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const workDir = path.join(root, 'work');
    const picturesDir = path.join(root, 'pictures');
    const commands: ScreenCommand[] = [];
    const lines: string[] = [];
    const undone: string[] = [];
    const timers = fakeTimers();
    let port = 5000;
    const tools: ScreenTools = {
        run: async (command) => {
            const line = [command.command, ...command.args].join(' ');
            commands.push(command);
            lines.push(line);
            const special = options.answer?.(line, command);
            if (special) return {stdout: '', stderr: '', ...special};
            const ok = (stdout = '') => ({code: 0, stdout, stderr: ''});
            if (line.includes(' clone ')) {
                const dir = command.args.at(-1)!;
                for (const [name, text] of Object.entries({...FILES, ...options.files})) {
                    fs.mkdirSync(path.dirname(path.join(dir, name)), {recursive: true});
                    if (text === '@link') fs.symlinkSync(path.join(root, 'secret'), path.join(dir, name));
                    else fs.writeFileSync(path.join(dir, name), text);
                }
                return ok();
            }
            if (line.includes('ls-files')) {
                return ok(
                    [...Object.keys(FILES).map((name) => `100644 abc 0\t${name}`), ...(options.listed ?? [])].join(
                        '\0',
                    ),
                );
            }
            if (line.includes('merge-base')) return ok('a'.repeat(40));
            if (line.includes('diff --name-status'))
                return ok(options.changes ?? 'M\0resources/views/home.blade.php\0');
            if (line.includes('route:list')) return ok(ROUTES);
            if (line.includes('sign-in.php')) return ok('@@{"name":"session","value":"abc="}');
            if (line.startsWith('docker port')) return ok('127.0.0.1:4001\n');
            return ok();
        },
        start: (command) => {
            commands.push(command);
            return async () => void undone.push(`server ${path.basename(path.dirname(command.cwd))}`);
        },
        freePort: async () => ++port,
        answers: async () => true,
        openBrowser: async () => ({
            capture: async (request) => {
                if (request.file) fs.writeFileSync(request.file, request.side);
                return {status: 200, path: new URL(request.url).pathname, links: [], ...options.capture?.(request)};
            },
            close: async () => void undone.push('browser'),
        }),
        differs: async () => options.differs ?? true,
        removeFolder: async (folder) => fs.rmSync(folder, {recursive: true, force: true}),
        secret: () => 'c2VjcmV0',
    };
    const screens = new ReviewScreens({
        files: new NodeFileSystem(),
        tools,
        clock: {now: () => Date.now()},
        timers,
        log: silentLog,
        settingsFile: path.join(root, 'review-screens.json'),
        picturesDir,
        workDir,
        cacheDir: `${workDir}-packages`,
    });
    const request: ScreensRequest = {
        repository: 'acme/web',
        repoPath: '/repos/web',
        baseSha: 'c'.repeat(40),
        headSha: HEAD,
        folder: `acme-web-7/${HEAD}`,
        authorTrusted: true,
    };
    return {screens, request, commands, lines, undone, timers, workDir, picturesDir, root};
}

test('a changed page is captured on both sides, and nothing is left behind', async (t) => {
    /* Given */
    const {screens, request, undone, workDir, picturesDir} = setUp(t);
    fs.mkdirSync(path.join(picturesDir, 'acme-web-7', 'olderhead'), {recursive: true});
    fs.mkdirSync(path.join(picturesDir, 'acme-web-8', 'head'), {recursive: true});

    /* When */
    const result = await screens.take(request);

    /* Then */
    const folder = path.join(picturesDir, 'acme-web-7', HEAD);
    assert.deepEqual(result, {
        ok: true,
        screenshots: [{name: 'Home', before: '1-home-before.png', after: '1-home-after.png'}],
        folder,
        missed: [],
    });
    assert.deepEqual(fs.readdirSync(folder).sort(), ['1-home-after.png', '1-home-before.png']);
    assert.deepEqual(fs.readdirSync(path.dirname(folder)), [HEAD]);
    assert.ok(fs.existsSync(path.join(picturesDir, 'acme-web-8', 'head')));
    assert.deepEqual(undone, ['browser', 'server after', 'server before']);
    assert.ok(!fs.existsSync(workDir));
});

test('code of someone else is refused before anything is run', async (t) => {
    /* Given */
    const {screens, request, commands} = setUp(t);

    /* When */
    const results = [
        await screens.take({...request, authorTrusted: false}),
        await screens.take({...request, authorTrusted: undefined as unknown as boolean}),
        await screens.take({...request, folder: '../elsewhere'}),
    ];

    /* Then */
    assert.ok(results.every((result) => 'none' in result));
    assert.equal(commands.length, 0);
});

test("the PR's own code always runs jailed, and installing runs no scripts", async (t) => {
    /* Given */
    const {screens, request, commands} = setUp(t);

    /* When */
    await screens.take(request);

    /* Then */
    const own = commands.filter(({command, args}) => command === 'php' || args[0] === 'run');
    assert.ok(own.length >= 8);
    assert.ok(own.every(({jail}) => jail && !jail.internet));
    const installs = commands.filter(({args}) => args[0] === 'ci' || args[0] === 'install');
    assert.equal(installs.length, 4);
    assert.ok(installs.every(({jail}) => jail?.internet && jail.ports.length === 0));
    assert.ok(installs.every(({args}) => args.includes('--no-scripts') || args.includes('--ignore-scripts')));
});

test('once its code ran, a clone is only touched by jailed commands', async (t) => {
    /* Given */
    const {screens, request, commands} = setUp(t);

    /* When */
    await screens.take(request);

    /* Then */
    const firstInstall = commands.findIndex(({command}) => command === 'composer');
    assert.ok(commands.slice(firstInstall).every(({jail}) => jail));
});

test('only the base downloads into what is kept for the next PR', async (t) => {
    /* Given */
    const {screens, request, commands, workDir} = setUp(t);
    const kept = `${workDir}-packages`;

    /* When */
    await screens.take(request);

    /* Then */
    const writers = commands.filter(({jail}) => jail?.writes.includes(kept));
    assert.ok(writers.every(({jail}) => jail?.reads?.includes(kept)));
    assert.deepEqual(
        writers.map(({command, cwd}) => `${command} ${path.basename(cwd)}`),
        ['composer before', 'npm before'],
    );
});

test('yarn and pnpm are told to leave the code a project names for them alone', async (t) => {
    /* Given */
    const locks = {'yarn.lock': 'yarn@1.22.22', 'pnpm-lock.yaml': 'pnpm@10'};
    const runs = Object.keys(locks).map((lock) => setUp(t, {listed: [`100644 abc 0\t${lock}`], files: {[lock]: ''}}));

    /* When */
    for (const {screens, request} of runs) await screens.take(request);

    /* Then */
    const [yarn, pnpm] = runs.map(({commands}) => commands.find(({command}) => command === 'npx')!);
    assert.equal(yarn!.args[1], locks['yarn.lock']);
    assert.equal(yarn!.env?.YARN_IGNORE_PATH, '1');
    assert.equal(pnpm!.args[1], locks['pnpm-lock.yaml']);
    assert.ok(pnpm!.args.includes('--ignore-pnpmfile'));
    // Where no `.npmrc` of the project says to get them elsewhere.
    assert.ok([yarn, pnpm].every((command) => command!.cwd === command!.jail!.home));
});

test('a private package is a plain reason, not a reason for credentials', async (t) => {
    /* Given */
    const {screens, request} = setUp(t, {
        answer: (line) =>
            line.startsWith('composer')
                ? {
                      code: 100,
                      stderr: 'ssh: connect to host github.com port 22: Operation not permitted\nfatal: Could not read from remote repository.',
                  }
                : null,
    });

    /* When */
    const result = await screens.take(request);

    /* Then */
    assert.deepEqual(result, {
        none: 'Installing the PHP packages failed: a package is private, and your sign-in is never handed to a PR.',
    });
});

test('a file that is committed as a link is not followed', async (t) => {
    /* Given */
    const {screens, request, workDir, root} = setUp(t, {
        listed: ['120000 abc 0\tconfig/linked.php'],
        answer: (line) => {
            if (line.includes('before.env')) env = fs.readFileSync(path.join(workDir, 'before.env'), 'utf8');
            return null;
        },
        files: {'config/linked.php': '@link'},
    });
    let env = '';
    fs.writeFileSync(path.join(root, 'secret'), "env('MY_SECRET', 'x')");

    /* When */
    await screens.take(request);

    /* Then */
    assert.match(env, /APP_NAME=Web/);
    assert.doesNotMatch(env, /MY_SECRET/);
});

test('the head runs on a copy of the base data, or its own when the seeding changes', async (t) => {
    /* Given */
    const shared = setUp(t);
    const own = setUp(t, {changes: 'M\0resources/views/home.blade.php\0M\0database/seeders/DemoSeeder.php\0'});

    /* When */
    await shared.screens.take(shared.request);
    await own.screens.take(own.request);

    /* Then */
    const count = (lines: string[], word: string) => lines.filter((line) => line.includes(word)).length;
    assert.deepEqual([count(shared.lines, 'db:seed'), count(shared.lines, 'before-box/app.sqlite /')], [1, 1]);
    assert.deepEqual([count(own.lines, 'db:seed'), count(own.lines, 'before-box/app.sqlite /')], [2, 0]);
});

test('migrations SQLite cannot run get a MySQL container, which is removed', async (t) => {
    /* Given */
    const {screens, request, lines, commands} = setUp(t, {
        answer: (line, {cwd}) =>
            line.includes(' migrate ') && fs.readFileSync(`${cwd}.env`, 'utf8').includes('DB_CONNECTION=sqlite')
                ? {code: 1, stderr: 'SQLSTATE: near "MODIFY"'}
                : null,
    });

    /* When */
    const result = await screens.take(request);

    /* Then */
    assert.ok('ok' in result);
    const name = /--name (\S+)/.exec(lines.find((line) => line.startsWith('docker run'))!)![1];
    assert.ok(lines.includes(`docker rm -f -v ${name}`));
    const migrate = commands.filter(({args}) => args.includes('migrate')).at(-1)!;
    assert.deepEqual(migrate.jail?.ports, [4001]);
});

test('without Docker the reason is plain', async (t) => {
    /* Given */
    const {screens, request} = setUp(t, {
        answer: (line) => (line.includes(' migrate ') || line === 'docker info' ? {code: 1, stderr: 'no'} : null),
    });

    /* When */
    const result = await screens.take(request);

    /* Then */
    assert.deepEqual(result, {none: 'Its database needs MySQL, and Docker is not running.'});
});

test('a build that fails is the reason, and the work folder still goes', async (t) => {
    /* Given */
    const {screens, request, workDir} = setUp(t, {
        answer: (line) =>
            line === 'npm run build' ? {code: 1, stderr: 'start\nerror: no such module\nbye now'} : null,
    });

    /* When */
    const result = await screens.take(request);

    /* Then */
    assert.deepEqual(result, {none: 'Building the assets (before) failed: error: no such module'});
    assert.ok(!fs.existsSync(workDir));
});

test('when the time is up the command is stopped and everything is undone', async (t) => {
    /* Given */
    const events = new EventEmitter();
    const setup = setUp(t);
    const {screens, request, timers, undone, workDir} = setup;
    const tools = (screens as unknown as {deps: {tools: ScreenTools}}).deps.tools;
    tools.answers = (_url, signal) =>
        new Promise((resolve) => {
            signal.addEventListener('abort', () => resolve(false));
            events.emit('waiting');
        });

    /* When */
    const waiting = once(events, 'waiting');
    const taking = screens.take(request);
    await waiting;
    timers.tick();
    const result = await taking;

    /* Then */
    assert.deepEqual(result, {none: 'It took longer than 10 minutes.'});
    assert.deepEqual([...undone].sort(), ['server after', 'server before']);
    assert.ok(!fs.existsSync(workDir));
});

test('pages that look the same are left out, and a page new in the PR has no before', async (t) => {
    /* Given */
    const same = setUp(t, {differs: false});
    const fresh = setUp(t, {capture: ({side}) => (side === 'before' ? {status: 404} : {})});

    /* When */
    const [unchanged, added] = [await same.screens.take(same.request), await fresh.screens.take(fresh.request)];

    /* Then */
    assert.ok('ok' in unchanged && unchanged.screenshots.length === 0);
    assert.deepEqual(fs.readdirSync(unchanged.folder), []);
    assert.deepEqual('ok' in added && added.screenshots, [{name: 'Home', before: null, after: '1-home-after.png'}]);
});

test('a page that fails or asks to sign in is no picture', async (t) => {
    /* Given */
    const failing = setUp(t, {capture: () => ({status: 500})});
    const guarded = setUp(t, {capture: () => ({path: '/login'})});

    /* When */
    const [failed, asked] = [await failing.screens.take(failing.request), await guarded.screens.take(guarded.request)];

    /* Then */
    assert.match('none' in failed ? failed.none : '', /Home: it answered 500/);
    assert.match('none' in asked ? asked.none : '', /Home: it asks to sign in/);
    assert.deepEqual(fs.readdirSync(path.join(failing.picturesDir, 'acme-web-7')), []);
});

test('one PR at a time, and none after closing', async (t) => {
    /* Given */
    const {screens, request, lines} = setUp(t);

    /* When */
    await Promise.all([screens.take(request), screens.take(request)]);
    await screens.dispose();
    const late = await screens.take(request);

    /* Then */
    const clones = lines.flatMap((line, i) => (line.includes(' clone ') ? [i] : []));
    const firstEnd = lines
        .slice(0, clones[2])
        .map((line) => line.includes('sign-in.php'))
        .lastIndexOf(true);
    assert.ok(firstEnd > clones[1]!);
    assert.deepEqual(late, {none: 'Switchboard was closing.'});
});

// ── The adapters ──

test('the jail opens only the given ports and the work folder', () => {
    /* Given */
    const input = {
        workDir: '/work',
        writes: ['/work/a'],
        tools: ['/Users/me/.nvm/v24'],
        ports: [4001],
        internet: false,
    };

    /* When */
    const profile = jailProfile(input).split('\n');

    /* Then */
    assert.ok(
        profile.indexOf('(deny network-outbound)') <
            profile.indexOf('(allow network-outbound (remote ip "localhost:4001"))'),
    );
    assert.ok(!profile.some((line) => line.includes('*:443')));
    assert.ok(profile.includes('(allow file-write* (subpath "/work/a") (subpath "/dev"))'));
    assert.ok(profile.includes('(allow file-read-data (subpath "/work") (subpath "/Users/me/.nvm/v24"))'));
});

test("a tool's own folder is let through, but never the home folder around it", () => {
    /* Given */
    const files = ['/Users/me/.nvm/versions/node/v24/bin/node', '/Users/me/bin/node', '/Users/me/.local/bin/composer'];

    /* When */
    const folders = files.map((file) => toolFolder(file, '/Users/me'));

    /* Then */
    assert.deepEqual(folders, [
        '/Users/me/.nvm/versions/node/v24',
        '/Users/me/bin/node',
        '/Users/me/.local/bin/composer',
    ]);
});

for (const internet of [false, true]) {
    test(
        `a jailed command keeps to its folders and off this Mac${internet ? ', with the internet too' : ''}`,
        {skip: process.platform !== 'darwin'},
        async (t) => {
            /* Given */
            const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-jail-')));
            t.after(() => fs.rmSync(root, {recursive: true, force: true}));
            const [work, home] = [path.join(root, 'work'), path.join(root, 'home')];
            const box = path.join(work, 'box');
            for (const dir of [path.join(box, 'tmp'), home]) fs.mkdirSync(dir, {recursive: true});
            fs.writeFileSync(path.join(home, 'secret'), 'hidden');
            const kept = path.join(root, 'kept');
            fs.mkdirSync(kept);
            fs.writeFileSync(path.join(kept, 'package'), 'shared\n');
            const env = {PATH: '/usr/bin:/bin', TOKEN: 'leak', SSH_AUTH_SOCK: '/agent'};
            const tools = new NodeScreenTools(async () => env, work, home, '');
            const server = net.createServer((socket) => socket.end()).listen(0, '127.0.0.1');
            t.after(() => server.close());
            await once(server, 'listening');
            const {port} = server.address() as net.AddressInfo;
            const script = [
                `cat ${kept}/package`,
                `cat ${home}/secret`,
                `touch ${root}/outside ${work}/beside ${box}/inside`,
                `nc -z -G 1 127.0.0.1 ${port} || echo closed`,
                'echo "[$TOKEN$SSH_AUTH_SOCK]"',
            ].join('; ');

            /* When */
            const jail = {writes: [box], reads: [kept], home: box, ports: [], internet};
            const result = await tools.run({command: 'sh', args: ['-c', script], cwd: box, jail});

            /* Then */
            assert.equal(result.stdout, 'shared\nclosed\n[]\n');
            assert.match(result.stderr, /secret: Operation not permitted/);
            assert.deepEqual([fs.readdirSync(root).sort(), fs.readdirSync(work)], [['home', 'kept', 'work'], ['box']]);
            assert.ok(fs.existsSync(path.join(box, 'inside')));
        },
    );
}

function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

test('aborting stops a command and what it started', async (t) => {
    /* Given */
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-stop-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const tools = new NodeScreenTools(async () => ({PATH: '/usr/bin:/bin'}), root, root, '');
    const stop = new AbortController();
    const pidFile = path.join(root, 'pid');

    /* When */
    const running = tools.run({
        command: 'sh',
        args: ['-c', `sleep 60 & echo $! > ${pidFile}; wait`],
        cwd: root,
        signal: stop.signal,
    });
    while (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, 'utf8').trim())
        await new Promise((r) => setTimeout(r, 20));
    stop.abort();
    const result = await running;

    /* Then */
    assert.equal(result.code, null);
    const child = Number(fs.readFileSync(pidFile, 'utf8'));
    // It is killed with the group, but is there until the system has cleared it away.
    const until = Date.now() + 5_000;
    while (isRunning(child) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    assert.ok(!isRunning(child));
});

test('a PNG is read back into its pixels, whatever its row filters', () => {
    /* Given */
    // 2×2 RGB: the second row is filtered "up".
    const rows = Buffer.from([0, 10, 20, 30, 40, 50, 60, 2, 1, 1, 1, 2, 2, 2]);
    const chunk = (type: string, data: Buffer) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
    };
    const header = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
    const png = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(rows)),
        chunk('IEND', Buffer.alloc(0)),
    ]);

    /* When */
    const image = decodePng(png);

    /* Then */
    assert.deepEqual([image.width, image.height], [2, 2]);
    assert.deepEqual([...image.data], [10, 20, 30, 255, 40, 50, 60, 255, 11, 21, 31, 255, 42, 52, 62, 255]);
});

test('pictures that differ in a few pixels are the same, and in size are not', (t) => {
    /* Given */
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-differs-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const save = (name: string, size: number, black: number) => {
        const canvas = createCanvas(size, size);
        const context = canvas.getContext('2d');
        context.fillStyle = 'white';
        context.fillRect(0, 0, size, size);
        context.fillStyle = 'black';
        context.fillRect(10, 10, black, black);
        const file = path.join(root, name);
        fs.writeFileSync(file, canvas.toBuffer('image/png'));
        return file;
    };
    const [plain, caret, block, large] = [save('a', 60, 0), save('b', 60, 3), save('c', 60, 20), save('d', 61, 0)];

    /* When */
    const answers = [plain, caret, block, large].map((file) => picturesDiffer(plain!, file!));

    /* Then */
    assert.deepEqual(answers, [false, false, true, true]);
});
