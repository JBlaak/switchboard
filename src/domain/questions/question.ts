/**
 * The questions Claude asks with its AskUserQuestion tool, and the hook that
 * lets Switchboard answer them.
 *
 * A Claude session runs the plain CLI in a PTY, so the only seam into a
 * question is a PreToolUse hook. Switchboard passes one per launch with
 * `--settings`: an `http` hook that posts the tool input to a server in the
 * main process and waits. Answering means replying with the tool input plus an
 * `answers` map; the CLI then never shows its own prompt. Not answering in time
 * makes the CLI give up on the hook and ask in the terminal, as it always did.
 *
 * The same settings carry notice hooks for the rounds a grilling session
 * writes out as text (`domain/grill/`): Stop, which ends a turn and names the
 * transcript holding it; UserPromptSubmit, which carries the prompt that went
 * in; and SubagentStart and SubagentStop, which say a research agent began or
 * finished. None is held: the server answers them at once.
 */
import {ONEPASSWORD_HOOK_STATUS, ONEPASSWORD_HOOK_TIMEOUT_SECONDS} from '../onepassword/heads-up';

/** One choice on a question. */
export interface QuestionOption {
    /**
     * What the option says, and what goes back to Claude when it is picked.
     * Claude marks the one it would pick with a trailing "(Recommended)"; that
     * suffix stays in the label sent back and is only stripped for display.
     */
    label: string;
    /** May be empty: Claude is asked for one but does not always give it. */
    description: string;
    /** Optional mockup or code shown beside the option; not rendered yet. */
    preview?: string;
}

export interface Question {
    /**
     * The question, and the key its answer is sent back under. For an
     * AskUserQuestion it may be the asked text cut short (`splitQuestion`);
     * `questionHookResponse` keys the answer by the full text again.
     */
    question: string;
    /** A chip-sized label (12 characters at most). May be empty. */
    header: string;
    options: QuestionOption[];
    multiSelect: boolean;
    /**
     * More about the question, as plain text, shown under it: a grilling
     * round's reasoning, or what an AskUserQuestion wrote after a blank line
     * (`splitQuestion`).
     */
    detail?: string;
}

/** What a hook request carried, once checked. */
export interface AskedQuestions {
    toolUseId: string;
    questions: Question[];
    /**
     * The tool input exactly as received. The hook's answer replaces the whole
     * input, so it is echoed back with `answers` added, never rebuilt.
     */
    toolInput: Record<string, unknown>;
}

/** Question text → the answer: an option label, labels joined with ", ", or free text. */
export type Answers = Record<string, string>;

/**
 * Where a set came from: an AskUserQuestion call held on the hook, or a
 * grilling round written out in a reply, which is answered by typing.
 */
export type QuestionsSource = 'ask' | 'grill';

/** A set of questions a session is blocked on, as the renderer sees it. */
export interface PendingQuestions {
    /** The session's current id (what the renderer knows it as). */
    sessionId: string;
    /** The tool call's id; for a grilling round, one made up for it. */
    toolUseId: string;
    source: QuestionsSource;
    questions: Question[];
    /** Epoch ms the hook request arrived. */
    askedAt: number;
    /**
     * Epoch ms the CLI gives up on the hook and asks in the terminal instead;
     * null for a grilling round, which waits at the prompt for as long as it takes.
     */
    deadline: number | null;
}

/**
 * How a pending set ended: answered from Switchboard, or withdrawn because the
 * hook request went away (timed out, session stopped, CLI interrupted).
 */
export type QuestionsOutcome = 'answered' | 'withdrawn';

export interface QuestionsSettled {
    sessionId: string;
    toolUseId: string;
    outcome: QuestionsOutcome;
    /** Where an answer came from (#194): the Mac's panel or a paired phone. Absent when withdrawn. */
    answeredOn?: 'mac' | 'phone';
}

/** How long the CLI waits on the hook before asking in the terminal. */
export const QUESTION_HOOK_TIMEOUT_SECONDS = 600;

/** The CLI shows this in its spinner while the hook waits. */
export const QUESTION_HOOK_STATUS = 'Waiting for your answer in Switchboard';

/** How long the CLI waits on the notice hooks (Stop, UserPromptSubmit, Subagent*), which are answered at once. */
export const NOTICE_HOOK_TIMEOUT_SECONDS = 10;

/** The header carrying the per-run secret, so only our own sessions can post. */
export const QUESTION_HOOK_TOKEN_HEADER = 'X-Switchboard-Token';

/**
 * Check a hook request body and pull out the questions.
 *
 * Null for anything that is not an AskUserQuestion PreToolUse call with at
 * least one well-formed question (a question string and two or more labelled
 * options). Missing `header`/`description` become empty strings and a missing
 * `multiSelect` is false, since the CLI does not always send them.
 */
export function parseQuestionHookInput(body: unknown): AskedQuestions | null {
    if (!isRecord(body)) return null;
    if (body.hook_event_name !== 'PreToolUse' || body.tool_name !== 'AskUserQuestion') return null;
    const toolInput = body.tool_input;
    if (!isRecord(toolInput) || !Array.isArray(toolInput.questions)) return null;

    const questions: Question[] = [];
    for (const raw of toolInput.questions) {
        const question = parseQuestion(raw);
        if (!question) return null;
        questions.push(question);
    }
    if (questions.length === 0) return null;

    const toolUseId = typeof body.tool_use_id === 'string' ? body.tool_use_id : '';
    return {toolUseId, questions, toolInput};
}

function parseQuestion(raw: unknown): Question | null {
    if (!isRecord(raw) || typeof raw.question !== 'string' || !raw.question.trim()) return null;
    if (!Array.isArray(raw.options)) return null;
    const options: QuestionOption[] = [];
    for (const option of raw.options) {
        if (!isRecord(option) || typeof option.label !== 'string' || !option.label.trim()) return null;
        options.push({
            label: option.label,
            description: typeof option.description === 'string' ? option.description : '',
            ...(typeof option.preview === 'string' ? {preview: option.preview} : {}),
        });
    }
    if (options.length < 2) return null;
    const {question, detail} = splitQuestion(raw.question);
    return {
        question,
        header: typeof raw.header === 'string' ? raw.header : '',
        options,
        multiSelect: raw.multiSelect === true,
        ...(detail ? {detail} : {}),
    };
}

/**
 * Claude is asked (QUESTION_LAYOUT_INSTRUCTIONS) to write the bare question
 * first and any background after a blank line. The part before the first
 * blank line is the question; the rest is its detail. A question without a
 * blank line, or with nothing on one side of it, stays whole.
 */
export function splitQuestion(text: string): {question: string; detail?: string} {
    const blank = /\n[ \t]*\n/.exec(text);
    if (!blank) return {question: text};
    const question = text.slice(0, blank.index).trim();
    const detail = text.slice(blank.index + blank[0].length).trim();
    return question && detail ? {question, detail} : {question: text};
}

/**
 * How to write an AskUserQuestion so Switchboard can split it, for the MCP
 * server's instructions: the server is the one place Switchboard can speak to
 * every session's system prompt.
 */
export const QUESTION_LAYOUT_INSTRUCTIONS =
    'Switchboard shows your AskUserQuestion questions on a card. When a question needs background (what you ' +
    'found, the trade-off, why it matters), write the bare question first, one or two lines ending in "?", then ' +
    'a blank line, then the background. Switchboard shows the part before the blank line as the question and the ' +
    'rest as supporting text under it. Keep short questions as one line.';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The JSON a hook replies with to answer the questions.
 *
 * `{ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision:
 * 'allow', permissionDecisionReason: 'Answered in Switchboard', updatedInput:
 * { ...toolInput, answers } } }` — `allow` alone is not enough for this tool,
 * the CLI needs the answers in `updatedInput`.
 */
export function questionHookResponse(toolInput: Record<string, unknown>, answers: Answers): Record<string, unknown> {
    return {
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'allow',
            permissionDecisionReason: 'Answered in Switchboard',
            updatedInput: {...toolInput, answers: keyedByAskedText(toolInput, answers)},
        },
    };
}

/**
 * The answers keyed by each question's full text, as the CLI asked it. They
 * come in keyed by the question as shown, which `splitQuestion` may have cut
 * short; a key that matches no asked question is passed on as it is.
 */
function keyedByAskedText(toolInput: Record<string, unknown>, answers: Answers): Answers {
    const asked = Array.isArray(toolInput.questions) ? toolInput.questions : [];
    const fullText = new Map<string, string>();
    for (const raw of asked) {
        if (!isRecord(raw) || typeof raw.question !== 'string') continue;
        const shown = splitQuestion(raw.question).question;
        if (!fullText.has(shown)) fullText.set(shown, raw.question);
    }
    return Object.fromEntries(Object.entries(answers).map(([shown, answer]) => [fullText.get(shown) ?? shown, answer]));
}

/** Where one session's hooks post to. */
export interface QuestionHookUrls {
    /** AskUserQuestion, held until answered. */
    ask: string;
    /** The end of each turn, to look for a grilling round. */
    stop: string;
    /** A prompt submitted, which ends any grilling round still waiting (unless it is one of Switchboard's asks). */
    prompt: string;
    /** A subagent starting or stopping, for the grilling card's "agents running". */
    subagent: string;
    /**
     * Bash calls, held for the 1Password heads-up when they will reach it
     * (`domain/onepassword/heads-up.ts`). Only the Mac has the pop-up, so a
     * VM's agent leaves it out.
     */
    onePassword?: string;
}

/**
 * The `--settings` value that installs the hooks for one session.
 *
 * A PreToolUse hook matched to AskUserQuestion only, of type `http`, posting to
 * `urls.ask` with the token header, a `statusMessage` of QUESTION_HOOK_STATUS
 * and a `timeout` of QUESTION_HOOK_TIMEOUT_SECONDS; Stop and UserPromptSubmit
 * hooks posting to `urls.stop` and `urls.prompt`, and SubagentStart and
 * SubagentStop hooks both posting to `urls.subagent`, all quietly and briefly. With `urls.onePassword`, a second PreToolUse hook matched to Bash
 * posts there, with ONEPASSWORD_HOOK_STATUS and ONEPASSWORD_HOOK_TIMEOUT_SECONDS;
 * the server answers a call that will not reach 1Password at once. Hooks merge
 * with the user's own settings rather than replacing them.
 */
export function questionHookSettings(urls: QuestionHookUrls, token: string): string {
    const headers = {[QUESTION_HOOK_TOKEN_HEADER]: token};
    const notice = (url: string) => [{hooks: [{type: 'http', url, headers, timeout: NOTICE_HOOK_TIMEOUT_SECONDS}]}];
    return JSON.stringify({
        hooks: {
            PreToolUse: [
                {
                    matcher: 'AskUserQuestion',
                    hooks: [
                        {
                            type: 'http',
                            url: urls.ask,
                            headers,
                            statusMessage: QUESTION_HOOK_STATUS,
                            timeout: QUESTION_HOOK_TIMEOUT_SECONDS,
                        },
                    ],
                },
                ...(urls.onePassword
                    ? [
                          {
                              matcher: 'Bash',
                              hooks: [
                                  {
                                      type: 'http',
                                      url: urls.onePassword,
                                      headers,
                                      statusMessage: ONEPASSWORD_HOOK_STATUS,
                                      timeout: ONEPASSWORD_HOOK_TIMEOUT_SECONDS,
                                  },
                              ],
                          },
                      ]
                    : []),
            ],
            Stop: notice(urls.stop),
            UserPromptSubmit: notice(urls.prompt),
            SubagentStart: notice(urls.subagent),
            SubagentStop: notice(urls.subagent),
        },
    });
}
