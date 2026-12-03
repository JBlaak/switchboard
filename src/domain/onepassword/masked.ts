/**
 * Text with whatever looks like a secret replaced by `••••`, for the Touch ID
 * panel: a command or Claude's own words may carry a token, and the panel is
 * on screen over every app. Taken from Tern's notifications (nhaarman/tern,
 * `notifications/domain/masked.ts`).
 */

const MASK = '••••';

/** Tokens known by their prefix: GitHub, OpenAI and Anthropic, Slack, AWS, GitLab, npm. */
const PREFIXED_TOKENS =
    /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{8,}|xox[abposr]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,})\b/g;
/** An `Authorization:` header's value, up to its closing quote. */
const AUTHORIZATION = /(Authorization:\s*)[^'"\n]+/gi;
const BEARER = /\b(Bearer\s+)(?!••••)\S+/g;
/** `NAME=value` where the name says it holds a secret, quoted or not. */
const SECRET_ASSIGNMENT =
    /\b([A-Za-z_][A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PASS|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|AUTH)[A-Za-z0-9_]*)=(?:"[^"]*"|'[^']*'|\S+)/gi;
/** `--password value`, `--token=value` and their kind. */
const SECRET_FLAG =
    /(?<=^|\s)(--(?:password|passwd|pass|token|secret|api-key|apikey|auth|access-token|key)(?:=|\s+))(?!-)\S+/gi;
/** A mysql-family command up to the next pipe or `;`/`&`: the only place `-p` takes a password. */
const MYSQL_COMMAND = /\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n|;&]*/g;
/** `-pvalue` or `-p value` inside such a command, unless the value is a path. */
const MYSQL_PASSWORD = /(?<=^|\s)-p(?:(?=[^\s-])|(\s+)(?![-./~]))\S+/g;
/** `scheme://user:password@host`: the userinfo goes; scheme and host stay. */
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]*:[^\s/]*@/gi;
/** `curl -u user:password`, `-uuser:password` and `--user user:password`. */
const CURL_USER = /(?<=^|\s)(-u\s*|--user[=\s]\s*)[^\s:]*:\S+/g;
/** A header whose name ends in `-key`, `-token` or `-secret` (or `apikey`), up to its first space or quote. */
const KEY_HEADER = /\b([A-Za-z0-9-]*(?:-(?:key|token|secret)|apikey):\s*)[^\s'"]+/gi;
const LONG_HEX = /\b[0-9a-fA-F]{32,}\b/g;
const LONG_BASE64 = /[A-Za-z0-9+_-]{32,}={0,2}/g;

export function masked(text: string): string {
    return text
        .replace(PREFIXED_TOKENS, MASK)
        .replace(AUTHORIZATION, `$1${MASK}`)
        .replace(BEARER, `$1${MASK}`)
        .replace(SECRET_ASSIGNMENT, `$1=${MASK}`)
        .replace(SECRET_FLAG, `$1${MASK}`)
        .replace(URL_CREDENTIALS, `$1${MASK}@`)
        .replace(CURL_USER, `$1${MASK}`)
        .replace(KEY_HEADER, `$1${MASK}`)
        .replace(MYSQL_COMMAND, (command) =>
            command.replace(MYSQL_PASSWORD, (_, space: string | undefined) => `-p${space ?? ''}${MASK}`),
        )
        .replace(LONG_HEX, MASK)
        .replace(LONG_BASE64, (run) => (/\d/.test(run) && /[A-Z]/.test(run) && /[a-z]/.test(run) ? MASK : run));
}

/** `text` cut to `longest` characters, ending in "…" when it was longer. */
export function cut(text: string, longest: number): string {
    return text.length <= longest ? text : `${text.slice(0, longest - 1).trimEnd()}…`;
}
