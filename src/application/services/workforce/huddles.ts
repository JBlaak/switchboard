/**
 * Runs the hires' huddles (`domain/workforce/huddle.ts`): a hire does its
 * work through `work`, which offers it the colleagues hired beside it, takes
 * its questions to them and lets it finish with what they said.
 *
 * Every run is the hire's own, gated and costed on its own share; a
 * colleague that cannot answer says so and the work goes on without it. On a
 * break nobody new is asked: the lead finishes with what it has.
 *
 * Each line is pushed as it is said, so the office and the board can show
 * it. Nothing here waits for them. Only this run's last few huddles are
 * kept; a note keeps its own.
 */
import {isNewJob, jobSpec} from '../../../domain/workforce/catalogue';
import {
    COULD_NOT_FIND_OUT,
    MAX_ANSWERS,
    MAX_HUDDLES,
    MAX_ROUNDS,
    leadHelp,
    parseQuestions,
} from '../../../domain/workforce/huddle';
import type {JobId, NewJob} from '../../../domain/workforce/catalogue';
import type {
    ColleagueAnswer,
    ColleagueAsk,
    Huddle,
    HuddleHelp,
    HuddleLine,
    HuddleQuestion,
} from '../../../domain/workforce/huddle';
import type {IdGenerator} from '../../ports/ids';
import type {Logger} from '../../ports/logger';
import type {WorkerJob} from '../../ports/worker-job';

export interface HuddlesDeps {
    jobs: {get(job: JobId): WorkerJob | null; registered(): JobId[]};
    isHired: (job: JobId) => boolean;
    breakNow: () => boolean;
    /** Something was said, or a huddle ended. */
    changed: () => void;
    ids: IdGenerator;
    log: Logger;
}

export type HuddleWork =
    | {
          readonly ok: true;
          readonly text: string;
          /** What was said for it; null when the hire asked nobody. */
          readonly said: readonly HuddleLine[] | null;
      }
    | {readonly error: string};

/** A hire's run: its answer's text, or why there is none. */
export type HuddleRun = (
    help: HuddleHelp,
) => Promise<{readonly ok: true; readonly text: string} | {readonly error: string}>;

/** What a job needs of the huddles. */
export interface Huddling {
    work(lead: NewJob, about: string, run: HuddleRun): Promise<HuddleWork>;
}

export class Huddles implements Huddling {
    private huddles: readonly Huddle[] = [];

    constructor(private readonly deps: HuddlesDeps) {}

    /** The last few, oldest first; the ones not ended are going on now. */
    public recent(): readonly Huddle[] {
        return this.huddles;
    }

    /** Do a piece of work, asking colleagues on the way when it needs them. */
    public async work(lead: NewJob, about: string, run: HuddleRun): Promise<HuddleWork> {
        const id = this.deps.ids.newId();
        const said: HuddleLine[] = [];
        const say = (from: NewJob, to: NewJob, text: string): void => {
            said.push({from, to, text});
            this.keep({id, lead, about, lines: [...said], ended: false});
        };
        let runsLeft = MAX_ANSWERS;
        const answerOf = async (ask: ColleagueAsk, to: NewJob): Promise<ColleagueAnswer> => {
            runsLeft--;
            return this.answer(to, ask);
        };
        /** Take one question to a colleague, who may ask one other first. */
        const take = async (question: HuddleQuestion): Promise<void> => {
            const before = [...said];
            say(lead, question.to, question.question);
            const others = runsLeft >= 3 ? this.colleaguesOf(lead).filter((job) => job !== question.to) : [];
            let answer = await answerOf(
                {from: lead, question: question.question, said: before, mayAsk: others},
                question.to,
            );
            if ('ask' in answer) {
                const passed = answer.ask;
                const heard = [...said];
                say(question.to, passed.to, passed.question);
                const third = await answerOf(
                    {from: question.to, question: passed.question, said: heard, mayAsk: []},
                    passed.to,
                );
                say(passed.to, question.to, 'answer' in third ? third.answer : COULD_NOT_FIND_OUT);
                answer = await answerOf(
                    {from: lead, question: question.question, said: [...said], mayAsk: []},
                    question.to,
                );
            }
            say(question.to, lead, 'answer' in answer ? answer.answer : COULD_NOT_FIND_OUT);
        };

        try {
            for (let round = 0; ; round++) {
                const mayAsk =
                    round < MAX_ROUNDS && runsLeft > 0 && !this.deps.breakNow() ? this.colleaguesOf(lead) : [];
                const result = await run(leadHelp(mayAsk, said));
                if ('error' in result) return result;
                const questions = parseQuestions(result.text, mayAsk);
                if (questions.length === 0) return {ok: true, text: result.text, said: said.length > 0 ? said : null};
                for (const question of questions) if (runsLeft > 0) await take(question);
            }
        } finally {
            if (said.length > 0) this.keep({id, lead, about, lines: [...said], ended: true});
        }
    }

    /** The hires that can answer something, but the one asking. */
    private colleaguesOf(lead: NewJob): NewJob[] {
        return this.deps.jobs
            .registered()
            .filter(isNewJob)
            .filter((job) => job !== lead && this.deps.isHired(job) && this.deps.jobs.get(job)?.answer);
    }

    private async answer(job: NewJob, ask: ColleagueAsk): Promise<ColleagueAnswer> {
        let answer: ColleagueAnswer;
        try {
            answer = (await this.deps.jobs.get(job)?.answer?.(ask)) ?? {error: 'cannot answer questions'};
        } catch (err) {
            answer = {error: (err as Error).message};
        }
        if ('error' in answer) {
            this.deps.log.info(`[workforce] ${job} could not answer ${ask.from}: ${answer.error}`);
        } else {
            this.deps.log.info(`[workforce] ${jobSpec(job).name} answered ${jobSpec(ask.from).name}`);
        }
        return answer;
    }

    private keep(huddle: Huddle): void {
        const at = this.huddles.findIndex((one) => one.id === huddle.id);
        this.huddles =
            at === -1
                ? [...this.huddles, huddle].slice(-MAX_HUDDLES)
                : this.huddles.map((one) => (one.id === huddle.id ? huddle : one));
        this.deps.changed();
    }
}
