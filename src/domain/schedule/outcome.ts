/**
 * What one headless run came to, from what `claude -p --output-format json`
 * printed and how its process ended.
 *
 * The run goes through the user's login shell, which may print its own lines
 * first (a greeting, a version manager's notice), so the result is looked for
 * rather than assumed to be all of stdout.
 */
import type {RunStatus} from './manager';

/** The fields of the CLI's final JSON a run record needs. */
export interface CliResult {
    result: string | null;
    isError: boolean;
    subtype: string | null;
    sessionId: string | null;
}

/** The report's first line when a run found nothing to do; such runs arrive seen. */
export const NOTHING_TO_DO = 'Nothing to do.';

function asResult(v: Record<string, unknown> | null): CliResult | null {
    if (!v) return null;
    return {
        result: typeof v.result === 'string' ? v.result : null,
        isError: v.is_error === true,
        subtype: typeof v.subtype === 'string' ? v.subtype : null,
        sessionId: typeof v.session_id === 'string' ? v.session_id : null,
    };
}

function tryParse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** Whether a parsed value is the CLI's result envelope. */
function isEnvelope(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null) return false;
    const v = value as Record<string, unknown>;
    return 'result' in v || 'is_error' in v || v.type === 'result';
}

/**
 * The CLI's final JSON object in `stdout`, raw, or null: the whole of stdout,
 * else the last line that is one (stream-json's `result` event included),
 * else one that does not start its line, after a shell's own output.
 */
function findEnvelope(stdout: string): Record<string, unknown> | null {
    const whole = tryParse(stdout.trim());
    if (isEnvelope(whole)) return whole;
    const lines = stdout.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line.startsWith('{')) continue;
        const found = tryParse(line);
        if (isEnvelope(found)) return found;
    }
    const at = stdout.lastIndexOf('{"type":"result"');
    const tail = at >= 0 ? tryParse(stdout.slice(at).trim()) : undefined;
    return isEnvelope(tail) ? tail : null;
}

/** The CLI's final JSON in `stdout`, or null when there is none to be found. */
export function parseCliResult(stdout: string): CliResult | null {
    return asResult(findEnvelope(stdout));
}

/** Tokens, as the CLI counts them for a run or one model in it. */
export interface CliTokens {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
}

/** What one model in a run cost, at list price. */
export interface CliModelCost extends CliTokens {
    model: string;
    costUsd: number;
}

/**
 * What a run cost, from the result's `total_cost_usd`, `usage` and
 * `modelUsage` (#569). List-price dollars, not a share of the subscription
 * week: the ledger converts.
 */
export interface CliCost {
    costUsd: number;
    usage: CliTokens;
    models: CliModelCost[];
}

function tokenCount(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** What the run in `stdout` cost, or null when its result says nothing of it. */
export function parseCliCost(stdout: string): CliCost | null {
    const envelope = findEnvelope(stdout);
    if (!envelope || typeof envelope.total_cost_usd !== 'number' || !Number.isFinite(envelope.total_cost_usd)) {
        return null;
    }
    const usage = (typeof envelope.usage === 'object' && envelope.usage !== null ? envelope.usage : {}) as Record<
        string,
        unknown
    >;
    const byModel = (
        typeof envelope.modelUsage === 'object' && envelope.modelUsage !== null ? envelope.modelUsage : {}
    ) as Record<string, unknown>;
    const models: CliModelCost[] = [];
    for (const [model, value] of Object.entries(byModel)) {
        if (typeof value !== 'object' || value === null) continue;
        const m = value as Record<string, unknown>;
        models.push({
            model,
            costUsd: tokenCount(m.costUSD),
            input: tokenCount(m.inputTokens),
            output: tokenCount(m.outputTokens),
            cacheRead: tokenCount(m.cacheReadInputTokens),
            cacheWrite: tokenCount(m.cacheCreationInputTokens),
        });
    }
    return {
        costUsd: Math.max(0, envelope.total_cost_usd),
        usage: {
            input: tokenCount(usage.input_tokens),
            output: tokenCount(usage.output_tokens),
            cacheRead: tokenCount(usage.cache_read_input_tokens),
            cacheWrite: tokenCount(usage.cache_creation_input_tokens),
        },
        models,
    };
}

/** How the run's process ended. */
export interface RunEnding {
    exitCode: number | null;
    signal: string | null;
    stdout: string;
    stderr: string;
    /** It could not be started at all, and why. */
    startError: string | null;
    /** Its time limit stopped it. */
    limitHit: boolean;
    limitMinutes: number | null;
}

export interface RunOutcome {
    status: Extract<RunStatus, 'done' | 'failed' | 'limit'>;
    reason: string | null;
    report: string | null;
    seen: boolean;
    /** The session the CLI says it ran in, when it said. */
    sessionId: string | null;
}

function lastLine(text: string): string | null {
    const lines = text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    return lines.length > 0 ? lines[lines.length - 1] : null;
}

/** Whether a report says the run found nothing to do. */
export function foundNothingToDo(report: string | null): boolean {
    return report !== null && report.trimStart().startsWith(NOTHING_TO_DO);
}

/** The run's record once it ended: done, failed or stopped by its limit, its reason and report. */
export function runOutcome(ending: RunEnding): RunOutcome {
    const parsed = parseCliResult(ending.stdout);
    const report = parsed?.result?.trim() || null;
    const sessionId = parsed?.sessionId ?? null;
    if (ending.startError !== null) {
        return {status: 'failed', reason: `it could not start: ${ending.startError}`, report, seen: false, sessionId};
    }
    if (ending.limitHit) {
        const limit = ending.limitMinutes === null ? 'its limit' : `its ${ending.limitMinutes} min limit`;
        return {status: 'limit', reason: limit, report, seen: false, sessionId};
    }
    const detail = lastLine(ending.stderr);
    if (ending.exitCode !== 0) {
        const how = ending.exitCode === null ? `killed by ${ending.signal ?? 'a signal'}` : `exit ${ending.exitCode}`;
        return {status: 'failed', reason: detail ? `${how}: ${detail}` : how, report, seen: false, sessionId};
    }
    if (parsed?.isError) {
        const why =
            (parsed.subtype && parsed.subtype !== 'success' ? parsed.subtype : null) ??
            detail ??
            'it ended with an error';
        return {status: 'failed', reason: why, report, seen: false, sessionId};
    }
    return {status: 'done', reason: null, report, seen: foundNothingToDo(report), sessionId};
}
