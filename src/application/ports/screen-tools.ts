/**
 * What taking pictures of a PR's app needs of the machine: running commands,
 * a server, a browser. `ReviewScreens` decides what is run and undoes it all.
 */

export interface ScreenCommand {
    readonly command: string;
    readonly args: readonly string[];
    readonly cwd: string;
    /** On top of a bare environment; nothing of Switchboard's own is passed on. */
    readonly env?: Readonly<Record<string, string>>;
    /**
     * Set for everything that runs the PR's own code: it can write only in
     * the work folder, read nothing of the user's home, and reach only these
     * ports on this Mac. Left out for `git`, `docker` and the installers.
     */
    readonly jail?: {readonly ports: readonly number[]};
    readonly signal?: AbortSignal;
}

export interface ScreenCommandResult {
    /** Null when it could not start, or was stopped. */
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
}

export interface CaptureRequest {
    readonly url: string;
    /** Each side has its own cookies. */
    readonly side: 'before' | 'after';
    readonly cookie: {readonly name: string; readonly value: string} | null;
    /** Where the PNG goes; null to only look at the page. */
    readonly file: string | null;
    /** What time the page believes it is, so both sides say "5 minutes ago" alike. */
    readonly now: number;
}

export interface CaptureResult {
    /** Of the page itself, after redirects; null when it never answered. */
    readonly status: number | null;
    /** Where it ended up. */
    readonly path: string;
    /** Paths on the same server it links to. */
    readonly links: readonly string[];
}

export interface ScreenBrowser {
    capture(request: CaptureRequest): Promise<CaptureResult>;
    close(): Promise<void>;
}

export interface ScreenTools {
    /** Never rejects. */
    run(command: ScreenCommand): Promise<ScreenCommandResult>;
    /** Starts something that keeps running; the answer stops it and all it started. */
    start(command: ScreenCommand): () => Promise<void>;
    freePort(): Promise<number>;
    /** Whether the address answers anything before the signal or its own patience runs out. */
    answers(url: string, signal: AbortSignal): Promise<boolean>;
    /** Rejects when there is no browser to use. */
    openBrowser(profile: string): Promise<ScreenBrowser>;
    /** Whether two pictures look different. */
    differs(before: string, after: string): boolean;
    /** Removes a folder without holding up the app: two apps' packages are many files. */
    removeFolder(folder: string): Promise<void>;
    /** Random bytes as base64. */
    secret(bytes: number): string;
}
