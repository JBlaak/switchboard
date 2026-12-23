/**
 * The macOS sandbox a PR's own code runs in while its pictures are taken: it
 * writes only in the work folder, reads nothing under the user's home but
 * the tools it runs on, and reaches only the given ports on this Mac. No
 * internet, no Docker, no database but its own.
 *
 * It narrows what a colleague's mistake can do. It is not a reason to run
 * code of someone who is not trusted.
 */
export interface JailInput {
    readonly workDir: string;
    readonly home: string;
    /** Folders under home the tools live in (nvm, Herd). */
    readonly toolDirs: readonly string[];
    readonly ports: readonly number[];
}

export function jailProfile({workDir, home, toolDirs, ports}: JailInput): string {
    const folders = (paths: readonly string[]) => paths.map((path) => `(subpath ${JSON.stringify(path)})`).join(' ');
    return [
        '(version 1)',
        '(allow default)',
        '(deny network-outbound)',
        ...ports.map((port) => `(allow network-outbound (remote ip "localhost:${port}"))`),
        '(deny file-write*)',
        `(allow file-write* ${folders([workDir, '/dev'])})`,
        `(deny file-read-data ${folders([home])})`,
        `(allow file-read-data ${folders([workDir, ...toolDirs])})`,
    ].join('\n');
}
