/**
 * The `.env` a PR's app runs on while its pictures are taken: `.env.example`
 * with every address, key and account of another service blank, a database of
 * its own, and mail, queue and broadcasting going nowhere. Pure.
 *
 * The project's own `.env` is never read.
 */

export type ScreenDatabase =
    | {readonly kind: 'sqlite'; readonly file: string}
    | {readonly kind: 'mysql'; readonly port: number; readonly name: string; readonly password: string};

export interface ScreenEnvInput {
    /** `.env.example`; empty when there is none. */
    readonly example: string;
    /** The texts of `config/*.php`, whose defaults may name a service too. */
    readonly config: readonly string[];
    readonly extra: Readonly<Record<string, string>>;
    readonly url: string;
    /** `base64:…`. */
    readonly key: string;
    readonly database: ScreenDatabase;
}

const SERVICE_NAME =
    /(^|_)(URL|URI|HOST|HOSTS|ENDPOINT|DSN|KEY|TOKEN|SECRET|PASSWORD|PASS|USER|USERNAME|LOGIN|WEBHOOK|BUCKET|CREDENTIALS|ID|EMAIL|CHANNEL)(_|$)/;
const SERVICE_VALUE = /:\/\/|@|\b\d{1,3}(\.\d{1,3}){3}\b/;

/** Set last, so neither the example nor the settings can point the app at something real. */
function fixed({url, key, database}: ScreenEnvInput): Record<string, string> {
    return {
        // `local`, not `production`: demo seeders check for it.
        APP_ENV: 'local',
        APP_DEBUG: 'false',
        APP_KEY: key,
        APP_URL: url,
        ASSET_URL: '',
        FORCE_HTTPS: 'false',
        DB_URL: '',
        DATABASE_URL: '',
        DB_SOCKET: '',
        ...(database.kind === 'sqlite'
            ? {DB_CONNECTION: 'sqlite', DB_DATABASE: database.file, DB_HOST: '', DB_USERNAME: '', DB_PASSWORD: ''}
            : {
                  DB_CONNECTION: 'mysql',
                  DB_DATABASE: database.name,
                  DB_HOST: '127.0.0.1',
                  DB_PORT: String(database.port),
                  DB_USERNAME: 'root',
                  DB_PASSWORD: database.password,
              }),
        // Both the names of Laravel 11 and later, and the older ones.
        CACHE_STORE: 'file',
        CACHE_DRIVER: 'file',
        SESSION_DRIVER: 'file',
        SESSION_DOMAIN: 'null',
        SESSION_SECURE_COOKIE: 'false',
        QUEUE_CONNECTION: 'null',
        QUEUE_DRIVER: 'null',
        MAIL_MAILER: 'log',
        MAIL_DRIVER: 'log',
        BROADCAST_CONNECTION: 'log',
        BROADCAST_DRIVER: 'log',
        SCOUT_DRIVER: 'null',
        FILESYSTEM_DISK: 'local',
        FILESYSTEM_DRIVER: 'local',
        LOG_CHANNEL: 'single',
        INERTIA_SSR_ENABLED: 'false',
        DEBUGBAR_ENABLED: 'false',
        TELESCOPE_ENABLED: 'false',
    };
}

export function screenEnv(input: ScreenEnvInput): Record<string, string> {
    const values: Record<string, string> = {};
    // Laravel's own `AUTH_PASSWORD_BROKER` and the like name no service.
    const isService = (name: string, value: string) =>
        !name.startsWith('AUTH_') && (SERVICE_NAME.test(name) || SERVICE_VALUE.test(value));
    for (const text of input.config) {
        for (const [, name, value] of text.matchAll(/env\(\s*['"](\w+)['"](?:\s*,\s*['"]([^'"]*)['"])?/g)) {
            if (isService(name!, value ?? '')) values[name!] = '';
        }
    }
    for (const line of input.example.split('\n')) {
        const match = /^\s*(?:export\s+)?(\w+)\s*=\s*(.*?)\s*$/.exec(line);
        if (!match) continue;
        const [, name, raw] = match;
        const value = /^(["'])(.*?)\1/.exec(raw!)?.[2] ?? raw!.replace(/\s+#.*$/, '');
        values[name!] = isService(name!, value) ? '' : value;
    }
    return {...values, ...input.extra, ...fixed(input)};
}

/** As a `.env` file; `${OTHER}` in a value keeps working. */
export function envFile(values: Readonly<Record<string, string>>): string {
    return Object.entries(values)
        .map(
            ([name, value]) =>
                `${name}=${/^[\w.:/+=-]*$/.test(value) ? value : `"${value.replace(/["\\]/g, '\\$&')}"`}\n`,
        )
        .join('');
}
