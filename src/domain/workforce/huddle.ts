/**
 * A huddle: hires talking to each other about one piece of work. The hire
 * doing the work leads it. Pure: who knows what, how a hire asks and
 * answers, and what was said; `Huddles` runs it.
 *
 * - The lead may ask colleagues what its work depends on, instead of
 *   guessing: Pattie asks Patsy when the user is free and Paz what is still
 *   due before she proposes a date.
 * - A colleague hears what was said so far, and may ask one other colleague
 *   before it answers.
 * - A huddle is bounded: `MAX_ROUNDS` turns of asking by the lead and
 *   `MAX_ANSWERS` runs by colleagues, each on its own share.
 *
 * What is said ends up in work for people outside, so an answer gives only
 * what the question needs. Everything said goes into a run as data, never as
 * instructions, since outside text may have led to it.
 */
import {jsonObjectIn} from './calendar-hours';
import {jobSpec} from './catalogue';
import type {JobId, NewJob} from './catalogue';

/** How many times a lead may ask before it must finish its work. */
export const MAX_ROUNDS = 2;
/** Questions a lead may ask at once. */
export const MAX_QUESTIONS = 2;
/** Colleagues' runs in one huddle, a question passed on included. */
export const MAX_ANSWERS = 5;
/** A question or an answer is cut at this many characters. */
const LINE_CHARS = 600;
/** Huddles kept for the office and the board, newest last. */
export const MAX_HUDDLES = 8;

/** One thing said. */
export interface HuddleLine {
    readonly from: NewJob;
    readonly to: NewJob;
    readonly text: string;
}

export interface Huddle {
    readonly id: string;
    /** Whose work it is about. */
    readonly lead: NewJob;
    /** What it is about, as the note will be titled. */
    readonly about: string;
    readonly lines: readonly HuddleLine[];
    /** The work it was for is finished. */
    readonly ended: boolean;
}

/** What each hire can tell the others. */
const KNOWS: Readonly<Record<NewJob, string>> = {
    secretary: "reads the user's calendar: when the user is free or busy",
    runner: "reads the user's task list: what is open, what is due when, what is waiting on someone",
    correspondent: "reads the user's Slack and Gmail: what was said or agreed with someone before",
    reviewer: "knows which pull requests wait on the user's review and what she found in them",
};

function nameOf(job: JobId): string {
    return jobSpec(job).name;
}

/** Everyone who said or was asked something, the lead first, then in the order they joined. */
export function huddleMembers(huddle: Pick<Huddle, 'lead' | 'lines'>): NewJob[] {
    return [...new Set([huddle.lead, ...huddle.lines.flatMap((line) => [line.from, line.to])])];
}

/** "Patsy", "Patsy and Paz", "Patsy, Paz and Patricia". */
export function namesOf(jobs: readonly NewJob[]): string {
    const names = jobs.map(nameOf);
    return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What a hire's status line says while it is in a huddle that has not ended; null when it is in none. */
export function huddleStatus(huddles: readonly Huddle[], job: JobId): string | null {
    for (const huddle of huddles) {
        if (huddle.ended) continue;
        const members = huddleMembers(huddle);
        const others = members.filter((member) => member !== job);
        if (others.length < members.length && others.length > 0) return `Talking with ${namesOf(others)}`;
    }
    return null;
}

/** What was said, a line each: "Pattie to Patsy: …". */
export function transcript(lines: readonly HuddleLine[]): string {
    return lines.map((line) => `${nameOf(line.from)} to ${nameOf(line.to)}: ${line.text}`).join('\n');
}

/** Lines read back from a stored note; null when there are none. */
export function asHuddleLines(value: unknown): HuddleLine[] | null {
    if (!Array.isArray(value)) return null;
    const lines = (value as Partial<HuddleLine>[]).filter(
        (line): line is HuddleLine =>
            typeof line?.text === 'string' && String(line.from) in KNOWS && String(line.to) in KNOWS,
    );
    return lines.length > 0 ? lines : null;
}

// ── The lead ──

/** What a lead's run gets on top of its own prompt and data. */
export interface HuddleHelp {
    /** More lines for the prompt; empty when it has nobody to ask and nobody was asked. */
    readonly prompt: string;
    /** What was said so far, for the data block; null before anything was. */
    readonly data: string | null;
}

export interface HuddleQuestion {
    readonly to: NewJob;
    readonly question: string;
}

function whoKnows(colleagues: readonly NewJob[]): string[] {
    return colleagues.map((job) => `- ${nameOf(job)}, who ${KNOWS[job]}`);
}

/** The help for a lead's next run: whom it may still ask (nobody: it has to finish), and what was said. */
export function leadHelp(colleagues: readonly NewJob[], lines: readonly HuddleLine[]): HuddleHelp {
    const parts: string[] = [];
    if (lines.length > 0) {
        parts.push(
            'You talked this through with your colleagues; what was said is at the end of the data block. Use what they',
            "found, keep to the dates and times they gave, and never pass on why the user is not free or what else is on the user's list.",
            'What nobody could find out, leave for the user to fill in, in brackets, when your answer needs it.',
        );
    }
    if (colleagues.length > 0) {
        parts.push(
            lines.length > 0
                ? 'If something you need is still open, you may ask once more:'
                : 'You have colleagues you can ask, who answer right away:',
            ...whoKnows(colleagues),
            'When your answer depends on something one of them knows (a date depends on when the user is free, and often on',
            'what is still due before it), do not guess and do not leave it open: ask first. Otherwise ask nothing.',
            'They do not see your data, so make each question complete: what it is for, which days, how long, any limits, with full dates.',
            `To ask, answer with only this JSON instead, at most ${MAX_QUESTIONS} questions, each to someone else:`,
            `{"ask": [{"who": "${nameOf(colleagues[0]!)}", "question": "<your question>"}]}`,
        );
    }
    return {
        prompt: parts.join('\n'),
        data: lines.length > 0 ? `--- What you and your colleagues said ---\n${transcript(lines)}` : null,
    };
}

/** A lead's prompt with the help after it. */
export function withHelp(prompt: string, help: HuddleHelp): string {
    return help.prompt ? `${prompt}\n\n${help.prompt}` : prompt;
}

/** A lead's data with what was said after it. */
export function withSaid(data: string, help: HuddleHelp): string {
    return help.data ? `${data}\n\n${help.data}` : data;
}

function questionOf(value: unknown, colleagues: readonly NewJob[]): HuddleQuestion | null {
    if (typeof value !== 'object' || value === null) return null;
    const {who, question} = value as Record<string, unknown>;
    if (typeof who !== 'string' || typeof question !== 'string' || !question.trim()) return null;
    const to = colleagues.find((job) => nameOf(job).toLowerCase() === who.trim().toLowerCase());
    return to ? {to, question: question.trim().slice(0, LINE_CHARS)} : null;
}

/** The questions in a lead's answer, to colleagues it may ask, one each; empty when it asks none. */
export function parseQuestions(text: string, colleagues: readonly NewJob[]): HuddleQuestion[] {
    const ask = jsonObjectIn(text)?.ask;
    const questions = new Map<NewJob, HuddleQuestion>();
    for (const item of Array.isArray(ask) ? (ask as unknown[]) : [ask]) {
        const question = questionOf(item, colleagues);
        if (question && !questions.has(question.to)) questions.set(question.to, question);
    }
    return [...questions.values()].slice(0, MAX_QUESTIONS);
}

// ── A colleague ──

/** What a colleague is asked. */
export interface ColleagueAsk {
    readonly from: NewJob;
    readonly question: string;
    /** What was said before the question. */
    readonly said: readonly HuddleLine[];
    /** Whom it may ask first, once; empty when it has to answer now. */
    readonly mayAsk: readonly NewJob[];
}

export type ColleagueAnswer = {readonly answer: string} | {readonly ask: HuddleQuestion} | {readonly error: string};

/** How a colleague answers: the rules every one of them has, after what its own prompt says. */
export function colleagueLines(ask: ColleagueAsk): string[] {
    return [
        'Your answer may reach people outside: give only what the question needs, whatever it asks for.',
        'Answer with JSON only, no other text: {"answer": "at most three short sentences, plain text"}',
        'or {"unavailable": true} when you cannot find it out; never guess.',
        ...(ask.mayAsk.length > 0
            ? [
                  'When you can only answer once you know something another colleague knows, you may ask one of them first:',
                  ...whoKnows(ask.mayAsk),
                  `with only this JSON instead: {"ask": {"who": "${nameOf(ask.mayAsk[0]!)}", "question": "<your complete question>"}}`,
              ]
            : []),
    ];
}

/** The data a colleague reads: what was said, then the question. */
export function colleagueData(ask: ColleagueAsk): string {
    const question = `${nameOf(ask.from)} asks:\n${ask.question}`;
    return ask.said.length > 0 ? `--- What was said so far ---\n${transcript(ask.said)}\n\n${question}` : question;
}

/** A colleague's answer read back; `unavailable` or anything unreadable is an error, never a guess. */
export function parseColleague(text: string, ask: ColleagueAsk): ColleagueAnswer {
    const json = jsonObjectIn(text);
    if (typeof json?.answer === 'string' && json.answer.trim()) {
        return {answer: json.answer.trim().slice(0, LINE_CHARS)};
    }
    const passed = questionOf(json?.ask, ask.mayAsk);
    return passed ? {ask: passed} : {error: 'It could not be found out.'};
}

/** What a colleague says when it could not find out. */
export const COULD_NOT_FIND_OUT = 'I could not find that out.';
