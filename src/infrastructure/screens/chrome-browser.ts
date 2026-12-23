/**
 * The Chrome that is already on this Mac, headless, with a profile of its
 * own that is thrown away. Spoken to over a pipe with the DevTools protocol,
 * so there is no port to find and it ends when Switchboard does.
 *
 * It reaches this Mac only: everything else goes to a proxy that is not there.
 */
import {spawn, type ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Readable, Writable} from 'node:stream';
import type {CaptureRequest, CaptureResult, ScreenBrowser} from '../../application/ports/screen-tools';

const WIDTH = 1440;
const HEIGHT = 900;
/** A longer page is cut here. */
const MAX_HEIGHT = 3000;
const CALL_TIMEOUT_MS = 30_000;
/** A page that keeps polling is taken as it is after this. */
const SETTLE_LIMIT_MS = 12_000;
const QUIET_MS = 800;

const NOWHERE = 'http://127.0.0.1:9';

export function findChrome(exists: (file: string) => boolean = fs.existsSync): string | null {
    const apps = [
        'Google Chrome.app/Contents/MacOS/Google Chrome',
        'Chromium.app/Contents/MacOS/Chromium',
        'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        'Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
    const roots = ['/Applications', path.join(os.homedir(), 'Applications')];
    return apps.flatMap((app) => roots.map((root) => path.join(root, app))).find((file) => exists(file)) ?? null;
}

type Params = Record<string, unknown>;
type Listener = (method: string, params: any, sessionId: string | undefined) => void;

export class ChromeBrowser implements ScreenBrowser {
    private readonly process: ChildProcess;
    private readonly contexts = new Map<string, Promise<string>>();
    private readonly waiting = new Map<number, {resolve(value: any): void; reject(error: Error): void}>();
    private readonly listeners = new Set<Listener>();
    private readonly closed: Promise<void>;
    private lastId = 0;
    private ended = false;

    constructor(executable: string, profile: string) {
        fs.mkdirSync(profile, {recursive: true});
        this.process = spawn(
            executable,
            [
                '--headless=new',
                '--remote-debugging-pipe',
                `--user-data-dir=${profile}`,
                `--proxy-server=${NOWHERE}`,
                '--no-first-run',
                '--no-default-browser-check',
                '--disable-background-networking',
                '--disable-component-update',
                '--disable-extensions',
                '--disable-sync',
                '--hide-scrollbars',
                '--mute-audio',
                '--password-store=basic',
                '--use-mock-keychain',
                'about:blank',
            ],
            {stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env: {HOME: os.homedir(), TMPDIR: profile}},
        );
        this.closed = new Promise((resolve) => {
            const end = () => {
                this.ended = true;
                for (const {reject} of this.waiting.values()) reject(new Error('The browser stopped.'));
                this.waiting.clear();
                resolve();
            };
            this.process.once('exit', end);
            this.process.once('error', end);
        });
        (this.process.stdio[3] as Writable).on('error', () => undefined);
        let rest = '';
        const output = this.process.stdio[4] as Readable;
        output.setEncoding('utf8');
        output.on('data', (chunk: string) => {
            const messages = (rest + chunk).split('\0');
            rest = messages.pop()!;
            for (const message of messages) this.receive(JSON.parse(message));
        });
    }

    public async capture(request: CaptureRequest): Promise<CaptureResult> {
        const context = await this.context(request.side);
        const {targetId} = await this.send('Target.createTarget', {url: 'about:blank', browserContextId: context});
        try {
            const {sessionId} = await this.send('Target.attachToTarget', {targetId, flatten: true});
            return await this.captureIn(sessionId, request);
        } finally {
            await this.send('Target.closeTarget', {targetId}).catch(() => undefined);
        }
    }

    public async close(): Promise<void> {
        if (!this.ended) this.process.kill('SIGKILL');
        await this.closed;
    }

    private async captureIn(sessionId: string, {url, cookie, file, now}: CaptureRequest): Promise<CaptureResult> {
        const send = (method: string, params: Params = {}) => this.send(method, params, sessionId);
        await Promise.all([send('Page.enable'), send('Network.enable'), send('Runtime.enable')]);
        await send('Emulation.setDeviceMetricsOverride', {
            width: WIDTH,
            height: HEIGHT,
            deviceScaleFactor: 2,
            mobile: false,
        });
        await send('Emulation.setEmulatedMedia', {
            features: [
                {name: 'prefers-reduced-motion', value: 'reduce'},
                {name: 'prefers-color-scheme', value: 'light'},
            ],
        });
        await send('Page.addScriptToEvaluateOnNewDocument', {source: pageScript(now)});
        if (cookie) await send('Network.setCookie', {url, name: cookie.name, value: cookie.value, httpOnly: true});

        let status: number | null = null;
        const watch = this.watchPage(sessionId, (code) => (status = code));
        try {
            const {errorText} = await send('Page.navigate', {url});
            if (errorText) return {status: null, path: new URL(url).pathname, links: []};
            await watch.settled();
            const page = await this.evaluate(
                sessionId,
                `document.fonts.ready.then(() => new Promise((done) => setTimeout(done, 200))).then(() => ({
                    path: location.pathname,
                    links: [...document.querySelectorAll('a[href]')].map((a) => new URL(a.href, location.href))
                        .filter((u) => u.origin === location.origin).map((u) => u.pathname),
                    height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
                }))`,
            );
            if (file && status !== null && status < 400) {
                const height = Math.min(Math.max(page.height, HEIGHT), MAX_HEIGHT);
                const {data} = await send('Page.captureScreenshot', {
                    format: 'png',
                    captureBeyondViewport: true,
                    clip: {x: 0, y: 0, width: WIDTH, height, scale: 1},
                });
                fs.writeFileSync(file, Buffer.from(data, 'base64'));
            }
            return {status, path: page.path, links: [...new Set<string>(page.links)]};
        } finally {
            watch.stop();
        }
    }

    /** Follows a page's requests: the answer to the page itself, and when it has gone quiet. */
    private watchPage(sessionId: string, answered: (status: number) => void) {
        const open = new Set<string>();
        let loaded = false;
        let quietSince = Date.now();
        const listener: Listener = (method, params, from) => {
            if (from !== sessionId) return;
            if (method === 'Network.requestWillBeSent') open.add(params.requestId);
            else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
                open.delete(params.requestId);
            } else if (method === 'Network.responseReceived' && params.type === 'Document' && !params.frameId) {
                answered(params.response.status);
            } else if (method === 'Network.responseReceived' && params.type === 'Document') {
                // Of the page, not of a frame in it: a page's own request carries its loader's id.
                if (params.requestId === params.loaderId && !loaded) answered(params.response.status);
            } else if (method === 'Page.loadEventFired') loaded = true;
            else if (method === 'Page.javascriptDialogOpening') {
                void this.send('Page.handleJavaScriptDialog', {accept: false}, sessionId).catch(() => undefined);
            } else return;
            quietSince = Date.now();
        };
        this.listeners.add(listener);
        return {
            settled: async () => {
                const until = Date.now() + SETTLE_LIMIT_MS;
                while (Date.now() < until && !this.ended) {
                    if (loaded && open.size === 0 && Date.now() - quietSince >= QUIET_MS) return;
                    await new Promise((resolve) => setTimeout(resolve, 100));
                }
            },
            stop: () => this.listeners.delete(listener),
        };
    }

    private async evaluate(sessionId: string, expression: string): Promise<any> {
        const {result, exceptionDetails} = await this.send(
            'Runtime.evaluate',
            {expression, awaitPromise: true, returnByValue: true},
            sessionId,
        );
        if (exceptionDetails) throw new Error(`The page could not be read: ${exceptionDetails.text}`);
        return result.value;
    }

    /** Cookies and storage of its own for each side; ports do not keep cookies apart. */
    private context(side: string): Promise<string> {
        let context = this.contexts.get(side);
        if (!context) {
            context = this.send('Target.createBrowserContext', {proxyServer: NOWHERE}).then(async (answer) => {
                await this.send('Browser.setDownloadBehavior', {
                    behavior: 'deny',
                    browserContextId: answer.browserContextId,
                });
                return answer.browserContextId as string;
            });
            this.contexts.set(side, context);
        }
        return context;
    }

    private send(method: string, params: Params = {}, sessionId?: string): Promise<any> {
        if (this.ended) return Promise.reject(new Error('The browser stopped.'));
        const id = ++this.lastId;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.waiting.delete(id);
                reject(new Error(`The browser did not answer ${method}.`));
            }, CALL_TIMEOUT_MS);
            const done =
                <T>(settle: (value: T) => void) =>
                (value: T) => {
                    clearTimeout(timer);
                    settle(value);
                };
            this.waiting.set(id, {resolve: done(resolve), reject: done(reject)});
            (this.process.stdio[3] as Writable).write(`${JSON.stringify({id, method, params, sessionId})}\0`);
        });
    }

    private receive(message: any): void {
        if (message.id === undefined) {
            for (const listener of [...this.listeners]) listener(message.method, message.params, message.sessionId);
            return;
        }
        const waiting = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) waiting?.reject(new Error(message.error.message));
        else waiting?.resolve(message.result);
    }
}

/** Runs before the page's own code: the same clock on both sides, and nothing that moves. */
function pageScript(now: number): string {
    return `(() => {
        const shift = ${now} - Date.now();
        const Real = Date;
        window.Date = class extends Real {
            constructor(...args) { args.length ? super(...args) : super(Real.now() + shift); }
            static now() { return Real.now() + shift; }
        };
        document.addEventListener('DOMContentLoaded', () => {
            const style = document.createElement('style');
            style.textContent = '*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important;'
                + ' animation-iteration-count: 1 !important; transition: none !important; caret-color: transparent !important; }';
            document.head.append(style);
        });
    })()`;
}
