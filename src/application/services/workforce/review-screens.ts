/**
 * Before and after pictures of a PR in a Laravel project: runs the app at the
 * merge base and at the head, each in its own clone in a scratch folder on a
 * throwaway database, and has a headless browser open the pages the PR
 * changes (`planPages`).
 *
 * - The project's checkout is only read, its `.env` not even that. The clones
 *   borrow its objects and have no remote, so nothing can write back.
 * - The PR's code runs jailed (`ScreenCommand.jail`), and only when its
 *   author is trusted: the caller says so, and anything but true is refused.
 * - The head runs on a copy of the base's data where it can
 *   (`canShareData`), so only what the PR changes looks different.
 * - One PR at a time, within `TIME_LIMIT_MS`. Everything started is stopped
 *   and removed, last first, however it ended.
 */
import {
    canShareData,
    fillPath,
    isLaravel,
    isPlanSource,
    isStoryFolder,
    pictureName,
    planPages,
    readRoutes,
    readScreenSettings,
    visibleFiles,
    type PlannedPage,
    type ScreenSettings,
    type ScreensResult,
} from '../../../domain/workforce/review-screens';
import {envFile, screenEnv, type ScreenDatabase} from '../../../domain/workforce/review-screens-env';
import type {BeforeAfter} from '../../../domain/workforce/review-story';
import type {Clock, Timers} from '../../ports/clock';
import type {FileSystem} from '../../ports/file-system';
import type {Logger} from '../../ports/logger';
import type {CaptureResult, ScreenBrowser, ScreenCommandResult, ScreenTools} from '../../ports/screen-tools';
import {readSignIn, SIGN_IN_SCRIPT} from './review-screens-sign-in';

export const TIME_LIMIT_MS = 10 * 60_000;
/** Pictures of a PR nobody took new ones of for this long are removed. */
const KEEP_MS = 30 * 24 * 60 * 60_000;
const MYSQL_IMAGE = 'mysql:8.0';
const MYSQL_START_MS = 90_000;
const POLL_MS = 1_000;

export interface ScreensRequest {
    /** `owner/repo`. */
    readonly repository: string;
    /** The user's checkout of it; only read. */
    readonly repoPath: string;
    /** The PR's base; the pictures are of its merge base with the head. */
    readonly baseSha: string;
    readonly headSha: string;
    /** Where the story's pictures go under `picturesDir`: `<PR>/<head>`, such as `acme-web-7/3f2a…`. */
    readonly folder: string;
    /** Whether the author is the user or a member of MoveLab-Studio. */
    readonly authorTrusted: boolean;
}

export interface ReviewScreensDeps {
    readonly files: FileSystem;
    readonly tools: ScreenTools;
    readonly clock: Clock;
    readonly timers: Timers;
    readonly log: Logger;
    /** The user's per-project settings (`readScreenSettings`); it need not exist. */
    readonly settingsFile: string;
    /** Every story's pictures. Old ones in it are removed, so it holds nothing else. */
    readonly picturesDir: string;
    /** Scratch space, outside the user's home; emptied before and after each PR. */
    readonly workDir: string;
}

type SideName = 'before' | 'after';

interface Side {
    readonly name: SideName;
    readonly dir: string;
    readonly sha: string;
    readonly port: number;
}

/** A plain reason there are no pictures. */
class NoScreens extends Error {}

/** What one PR's run holds on to. */
interface Run {
    readonly request: ScreensRequest;
    readonly settings: ScreenSettings;
    readonly signal: AbortSignal;
    /** Undone last first. */
    readonly undo: (() => Promise<void> | void)[];
}

export class ReviewScreens {
    private last: Promise<unknown> = Promise.resolve();
    private readonly stopping = new AbortController();

    constructor(private readonly deps: ReviewScreensDeps) {}

    /** Never rejects; waits for the PR before it. */
    public take(request: ScreensRequest): Promise<ScreensResult> {
        if (request.authorTrusted !== true) {
            return Promise.resolve({none: 'The author is not one of us, so the code was not run.'});
        }
        if (!isStoryFolder(request.folder)) return Promise.resolve({none: 'There is no folder to put them in.'});
        const result = this.last.then(() => this.takeNow(request));
        this.last = result;
        return result;
    }

    /** On quitting: stops the run and resolves once it is cleaned up. */
    public async dispose(): Promise<void> {
        this.stopping.abort();
        await this.last;
    }

    private async takeNow(request: ScreensRequest): Promise<ScreensResult> {
        const {files, tools, timers, log, settingsFile, workDir} = this.deps;
        if (this.stopping.signal.aborted) return {none: 'Switchboard was closing.'};
        const limit = new AbortController();
        const timer = timers.setTimeout(() => limit.abort(), TIME_LIMIT_MS);
        const signal = AbortSignal.any([limit.signal, this.stopping.signal]);
        const undo: Run['undo'] = [];
        try {
            const settings = readScreenSettings(
                files.exists(settingsFile) ? files.readText(settingsFile) : null,
                request.repository,
            );
            return await this.pictures({request, settings, signal, undo});
        } catch (error) {
            if (limit.signal.aborted) return {none: `It took longer than ${TIME_LIMIT_MS / 60_000} minutes.`};
            if (signal.aborted) return {none: 'Switchboard was closing.'};
            if (!(error instanceof NoScreens)) log.warn('[review-screens] failed', error);
            return {none: error instanceof Error ? error.message : String(error)};
        } finally {
            timers.clearTimeout(timer);
            for (const step of undo.reverse()) {
                try {
                    await step();
                } catch (error) {
                    log.warn('[review-screens] could not clean up', error);
                }
            }
            try {
                await tools.removeFolder(workDir);
            } catch (error) {
                log.warn('[review-screens] could not empty the work folder', error);
            }
        }
    }

    private async pictures(run: Run): Promise<ScreensResult> {
        const {files, tools, workDir} = this.deps;
        const {request, settings} = run;
        await tools.removeFolder(workDir);
        files.makeDir(workDir);

        const after = await this.clone(run, 'after', request.headSha);
        const tracked = (await this.git(run, after.dir, ['ls-files', '-z'], 'Listing the files')).split('\0');
        const composer = files.join(after.dir, 'composer.json');
        if (!isLaravel(tracked, files.exists(composer) ? files.readText(composer) : null)) {
            throw new NoScreens('Not a Laravel project.');
        }
        const baseSha = (
            await this.git(run, after.dir, ['merge-base', request.baseSha, request.headSha], 'Finding the merge base')
        ).trim();
        const changes = readChanges(
            await this.git(
                run,
                after.dir,
                ['diff', '--name-status', '--no-renames', '-z', baseSha, request.headSha],
                'Reading the changes',
            ),
        );
        const changed = changes.map((change) => change.path);
        if (visibleFiles(changed).length === 0) throw new NoScreens('Nothing you can see changes.');

        const before = await this.clone(run, 'before', baseSha);
        await both(before, after, (side) => this.install(run, side));
        await this.fillDatabases(run, before, after, canShareData(changes));
        const routes = readRoutes(await this.artisan(run, after, ['route:list', '--json'], [], 'Listing the pages'));
        const sources = new Map(
            tracked.filter(isPlanSource).map((path) => [path, files.readText(files.join(after.dir, path))]),
        );
        const pages = planPages({changed, routes, sources, settings});
        if (pages.length === 0) throw new NoScreens('No page was found that shows what changes.');
        await both(before, after, (side) => this.build(run, side));

        const cookies = {
            before: await this.signIn(run, before),
            after: await this.signIn(run, after),
        };
        await both(before, after, (side) => this.serve(run, side));
        const browser = await tools.openBrowser(files.join(workDir, 'browser'));
        run.undo.push(() => browser.close());
        return this.capture(run, browser, {before, after}, cookies, pages);
    }

    // ── The two sides ──

    private async clone(run: Run, name: SideName, sha: string): Promise<Side> {
        const {files, tools, workDir} = this.deps;
        const {repoPath, baseSha, headSha} = run.request;
        const dir = files.join(workDir, name);
        // `--shared` borrows the checkout's objects and leaves nothing in it, unlike a worktree.
        await this.git(run, workDir, ['clone', '--shared', '--no-checkout', '--quiet', repoPath, dir], 'Cloning');
        for (const wanted of [baseSha, headSha, sha]) {
            const there = await this.exec(run, 'git', ['cat-file', '-e', `${wanted}^{commit}`], dir);
            if (there.code === 0) continue;
            const remote = (
                await this.git(run, repoPath, ['remote', 'get-url', 'origin'], 'Reading the remote')
            ).trim();
            await this.git(run, dir, ['fetch', '--quiet', '--no-tags', remote, wanted], 'Fetching the commits');
        }
        await this.git(run, dir, ['remote', 'remove', 'origin'], 'Detaching the clone');
        await this.git(run, dir, ['checkout', '--quiet', '--detach', sha], 'Checking out');
        return {name, dir, sha, port: await tools.freePort()};
    }

    /** The packages, without running any script of theirs or the project's. */
    private async install(run: Run, side: Side): Promise<void> {
        const {files} = this.deps;
        const has = (name: string) => files.exists(files.join(side.dir, name));
        await this.must(
            run,
            'composer',
            // A PHP newer than the lock file allows is no reason to stop.
            [
                'install',
                '--no-interaction',
                '--no-progress',
                '--no-scripts',
                '--no-plugins',
                '--prefer-dist',
                '--ignore-platform-req=php+',
            ],
            side.dir,
            'Installing the PHP packages',
        );
        if (!has('package.json')) return;
        const manager = /"packageManager"\s*:\s*"(yarn|pnpm)@([\d.]+)/.exec(
            files.readText(files.join(side.dir, 'package.json')),
        );
        const npx = (name: string, fallback: string) => `${name}@${manager?.[1] === name ? manager[2] : fallback}`;
        const [command, args] = has('yarn.lock')
            ? ['npx', ['--yes', npx('yarn', '1.22.22'), 'install', '--frozen-lockfile', '--ignore-scripts']]
            : has('pnpm-lock.yaml')
              ? ['npx', ['--yes', npx('pnpm', 'latest'), 'install', '--frozen-lockfile', '--ignore-scripts']]
              : has('package-lock.json')
                ? ['npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline']]
                : ['npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline']];
        await this.must(run, command as string, args as string[], side.dir, 'Installing the JavaScript packages');
    }

    private async build(run: Run, side: Side): Promise<void> {
        const {files} = this.deps;
        const manifest = files.join(side.dir, 'package.json');
        if (!files.exists(manifest) || !/"build"\s*:/.test(files.readText(manifest))) return;
        await this.must(run, 'npm', ['run', 'build'], side.dir, `Building the assets (${side.name})`, []);
    }

    private async serve(run: Run, side: Side): Promise<void> {
        const {files, tools, workDir} = this.deps;
        const database = this.databasePort.get(side.dir);
        const stop = tools.start({
            command: 'php',
            args: [
                ...PHP_QUIET,
                // Its own place is /tmp, which the jail does not let it write in.
                '-d',
                `opcache.lockfile_path=${files.join(workDir, 'tmp')}`,
                '-S',
                `127.0.0.1:${side.port}`,
                files.join(side.dir, 'vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php'),
            ],
            cwd: files.join(side.dir, 'public'),
            env: {PHP_CLI_SERVER_WORKERS: '4'},
            jail: {ports: [side.port, ...(database ? [database] : [])]},
            signal: run.signal,
        });
        run.undo.push(stop);
        if (!(await tools.answers(`http://127.0.0.1:${side.port}/`, run.signal))) {
            throw new NoScreens(`The app did not start (${side.name}).`);
        }
    }

    private async signIn(run: Run, side: Side): Promise<{name: string; value: string} | null> {
        const {files, workDir} = this.deps;
        const {signIn} = run.settings;
        if (signIn === false) return null;
        const script = files.join(workDir, 'sign-in.php');
        files.writeText(script, SIGN_IN_SCRIPT);
        const args = [...PHP_QUIET, script, side.dir, ...(signIn ? [signIn] : [])];
        const answer = readSignIn(await this.must(run, 'php', args, side.dir, 'Signing in', this.ports(side)));
        if ('error' in answer) throw new NoScreens(`Could not sign in: ${answer.error}.`);
        return answer;
    }

    // ── The database ──

    /** The MySQL port a side's app may reach, by its folder. */
    private readonly databasePort = new Map<string, number>();

    private ports(side: Side): number[] {
        const port = this.databasePort.get(side.dir);
        return port ? [port] : [];
    }

    /** SQLite when the migrations run on it, else MySQL in a container of its own. */
    private async fillDatabases(run: Run, before: Side, after: Side, share: boolean): Promise<void> {
        const {files, tools, workDir} = this.deps;
        const key = `base64:${tools.secret(32)}`;
        this.databasePort.clear();
        const wanted = run.settings.database;
        if (wanted !== 'mysql') {
            const file = (side: Side) => files.join(workDir, `${side.name}.sqlite`);
            try {
                await this.fill(run, before, after, share, key, (side) => ({kind: 'sqlite', file: file(side)}), {
                    create: (side) => files.writeText(file(side), ''),
                    copy: async () => {
                        await this.must(run, 'cp', [file(before), file(after)], workDir, 'Copying the database');
                    },
                });
                return;
            } catch (error) {
                if (wanted === 'sqlite' || run.signal.aborted) throw error;
                this.deps.log.info('[review-screens] SQLite did not do, trying MySQL', error);
            }
        }
        const mysql = await this.startMysql(run);
        for (const side of [before, after]) this.databasePort.set(side.dir, mysql.port);
        await this.fill(
            run,
            before,
            after,
            share,
            key,
            (side) => ({kind: 'mysql', port: mysql.port, name: side.name, password: mysql.password}),
            {
                create: (side) => mysql.shell(`mysql -uroot -e "CREATE DATABASE \\\`${side.name}\\\`"`),
                copy: () => mysql.shell('mysqldump -uroot before | mysql -uroot after'),
            },
        );
    }

    private async fill(
        run: Run,
        before: Side,
        after: Side,
        share: boolean,
        key: string,
        database: (side: Side) => ScreenDatabase,
        how: {create(side: Side): void | Promise<void>; copy(): Promise<void>},
    ): Promise<void> {
        for (const side of [before, after]) {
            this.writeEnv(run, side, key, database(side));
            await how.create(side);
            const ports = this.ports(side);
            await this.artisan(run, side, ['package:discover'], ports, `Starting the app (${side.name})`);
        }
        const migrate = (side: Side) =>
            this.artisan(run, side, ['migrate', '--force'], this.ports(side), `Migrating (${side.name})`);
        const seed = async (side: Side) => {
            for (const command of run.settings.seed ?? ['db:seed']) {
                const args = [...command.split(/\s+/).filter(Boolean), '--no-interaction'];
                if (args[0] === 'db:seed') args.push('--force');
                await this.artisan(run, side, args, this.ports(side), `Seeding (${side.name})`);
            }
        };
        await migrate(before);
        await seed(before);
        if (share) await how.copy();
        await migrate(after);
        if (!share) await seed(after);
    }

    private writeEnv(run: Run, side: Side, key: string, database: ScreenDatabase): void {
        const {files} = this.deps;
        const at = (...parts: string[]) => files.join(side.dir, ...parts);
        const example = at('.env.example');
        const config = files.isDirectory(at('config'))
            ? files.readDir(at('config')).filter((entry) => entry.isFile && entry.name.endsWith('.php'))
            : [];
        const values = screenEnv({
            example: files.exists(example) ? files.readText(example) : '',
            config: config.map((entry) => files.readText(at('config', entry.name))),
            extra: run.settings.env,
            url: `http://127.0.0.1:${side.port}`,
            key,
            database,
        });
        // Removed first: a committed `.env` could be a link to somewhere else.
        files.remove(at('.env'));
        files.writeText(at('.env'), envFile(values));
        for (const dir of ['cache/data', 'sessions', 'views']) files.makeDir(at('storage/framework', dir));
        files.makeDir(at('storage/logs'));
        files.makeDir(at('bootstrap/cache'));
    }

    private async startMysql(run: Run): Promise<{port: number; password: string; shell(line: string): Promise<void>}> {
        const {tools, clock, workDir} = this.deps;
        if ((await this.exec(run, 'docker', ['info'], workDir)).code !== 0) {
            throw new NoScreens('Its database needs MySQL, and Docker is not running.');
        }
        const name = `switchboard-screens-${tools.secret(9).replace(/[^\w]/g, '')}`;
        const password = tools.secret(18).replace(/[^\w]/g, '');
        // Before starting it: a run stopped halfway `docker run` may still leave it.
        run.undo.push(async () => {
            await tools.run({command: 'docker', args: ['rm', '-f', '-v', name], cwd: '/'});
        });
        await this.must(
            run,
            'docker',
            [
                'run',
                '--detach',
                '--rm',
                '--name',
                name,
                '--publish',
                '127.0.0.1::3306',
                '--tmpfs',
                '/var/lib/mysql',
                '--env',
                `MYSQL_ROOT_PASSWORD=${password}`,
                // Gone by itself when Switchboard is killed before it can remove it.
                '--entrypoint',
                'timeout',
                MYSQL_IMAGE,
                String((2 * TIME_LIMIT_MS) / 1000),
                'docker-entrypoint.sh',
                'mysqld',
            ],
            workDir,
            'Starting MySQL',
        );
        const exec = ['exec', '--env', `MYSQL_PWD=${password}`, name];
        const until = clock.now() + MYSQL_START_MS;
        // Over TCP: the server the image prepares itself with only answers on its socket.
        const ping = [...exec, 'mysqladmin', '-h127.0.0.1', '-uroot', '--silent', 'ping'];
        while ((await this.exec(run, 'docker', ping, workDir)).code !== 0) {
            if (clock.now() > until) throw new NoScreens('MySQL did not start.');
            await this.pause(POLL_MS);
        }
        const published = await this.must(run, 'docker', ['port', name, '3306/tcp'], workDir, 'Finding MySQL');
        const port = Number(/:(\d+)\s*$/m.exec(published)?.[1]);
        if (!port) throw new NoScreens('MySQL did not start.');
        return {
            port,
            password,
            shell: async (line) => {
                await this.must(run, 'docker', [...exec, 'sh', '-c', line], workDir, 'Preparing the database');
            },
        };
    }

    // ── The pictures ──

    private async capture(
        run: Run,
        browser: ScreenBrowser,
        sides: Record<SideName, Side>,
        cookies: Record<SideName, {name: string; value: string} | null>,
        pages: readonly PlannedPage[],
    ): Promise<ScreensResult> {
        const {files, tools, clock, picturesDir} = this.deps;
        const folder = files.join(picturesDir, run.request.folder);
        const partial = `${folder}.partial`;
        files.remove(partial);
        files.makeDir(partial);
        run.undo.push(() => files.remove(partial));

        const now = clock.now();
        const open = (side: SideName, page: PlannedPage, path: string, file: string | null): Promise<CaptureResult> => {
            if (run.signal.aborted) throw new Error('stopped');
            const url = `http://127.0.0.1:${sides[side].port}${path}`;
            return browser.capture({url, side, cookie: page.guest ? null : cookies[side], file, now});
        };

        const screenshots: BeforeAfter[] = [];
        const missed: string[] = [];
        let links: string[] | null = null;
        for (const [index, page] of pages.entries()) {
            let path: string | null = page.path;
            if (path.includes('{')) {
                links ??= [...(await open('after', page, '/', null)).links];
                path = fillPath(page.path, links);
                if (!path) {
                    const list = page.path.slice(0, page.path.indexOf('/{')) || '/';
                    links.push(...(await open('after', page, list, null)).links);
                    path = fillPath(page.path, links);
                }
            }
            if (!path) {
                missed.push(`${page.name}: the seeded data has none to open`);
                continue;
            }
            const taken: Record<SideName, string | null> = {before: null, after: null};
            let problem: string | null = null;
            for (const side of ['after', 'before'] as const) {
                const name = pictureName(index, page.name, side);
                const result = await open(side, page, path, files.join(partial, name));
                const wrong = notShown(path, result);
                if (!wrong) taken[side] = name;
                else {
                    files.remove(files.join(partial, name));
                    // Not there on one side is what the PR changes; anything else is not a picture of it.
                    if (result.status !== 404) problem = `${page.name}: ${wrong} (${side})`;
                }
            }
            if (!problem && !taken.before && !taken.after) problem = `${page.name}: not found`;
            const same =
                taken.before !== null &&
                taken.after !== null &&
                !tools.differs(files.join(partial, taken.before), files.join(partial, taken.after));
            if (problem) missed.push(problem);
            if (problem || same) {
                for (const name of [taken.before, taken.after]) if (name) files.remove(files.join(partial, name));
                continue;
            }
            screenshots.push({name: page.name, ...taken});
        }
        if (missed.length === pages.length) throw new NoScreens(`No page could be shown. ${missed.join('. ')}.`);

        files.remove(folder);
        files.rename(partial, folder);
        this.removeOld(folder);
        return {ok: true, screenshots, folder, missed};
    }

    /** This PR's other heads, and PRs whose pictures were taken long ago. */
    private removeOld(folder: string): void {
        const {files, clock, picturesDir} = this.deps;
        const ofPr = files.dirname(folder);
        for (const entry of files.readDir(ofPr)) {
            const other = files.join(ofPr, entry.name);
            if (other !== folder) files.remove(other);
        }
        for (const entry of files.readDir(picturesDir)) {
            const other = files.join(picturesDir, entry.name);
            const stat = files.stat(other);
            if (other !== ofPr && stat && clock.now() - stat.mtimeMs > KEEP_MS) files.remove(other);
        }
    }

    // ── Commands ──

    private exec(
        run: Run,
        command: string,
        args: readonly string[],
        cwd: string,
        ports?: readonly number[],
    ): Promise<ScreenCommandResult> {
        if (run.signal.aborted) throw new Error('stopped');
        return this.deps.tools.run({command, args, cwd, signal: run.signal, ...(ports ? {jail: {ports}} : {})});
    }

    /** Its output; `ports` jails it. */
    private async must(
        run: Run,
        command: string,
        args: readonly string[],
        cwd: string,
        what: string,
        ports?: readonly number[],
    ): Promise<string> {
        const result = await this.exec(run, command, args, cwd, ports);
        if (result.code !== 0) throw new NoScreens(`${what} failed: ${lastWords(result) || 'it said nothing'}`);
        return result.stdout;
    }

    private git(run: Run, cwd: string, args: readonly string[], what: string): Promise<string> {
        return this.must(run, 'git', ['-c', 'core.hooksPath=/dev/null', ...args], cwd, what);
    }

    private artisan(
        run: Run,
        side: Side,
        args: readonly string[],
        ports: readonly number[],
        what: string,
    ): Promise<string> {
        return this.must(run, 'php', [...PHP_QUIET, 'artisan', '--no-ansi', ...args], side.dir, what, ports);
    }

    private pause(ms: number): Promise<void> {
        return new Promise((resolve) => this.deps.timers.setTimeout(resolve, ms));
    }
}

/** An older app on a newer PHP prints deprecations into its pages and answers. */
const PHP_QUIET = ['-d', 'display_errors=0', '-d', 'memory_limit=1G'];

/** Both at once; waits for the other when one fails, so nothing still runs while it is cleaned up. */
async function both(before: Side, after: Side, work: (side: Side) => Promise<void>): Promise<void> {
    const results = await Promise.allSettled([work(before), work(after)]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
}

function readChanges(output: string): {path: string; added: boolean}[] {
    const parts = output.split('\0');
    const changes: {path: string; added: boolean}[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) changes.push({path: parts[i + 1]!, added: parts[i] === 'A'});
    return changes;
}

/** Why a capture is not a picture of the page; null when it is. */
function notShown(path: string, {status, path: ended}: CaptureResult): string | null {
    if (status === null) return 'it did not answer';
    if (status >= 400) return `it answered ${status}`;
    const signIn = /\/(login|sign-?in)(\/|$)/i;
    return signIn.test(ended) && !signIn.test(path) ? 'it asks to sign in' : null;
}

/** The last line that says something. */
function lastWords({stdout, stderr}: ScreenCommandResult): string {
    const lines = `${stdout}\n${stderr}`.split('\n').map((line) => line.trim());
    const said = lines.filter((line) => /[a-z]{3}/i.test(line));
    const error = said.find((line) => /SQLSTATE|exception|error/i.test(line));
    return (error ?? said.at(-1) ?? '').slice(0, 300);
}
