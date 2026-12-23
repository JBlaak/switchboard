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
import pixelmatch from 'pixelmatch';
import type {
    ScreenBrowser,
    ScreenCommand,
    ScreenCommandResult,
    ScreenTools,
} from '../../application/ports/screen-tools';
import {ChromeBrowser, findChrome} from './chrome-browser';
import {jailProfile} from './jail';
import {decodePng} from './support/png';

const MAX_OUTPUT = 16 * 1024 * 1024;
const ANSWER_LIMIT_MS = 30_000;
/** Fewer changed pixels than this is a blinking caret or a tick of a clock, not a change. */
const MIN_CHANGED_PIXELS = 40;

/** All a command gets of the user's environment. Installers also get the SSH agent, for private packages. */
const PASSED_ON = ['PATH', 'LANG', 'LC_ALL', 'USER', 'LOGNAME', 'SHELL'];

export class NodeScreenTools implements ScreenTools {
    private readonly running = new Set<ChildProcess>();

    constructor(
        /** The login shell's environment, for its PATH. */
        private readonly loginEnv: () => Promise<Record<string, string | undefined>>,
        private readonly workDir: string,
        private readonly home: string,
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

    public differs(before: string, after: string): boolean {
        const [a, b] = [before, after].map((file) => fs.readFileSync(file));
        if (a!.equals(b!)) return false;
        const [left, right] = [decodePng(a!), decodePng(b!)];
        if (left.width !== right.width || left.height !== right.height) return true;
        return (
            pixelmatch(left.data, right.data, undefined, left.width, left.height, {threshold: 0.1}) >=
            MIN_CHANGED_PIXELS
        );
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
        for (const name of [...PASSED_ON, ...(jail ? [] : ['SSH_AUTH_SOCK', 'DOCKER_HOST'])]) {
            if (login[name]) base[name] = login[name]!;
        }
        const tmp = path.join(this.workDir, 'tmp');
        const home = path.join(this.workDir, 'home');
        fs.mkdirSync(tmp, {recursive: true});
        fs.mkdirSync(home, {recursive: true});
        base.TMPDIR = tmp;
        base.HOME = jail ? home : this.home;
        const [file, argv] = jail ? this.jailed(command, args, jail.ports, base.PATH ?? '') : [command, [...args]];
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
        ports: readonly number[],
        searchPath: string,
    ): [string, string[]] {
        // Without the sandbox a PR's code is not run at all.
        if (this.platform !== 'darwin') throw new Error('Pictures can only be taken on a Mac.');
        const toolDirs = ['php', 'node'].flatMap((tool) => {
            const found = searchPath
                .split(':')
                .map((dir) => path.join(dir, tool))
                .find((file) => fs.existsSync(file));
            return found ? [path.dirname(path.dirname(fs.realpathSync(found)))] : [];
        });
        const profile = jailProfile({
            // The sandbox compares real paths, and /var is a link to /private/var.
            workDir: fs.realpathSync(this.workDir),
            home: fs.realpathSync(this.home),
            toolDirs: toolDirs.filter((dir) => dir.startsWith(`${this.home}/`)),
            ports,
        });
        return ['/usr/bin/sandbox-exec', ['-p', profile, command, ...args]];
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
