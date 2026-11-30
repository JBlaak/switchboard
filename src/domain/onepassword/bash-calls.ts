/**
 * The Bash calls a session has running, from its own tool hooks: what the
 * Touch ID panel says about why the session runs an `op` or an `ssh`. Display
 * only; nothing here holds or changes a call. Ported from Tern
 * (nhaarman/tern, `sessions/domain/bash-calls.ts`).
 */

/** A Bash call that runs: what the CLI forwarded of its `tool_input`. */
export interface BashCall {
    /** The CLI's id of the call, which its PostToolUse carries too; '' when the hook gave none. */
    toolUseId: string;
    command: string;
    /** What Claude said the call does; undefined when it gave none, or only blanks. */
    description: string | undefined;
    /** The subagent that runs it; undefined for the session's own call. */
    agent: string | undefined;
    /** It runs in the background: its PostToolUse came at once, and nothing tells when its process ends. */
    background: boolean;
    /** Claude's last sentence before the call, kept only for a call without a description. */
    sentence: string | undefined;
}

/** A tool hook of one session, as the Bash hooks post it. */
export interface BashHookEvent {
    event: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure';
    toolUseId: string;
    command: string;
    description: string | undefined;
    agent: string | undefined;
    background: boolean;
    /** The session's transcript, for Claude's last sentence. */
    transcriptPath: string | null;
}

/** The background calls kept: the oldest go first, since no hook tells that one ended. */
const MOST_BACKGROUND = 8;

/**
 * A Bash hook's body, or null for anything else. The CLI posts PreToolUse,
 * PostToolUse and PostToolUseFailure for Bash to the same route.
 */
export function parseBashHook(body: unknown): BashHookEvent | null {
    if (!isRecord(body) || body.tool_name !== 'Bash') return null;
    const event = body.hook_event_name;
    if (event !== 'PreToolUse' && event !== 'PostToolUse' && event !== 'PostToolUseFailure') return null;
    const input = isRecord(body.tool_input) ? body.tool_input : {};
    const description = typeof input.description === 'string' ? input.description.replace(/\s+/g, ' ').trim() : '';
    return {
        event,
        toolUseId: typeof body.tool_use_id === 'string' ? body.tool_use_id : '',
        command: typeof input.command === 'string' ? input.command : '',
        description: description === '' ? undefined : description,
        agent: typeof body.agent_id === 'string' && body.agent_id !== '' ? body.agent_id : undefined,
        background: input.run_in_background === true,
        transcriptPath: typeof body.transcript_path === 'string' ? body.transcript_path : null,
    };
}

/**
 * The Bash calls one session has open, oldest first. A PostToolUse closes the
 * call with its id, else the open call of the same command, else the oldest:
 * calls run in parallel and end in any order.
 */
export class BashCalls {
    private open: BashCall[] = [];

    public started(event: BashHookEvent, sentence: string | undefined): void {
        this.open.push({
            toolUseId: event.toolUseId,
            command: event.command,
            description: event.description,
            agent: event.agent,
            background: false,
            sentence: event.description === undefined ? sentence : undefined,
        });
    }

    public ended(event: BashHookEvent): void {
        const open = this.open.filter((call) => call.agent === event.agent && !call.background);
        const call =
            (event.toolUseId ? open.find((candidate) => candidate.toolUseId === event.toolUseId) : undefined) ??
            open.find((candidate) => candidate.command === event.command) ??
            open[0];
        if (!call) return;
        if (event.background) {
            // It returns at once and its process runs on, so it stays until the turn moves on from it.
            call.background = true;
            const backgrounds = this.open.filter((kept) => kept.background);
            const dropped = new Set(backgrounds.slice(0, Math.max(0, backgrounds.length - MOST_BACKGROUND)));
            this.open = this.open.filter((kept) => !dropped.has(kept));
        } else {
            this.open.splice(this.open.indexOf(call), 1);
        }
    }

    /** A subagent stopped: its calls are over. */
    public agentStopped(agent: string): void {
        this.open = this.open.filter((call) => call.agent !== agent);
    }

    /** A turn started or ended: no foreground call runs, though an Esc fires no PostToolUse for the one it stopped. */
    public turnMoved(): void {
        this.open = this.open.filter((call) => call.background);
    }

    public get size(): number {
        return this.open.length;
    }

    /**
     * The call that probably runs `process` (an `op` or an `ssh` command
     * line): the newest whose command holds the process's own arguments, else
     * the newest whose command names the program, else the newest running.
     * That keeps the rows of several waiting processes of one session apart,
     * as far as the calls run them directly.
     */
    public running(process: string): BashCall | undefined {
        const [program = '', ...args] = process.split(/\s+/).filter((part) => part !== '');
        const name = program.slice(program.lastIndexOf('/') + 1);
        const own = args.length > 0 ? [name, ...args].join(' ') : undefined;
        const newest = [...this.open].reverse();
        const direct = own ? newest.find((call) => call.command.replace(/\s+/g, ' ').includes(own)) : undefined;
        return (
            direct ??
            newest.find((call) => namesProgram(call.command, name)) ??
            newest.find((call) => name === 'ssh' && namesSshTool(call.command)) ??
            newest[0]
        );
    }
}

function namesProgram(command: string, program: string): boolean {
    return new RegExp(String.raw`(?<![\w./-])${program}(?![\w-])`).test(command);
}

/** git, scp, rsync and the like run `ssh` beneath them. */
function namesSshTool(command: string): boolean {
    return /(?<![\w./-])(?:git|scp|sftp|rsync|ssh-copy-id|mosh)(?![\w-])/.test(command);
}

/** The last sentence of a text Claude wrote, or undefined for a blank one. */
export function lastSentence(text: string): string | undefined {
    const sentences = text
        .split(/\n+|(?<=[.!?:])\s+/)
        .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
        .filter((sentence) => sentence !== '');
    return sentences.at(-1);
}

/**
 * Claude's last sentence in a transcript's tail: the last text block of the
 * newest assistant message that has one, as long as no user prompt came after
 * it. Lines that do not parse (the tail's first may be cut) are skipped.
 */
export function lastSentenceInTranscript(lines: readonly string[]): string | undefined {
    for (let index = lines.length - 1; index >= 0; index--) {
        let record: unknown;
        try {
            record = JSON.parse(lines[index]!);
        } catch {
            continue;
        }
        if (!isRecord(record) || !isRecord(record.message)) continue;
        const content = record.message.content;
        if (record.type === 'user') {
            // A prompt the user typed ends the search; a tool result does not.
            if (typeof content === 'string') return undefined;
            if (Array.isArray(content) && content.some((block) => isRecord(block) && block.type === 'text')) {
                return undefined;
            }
            continue;
        }
        if (record.type !== 'assistant' || !Array.isArray(content)) continue;
        const texts = content.filter(
            (block): block is {type: 'text'; text: string} =>
                isRecord(block) && block.type === 'text' && typeof block.text === 'string',
        );
        const sentence = texts.length > 0 ? lastSentence(texts[texts.length - 1]!.text) : undefined;
        if (sentence) return sentence;
    }
    return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
