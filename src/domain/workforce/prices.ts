/**
 * List prices, for what an errand session cost (#569).
 *
 * A `claude -p` run prints its own list-price cost; an errand session (a PTY,
 * no result envelope) only leaves tokens per model in its transcript. Those
 * are priced here, per million tokens, so both end up in the ledger in the
 * same unit. A model not in the table is priced by its family, and an
 * unknown family as Opus: better to stop a worker a little early than late.
 */
import {parseTranscriptLine} from '../session/transcript';
import type {CliCost, CliModelCost, CliTokens} from '../schedule/outcome';

/** Dollars per million tokens. */
export interface ModelPrice {
    readonly input: number;
    readonly output: number;
    /** Writing the prompt cache (5-minute). */
    readonly cacheWrite: number;
    readonly cacheRead: number;
}

const OPUS_5_5: ModelPrice = {input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2};
const OPUS: ModelPrice = {input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5};
const SONNET_5_5: ModelPrice = {input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1};
const SONNET_5: ModelPrice = {input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2};
const SONNET_4: ModelPrice = {input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3};
const HAIKU_5_5: ModelPrice = {input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01};
const HAIKU_4: ModelPrice = {input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1};
const FABLE_5_2: ModelPrice = {input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2};
const FABLE: ModelPrice = {input: 10, output: 50, cacheWrite: 12.5, cacheRead: 1};

/** Model id prefixes, longest first within a family. */
const BY_PREFIX: readonly (readonly [string, ModelPrice])[] = [
    ['claude-opus-5-5', OPUS_5_5],
    ['claude-opus-', OPUS],
    ['claude-sonnet-5-5', SONNET_5_5],
    ['claude-sonnet-5', SONNET_5],
    ['claude-sonnet-4', SONNET_4],
    ['claude-haiku-5-5', HAIKU_5_5],
    ['claude-haiku-4', HAIKU_4],
    ['claude-fable-5-2', FABLE_5_2],
    ['claude-mythos-5-2', FABLE_5_2],
    ['claude-fable-', FABLE],
    ['claude-mythos-', FABLE],
];

/** A family name alone ("haiku", "sonnet[1m]"), as `--model` takes it. */
const BY_FAMILY: readonly (readonly [string, ModelPrice])[] = [
    ['haiku', HAIKU_5_5],
    ['sonnet', SONNET_5_5],
    ['opus', OPUS_5_5],
    ['fable', FABLE_5_2],
    ['mythos', FABLE_5_2],
];

/** The list price of a model by its id or family; Opus when unknown. */
export function priceOf(model: string | null): ModelPrice {
    const id = (model ?? '').toLowerCase();
    for (const [prefix, price] of BY_PREFIX) if (id.startsWith(prefix)) return price;
    for (const [family, price] of BY_FAMILY) if (id.includes(family)) return price;
    return OPUS_5_5;
}

/** What these tokens cost a model, in dollars. */
export function tokensCost(model: string | null, tokens: CliTokens): number {
    const price = priceOf(model);
    return (
        (tokens.input * price.input +
            tokens.output * price.output +
            tokens.cacheWrite * price.cacheWrite +
            tokens.cacheRead * price.cacheRead) /
        1_000_000
    );
}

/** The model the CLI writes for a turn it made up itself (an error, an interruption). */
const SYNTHETIC_MODEL = '<synthetic>';

function count(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * What a session cost from its transcript lines: every assistant message's
 * usage, subagent turns included, priced per model.
 *
 * The CLI writes one entry per content block of a message, each carrying the
 * same usage under the same message id; a message is counted once, by its
 * last entry. Lines that do not parse (a cut-off tail) count for nothing.
 */
export function transcriptCost(lines: readonly string[]): CliCost {
    const byMessage = new Map<string, {model: string; tokens: CliTokens}>();
    let anonymous = 0;
    for (const line of lines) {
        const entry = parseTranscriptLine(line) as {type?: unknown; message?: unknown} | null;
        if (!entry || entry.type !== 'assistant') continue;
        const message = entry.message as {id?: unknown; model?: unknown; usage?: Record<string, unknown>} | null;
        if (!message || typeof message !== 'object' || !message.usage || typeof message.usage !== 'object') continue;
        const model = typeof message.model === 'string' && message.model ? message.model : 'unknown';
        if (model === SYNTHETIC_MODEL) continue;
        const usage = message.usage;
        const tokens: CliTokens = {
            input: count(usage.input_tokens),
            output: count(usage.output_tokens),
            cacheRead: count(usage.cache_read_input_tokens),
            cacheWrite: count(usage.cache_creation_input_tokens),
        };
        const key = typeof message.id === 'string' && message.id ? message.id : `#${++anonymous}`;
        byMessage.set(key, {model, tokens});
    }

    const models = new Map<string, CliModelCost>();
    const total: CliTokens = {input: 0, output: 0, cacheRead: 0, cacheWrite: 0};
    for (const {model, tokens} of byMessage.values()) {
        const row = models.get(model) ?? {model, costUsd: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0};
        row.input += tokens.input;
        row.output += tokens.output;
        row.cacheRead += tokens.cacheRead;
        row.cacheWrite += tokens.cacheWrite;
        models.set(model, row);
        total.input += tokens.input;
        total.output += tokens.output;
        total.cacheRead += tokens.cacheRead;
        total.cacheWrite += tokens.cacheWrite;
    }
    const rows = [...models.values()].map((row) => ({...row, costUsd: tokensCost(row.model, row)}));
    return {costUsd: rows.reduce((sum, row) => sum + row.costUsd, 0), usage: total, models: rows};
}
