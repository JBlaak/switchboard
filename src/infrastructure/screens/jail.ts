/**
 * The macOS sandbox a PR's own code runs in while its pictures are taken,
 * package installs included. It writes only in its own folders, reads
 * nothing of the user's but the tools it runs on, and reaches only the given
 * ports on this Mac: no Docker, no database but its own. An install also
 * reaches the internet, over https and nothing on this Mac.
 *
 * Talking to other programs is refused as a whole (`mach-lookup`), since
 * each is a way out: the keychain, the clipboard, launchd, `open`.
 *
 * It narrows what a colleague's mistake can do. It is not a reason to run
 * code of someone who is not trusted: what the sandbox lets it read (the PR
 * itself, the system's own files) an install could send away.
 */
import path from 'node:path';

export interface JailInput {
    /** The whole work folder; readable. */
    readonly workDir: string;
    readonly writes: readonly string[];
    /** Files and folders the tools live in, where they are among the user's (nvm, Herd). */
    readonly tools: readonly string[];
    readonly ports: readonly number[];
    readonly internet: boolean;
}

/** Where the user's files, other programs' scratch files and Homebrew's databases are. */
const PRIVATE_DIRS = [
    '/Users',
    '/Volumes',
    '/private/var/folders',
    '/private/tmp',
    '/opt/homebrew/var',
    '/usr/local/var',
];

export function jailProfile({workDir, writes, tools, ports, internet}: JailInput): string {
    const folders = (paths: readonly string[]) => paths.map((file) => `(subpath ${JSON.stringify(file)})`).join(' ');
    return [
        '(version 1)',
        '(allow default)',
        '(deny network-outbound)',
        ...(internet
            ? [
                  '(allow network-outbound (remote ip "*:443"))',
                  '(deny network-outbound (remote ip "localhost:*"))',
                  // Looking up names.
                  '(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
              ]
            : []),
        ...ports.map((port) => `(allow network-outbound (remote ip "localhost:${port}"))`),
        '(deny mach-lookup)',
        // Who the user is, which Node asks.
        '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
        '(deny signal)',
        '(allow signal (target same-sandbox))',
        '(deny process-info* (target others))',
        '(deny file-write*)',
        `(allow file-write* ${folders([...writes, '/dev'])})`,
        `(deny file-read-data ${folders(PRIVATE_DIRS)})`,
        `(allow file-read-data ${folders([workDir, ...tools])})`,
    ].join('\n');
}

/**
 * What of a tool's install to let it read: the folder around its `bin`, for
 * its libraries. Only the file itself when that folder is the home folder or
 * right in it (`~/bin`, `~/.local/bin`), which hold much more than the tool.
 */
export function toolFolder(realFile: string, home: string): string {
    const folder = path.dirname(path.dirname(realFile));
    const below = path.relative(home, folder);
    const isHomeItself = below === '' || below.startsWith('..') || !below.includes(path.sep);
    return isHomeItself ? realFile : folder;
}
