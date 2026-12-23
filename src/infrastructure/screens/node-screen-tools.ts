/**
 * Commands, servers and pictures on this Mac, behind the `ScreenTools` port.
 *
 * Every command is the leader of its own process group, and stopping one
 * stops the group: `npm run build` and PHP's server start others. Whatever
 * still runs when Switchboard exits is stopped then.
 */
import {spawn, type ChildProcess} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import type {
    ScreenBrowser,
    ScreenCommand,
    ScreenCommandResult,
    ScreenJail,
    ScreenTools,
} from '../../application/ports/screen-tools';
import {ChromeBrowser, findChrome} from './chrome-browser';
import {jailProfile, toolFolder} from './jail';

const MAX_OUTPUT = 16 * 1024 * 1024;
const ANSWER_LIMIT_MS = 30_000;
/** All a command gets of the user's environment. */
const PASSED_ON = ['PATH', 'LANG', 'LC_ALL', 'USER', 'LOGNAME', 'SHELL'];

export class NodeScreenTools implements ScreenTools {
    private readonly running = new Set<ChildProcess>();

    constructor(
        /** The login shell's environment, for its PATH. */
        private readonly loginEnv: () => Promise<Record<string, string | undefined>>,
        private readonly workDir: string,
        private readonly home: string,
        /** The built `workers/compare-pictures.js`. */
        private readonly compareWorker: string,
        private readonly platform: string = process.platform,
    ) {
        process.once('exit', () => this.running.forEach((child) => killGroup(child)));
    }

    public async run(command: ScreenCommand): Promise<ScreenCommandResult> {
        let child: ChildProcess;
        try {
            child = await this.spawn(command);
        } catch (error) {
            return {code: null, stdout: '', stderr: String(error)};
        }
        const output = {stdout: '', stderr: ''};
        for (const name of ['stdout', 'stderr'] as const) {
            child[name]!.setEncoding('utf8').on('data', (chunk: string) => {
                if (output[name].length < MAX_OUTPUT) output[name] += chunk;
            });
        }
        return new Promise((resolve) => {
            child.once('error', (error) => resolve({code: null, stdout: '', stderr: error.message}));
            child.once('close', (code) => resolve({code, ...output}));
        });
    }

    public start(command: ScreenCommand): () => Promise<void> {
        const started = this.spawn(command);
        started.then(
            (child) => {
                child.stdout!.resume();
                child.stderr!.resume();
                child.once('error', () => undefined);
            },
            () => undefined,
        );
        return async () => {
            const child = await started.catch(() => null);
            if (!child || !this.running.has(child)) return;
            const exited = new Promise((resolve) => child.once('exit', resolve));
            killGroup(child);
            await exited;
        };
    }

    public freePort(): Promise<number> {
        return new Promise((resolve, reject) => {
            const server = net.createServer();
            server.once('error', reject);
            server.listen(0, '127.0.0.1', () => {
                const {port} = server.address() as net.AddressInfo;
                server.close(() => resolve(port));
            });
        });
    }

    public async answers(url: string, signal: AbortSignal): Promise<boolean> {
        const until = Date.now() + ANSWER_LIMIT_MS;
        while (Date.now() < until && !signal.aborted) {
            try {
                await fetch(url, {redirect: 'manual', signal});
                return true;
            } catch {
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
        }
        return false;
    }

    public async openBrowser(profile: string): Promise<ScreenBrowser> {
        const chrome = findChrome();
        if (!chrome) throw new Error('There is no Chrome on this Mac to take pictures with.');
        return new ChromeBrowser(chrome, profile);
    }

    public differs(before: string, after: string): Promise<boolean> {
        return new Promise((resolve, reject) => {
            const worker = new Worker(this.compareWorker, {workerData: {before, after}});
            worker.once('message', resolve);
            worker.once('error', reject);
            // After an answer this changes nothing; without one, nothing else would settle it.
            worker.once('exit', () => reject(new Error('The pictures could not be compared.')));
        });
    }

    public async removeFolder(folder: string): Promise<void> {
        await fs.promises.rm(folder, {recursive: true, force: true, maxRetries: 3});
    }

    public secret(bytes: number): string {
        return randomBytes(bytes).toString('base64');
    }

    private async spawn({command, args, cwd, env, jail, signal}: ScreenCommand): Promise<ChildProcess> {
        const login = await this.loginEnv();
        if (signal?.aborted) throw new Error('stopped');
        const base: Record<string, string> = {CI: '1', GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1'};
        // git fetches a missing commit with the user's SSH agent; nothing jailed gets near it.
        for (const name of [...PASSED_ON, ...(jail ? [] : ['SSH_AUTH_SOCK', 'DOCKER_HOST'])]) {
            if (login[name]) base[name] = login[name]!;
        }
        base.HOME = jail ? jail.home : this.home;
        base.TMPDIR = jail ? path.join(jail.home, 'tmp') : this.workDir;
        let [file, argv] = [command, [...args]];
        if (jail) {
            const tools = this.toolsOnPath(base.PATH ?? '');
            base.PATH = this.jailedPath(base.PATH ?? '', tools);
            [file, argv] = this.jailed(command, args, jail, tools);
        }
        const child = spawn(file, argv, {
            cwd,
            env: {...base, ...env},
            detached: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        this.running.add(child);
        const stop = () => killGroup(child);
        signal?.addEventListener('abort', stop, {once: true});
        const gone = () => {
            this.running.delete(child);
            signal?.removeEventListener('abort', stop);
        };
        child.once('exit', gone);
        child.once('error', gone);
        return child;
    }

    private jailed(
        command: string,
        args: readonly string[],
        {writes, reads = [], ports, internet = false}: ScreenJail,
        tools: readonly string[],
    ): [string, string[]] {
        // Without the sandbox a PR's code is not run at all.
        if (this.platform !== 'darwin') throw new Error('Pictures can only be taken on a Mac.');
        // The sandbox compares real paths, and /var is a link to /private/var.
        // Only the work folder's own: what is in it, jailed code may have made a link.
        const workDir = fs.realpathSync(this.workDir);
        const real = (folder: string) => path.join(workDir, path.relative(this.workDir, folder));
        const profile = jailProfile({
            workDir,
            writes: writes.map(real),
            tools: [...tools, ...reads.map(real)],
            ports,
            internet,
        });
        return ['/usr/bin/sandbox-exec', ['-p', profile, command, ...args]];
    }

    /** What of the tools' own installs is under the user's home, and so has to be let through. */
    private toolsOnPath(searchPath: string): string[] {
        const home = fs.realpathSync(this.home);
        const found = ['php', 'node', 'composer'].flatMap((tool) => {
            const file = searchPath
                .split(':')
                .map((dir) => path.join(dir, tool))
                .find((candidate) => fs.existsSync(candidate));
            return file ? [toolFolder(fs.realpathSync(file), home), file] : [];
        });
        return found.filter((file) => this.inHome(file));
    }

    /** The search path without the user's own folders, whose programs the jail could not read. */
    private jailedPath(searchPath: string, tools: readonly string[]): string {
        const holdsTool = (dir: string) =>
            tools.some((tool) => tool.startsWith(`${dir}/`) || `${dir}/`.startsWith(`${tool}/`));
        return searchPath
            .split(':')
            .filter((dir) => dir && (!this.inHome(dir) || holdsTool(dir)))
            .join(':');
    }

    private inHome(file: string): boolean {
        return [this.home, fs.realpathSync(this.home)].some((home) => file.startsWith(`${home}/`));
    }
}

function killGroup(child: ChildProcess): void {
    if (child.pid === undefined) return;
    try {
        process.kill(-child.pid, 'SIGKILL');
    } catch {
        // Already gone.
    }
}
