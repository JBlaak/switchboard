/**
 * What the user typed to a session, from its transcript: for quoting the ask
 * behind a pull request in their own words. Pure.
 *
 * Tool results, hook and system lines, sub-agents' turns, summaries of a
 * compacted conversation and command echoes are not typed. A slash command
 * counts for its arguments.
 */
import {parseTranscriptLine, summaryFromUserMessage} from './transcript';

interface UserEntry {
    type?: string;
    isMeta?: boolean;
    isSidechain?: boolean;
    isCompactSummary?: boolean;
    message?: {content?: string | readonly {type?: string; text?: string}[]};
}

/** One message at most, and all of them together, in characters. */
const MESSAGE_LIMIT = 1_500;
const TOTAL_LIMIT = 12_000;
/** The first messages hold the ask, so they are kept before the newest. */
const FIRST_KEPT = 4;

/** What was typed in these transcript lines, oldest first. */
export function typedMessages(lines: readonly string[]): string[] {
    return lines.flatMap((line) => {
        // Most lines are not the user's: leave them unparsed.
        if (!line.includes('"user"')) return [];
        const entry = parseTranscriptLine(line) as UserEntry | null;
        if (entry?.type !== 'user' || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return [];
        const content = entry.message?.content;
        const text =
            typeof content === 'string'
                ? content
                : (content ?? [])
                      .filter((block) => block.type === 'text')
                      .map((block) => block.text ?? '')
                      .join('\n');
        const typed = typedText(text);
        return typed ? [typed] : [];
    });
}

function typedText(text: string): string {
    const command = /<command-args>([\s\S]*?)<\/command-args>/.exec(text);
    if (command) return command[1].trim();
    if (!summaryFromUserMessage(text)) return '';
    const plain = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    // What is left that opens with a tag was put there by the CLI or a tool.
    return /^<[a-z][a-z-]*[\s>]|^\[Request interrupted/.test(plain) ? '' : plain;
}

/** The messages cut to what fits in a prompt: the first few, then the newest, in their order. */
export function fitMessages(messages: readonly string[], total = TOTAL_LIMIT): string[] {
    const cut = messages.map((text) => (text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT)}…` : text));
    const first = cut.slice(0, FIRST_KEPT).map((_, i) => i);
    const newest = cut.map((_, i) => i).slice(FIRST_KEPT);
    const kept = new Set<number>();
    let left = total;
    for (const i of [...first, ...newest.reverse()]) {
        if (cut[i].length > left) break;
        left -= cut[i].length;
        kept.add(i);
    }
    return cut.filter((_, i) => kept.has(i));
}
