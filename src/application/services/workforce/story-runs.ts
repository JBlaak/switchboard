/**
 * The runs behind one review story: what turns a PR's facts into a
 * `StoryNote` with a story, or a reason there is none.
 *
 * 1. A run reads the PR in a scratch worktree at its head and tells the
 *    story. After a push the earlier story's session goes on in its own
 *    worktree and reads only what is new; when that worktree is gone, the PR
 *    is read afresh. It may ask her colleagues what the PR does not say
 *    (`Huddles`), and goes on in the same session with their answers.
 * 2. The answer is checked: it parses, and every anchor is a place in the
 *    head commit. If not, the session is told why and answers once more;
 *    after that the PR counts as failed.
 * 3. A second run, in the same worktree but knowing only the claims, tries
 *    to prove each finding wrong. What it cannot vouch for is dropped. When
 *    that run itself fails, so does the story: findings nobody checked are
 *    neither shown nor silently left out.
 * 4. `screenshots` may add pictures, once the story stands.
 *
 * Only the first run is gated by her share. The rest finish what it let
 * through, so a story is never left half checked.
 */
import {
    DEEP_LIMIT_MINUTES,
    DISPROVE_INSTRUCTION,
    DISPROVE_MODEL,
    READ_INSTRUCTION,
    READ_MODEL,
    againInstruction,
    deltaInstruction,
    disproveTask,
    parseVerdicts,
    readingTask,
    saidInstruction,
    withFindings,
    withVerdicts,
} from '../../../domain/workforce/review-prompts';
import {anchorProblems, parseStory, storyAnchors} from '../../../domain/workforce/review-story';
import {withHelp} from '../../../domain/workforce/huddle';
import {needsDeepReview, storyTitle} from '../../../domain/workforce/reviewer';
import type {HuddleLine} from '../../../domain/workforce/huddle';
import type {BugCheck} from '../../../domain/workforce/review-prompts';
import type {BeforeAfter, ReviewStory, StoryNote} from '../../../domain/workforce/review-story';
import type {PreparationFacts} from '../../../domain/workforce/reviewer';
import type {JobId} from '../../../domain/workforce/catalogue';
import type {GitWorkspace} from '../../ports/git-workspace';
import type {Logger} from '../../ports/logger';
import type {Huddling} from './huddles';
import type {WorkerDraftRequest, WorkerDraftResult} from './worker-runs';

const WORKER = 'reviewer';

export interface StoryRunsDeps {
    runs: {draft(request: WorkerDraftRequest): Promise<WorkerDraftResult>};
    memory: {promptBlock(worker: JobId, repo: string | null): string};
    /** Her colleagues, for what a pull request does not say. */
    huddles: Huddling;
    git: Pick<GitWorkspace, 'worktreeRoot' | 'commitSha' | 'blob'>;
    /** What the user asked of the sessions that wrote their PR; none when unknown. */
    asks(repository: string, number: number): Promise<readonly string[]>;
    /** Takes the before and after pictures of a finished story. Absent: a story has none. */
    screenshots?(note: StoryNote): Promise<readonly BeforeAfter[]>;
    log: Logger;
}

export interface StoryRequest {
    /** The note as it stands without a story. */
    readonly note: StoryNote;
    readonly facts: PreparationFacts;
    readonly projectPath: string;
    /** The PR's earlier story, at another head, and its session. */
    readonly before: {readonly note: StoryNote; readonly sessionId: string | null} | null;
    /** The user asked for the full review. */
    readonly deep: boolean;
    /** The user asked for it: her share does not stop it. */
    readonly asked: boolean;
}

export type StoryOutcome =
    | {
          readonly kind: 'story';
          readonly note: StoryNote;
          readonly sessionId: string | null;
          /** What was said with her colleagues for it; null when she asked nobody. */
          readonly huddle: readonly HuddleLine[] | null;
      }
    /** Her share is used up: nothing ran. */
    | {readonly kind: 'refused'; readonly reason: string}
    | {
          readonly kind: 'failed';
          readonly reason: string;
          readonly sessionId: string | null;
          /**
           * `answer`: it ran and what it said cannot be used, so another run would
           * not help. `run`: a run did not finish. `ran-out`: nor would any other now.
           */
          readonly why: FailedWhy;
      };
export type FailedWhy = 'answer' | 'run' | 'ran-out';

/** A run's answer read into `T`, or why not. */
type Read<T> = {readonly ok: true; readonly value: T} | {readonly error: string};
type Answered<T> =
    | {readonly ok: true; readonly value: T; readonly sessionId: string | null; readonly cwd: string}
    | {readonly error: string; readonly why: FailedWhy | 'refused'; readonly sessionId: string | null};

export class StoryRuns {
    constructor(private readonly deps: StoryRunsDeps) {}

    public async prepare(request: StoryRequest): Promise<StoryOutcome> {
        const {facts, note} = request;
        // The last gate before any run: nobody else's code is ever checked out.
        if (!facts.trusted) return {kind: 'failed', reason: 'External author.', sessionId: null, why: 'answer'};

        const first = await this.firstTurn(request);
        const {result, said} = await this.read(storyTitle(note), first.run, first.cwd);
        const told = await this.answer(
            first.run,
            first.cwd,
            (text, cwd) => this.readStory(text, cwd, facts.headSha),
            result,
        );
        if ('error' in told) {
            const {error: reason, why, sessionId} = told;
            return why === 'refused' ? {kind: 'refused', reason} : {kind: 'failed', reason, sessionId, why};
        }

        let story = first.bugs === 'none' ? withFindings(told.value, []) : told.value;
        if (story.findings.length > 0) {
            const checked = await this.disprove(facts, story, told.cwd);
            if ('error' in checked) {
                return {
                    kind: 'failed',
                    reason: `The second check of her findings did not finish: ${checked.error}`,
                    sessionId: told.sessionId,
                    why: checked.why === 'refused' ? 'run' : checked.why,
                };
            }
            story = withVerdicts(story, checked.value);
        }

        const prepared: StoryNote = {...note, worktree: told.cwd, story, notPrepared: null};
        return {
            kind: 'story',
            note: {...prepared, screenshots: await this.takeScreenshots(prepared)},
            sessionId: told.sessionId,
            huddle: said,
        };
    }

    /** What to ask first, and in which folder when it is known already. */
    private async firstTurn({facts, before, projectPath, deep, asked}: StoryRequest): Promise<{
        run: WorkerDraftRequest;
        cwd: string | null;
        bugs: BugCheck;
    }> {
        const goOn = before && !deep ? await this.canGoOn(before, facts.headSha) : null;
        const reviewed = facts.own && facts.automatedReview;
        const bugs: BugCheck = deep ? 'deep' : reviewed ? 'none' : !goOn && needsDeepReview(facts) ? 'deep' : 'default';
        const asks = facts.own ? await this.asks(facts) : [];
        const shared = {
            worker: WORKER,
            model: READ_MODEL,
            systemPrompt: this.deps.memory.promptBlock(WORKER, facts.repository),
            ...(asked ? {ungated: true} : {}),
        } as const;
        if (goOn) {
            const earlier = {headSha: before!.note.headSha, findings: before!.note.story!.findings};
            return {
                run: {
                    ...shared,
                    start: {kind: 'continue', ...goOn},
                    instruction: deltaInstruction(facts, earlier, {bugs, asks}),
                },
                cwd: goOn.cwd,
                bugs,
            };
        }
        const {task, data} = readingTask(facts, {bugs, asks});
        return {
            run: {
                ...shared,
                start: {kind: 'new', projectPath, task, data},
                instruction: READ_INSTRUCTION,
                ...(bugs === 'deep' ? {deep: true, limitMinutes: DEEP_LIMIT_MINUTES} : {}),
            },
            cwd: null,
            bugs,
        };
    }

    /** The earlier story's session and worktree, when both are still there and the head moved since. */
    private async canGoOn(
        before: NonNullable<StoryRequest['before']>,
        headSha: string,
    ): Promise<{sessionId: string; cwd: string} | null> {
        const {note, sessionId} = before;
        if (!sessionId || !note.story || !note.worktree || note.headSha === headSha) return null;
        // Told by its name, which is its own: git answers with links resolved.
        const root = await this.deps.git.worktreeRoot(note.worktree).catch(() => null);
        return root && basename(root) === basename(note.worktree) ? {sessionId, cwd: note.worktree} : null;
    }

    private async asks(facts: PreparationFacts): Promise<readonly string[]> {
        try {
            return await this.deps.asks(facts.repository, facts.number);
        } catch (err) {
            this.deps.log.warn(
                `[workforce] could not search the sessions behind ${where(facts)}:`,
                (err as Error).message,
            );
            return [];
        }
    }

    private disprove(facts: PreparationFacts, story: ReviewStory, cwd: string) {
        const {task, data} = disproveTask(facts, story.findings);
        const run: WorkerDraftRequest = {
            worker: WORKER,
            start: {kind: 'beside', cwd, task, data},
            instruction: DISPROVE_INSTRUCTION,
            model: DISPROVE_MODEL,
            systemPrompt: this.deps.memory.promptBlock(WORKER, facts.repository),
            ungated: true,
        };
        return this.answer(run, cwd, (text): Read<ReadonlyMap<string, string>> => {
            const verdicts = parseVerdicts(text, story.findings);
            return 'error' in verdicts ? verdicts : {ok: true, value: verdicts.stands};
        });
    }

    /**
     * The reading run, asking her colleagues on the way when it needs them:
     * what they say goes to the same session, in the same worktree.
     */
    private async read(
        about: string,
        run: WorkerDraftRequest,
        known: string | null,
    ): Promise<{result: WorkerDraftResult; said: readonly HuddleLine[] | null}> {
        let result: WorkerDraftResult | null = null;
        const done = await this.deps.huddles.work(WORKER, about, async (help) => {
            if (!result) {
                result = await this.deps.runs.draft({...run, instruction: withHelp(run.instruction, help)});
                return result;
            }
            const {sessionId = null, worktree = null} = result;
            const cwd = known ?? worktree;
            if (!sessionId || !cwd) {
                result = {error: 'the session that read it is gone', sessionId};
                return result;
            }
            const next = await this.deps.runs.draft({
                ...run,
                start: {kind: 'continue', sessionId, cwd},
                instruction: saidInstruction(help),
                ungated: true,
            });
            result =
                'error' in next
                    ? {...next, sessionId: next.sessionId ?? sessionId}
                    : {...next, sessionId: next.sessionId ?? sessionId, worktree: cwd};
            return result;
        });
        return {result: result!, said: 'error' in done ? null : done.said};
    }

    /** Run it, unless it ran already, and read its answer; one that cannot be used is asked for once more, with the reason. */
    private async answer<T>(
        run: WorkerDraftRequest,
        known: string | null,
        read: (text: string, cwd: string) => Read<T> | Promise<Read<T>>,
        ran?: WorkerDraftResult,
    ): Promise<Answered<T>> {
        const result = ran ?? (await this.deps.runs.draft(run));
        if ('error' in result) {
            const why = result.refused ? 'refused' : notFinished(result);
            return {error: result.error, why, sessionId: result.sessionId ?? null};
        }
        const {sessionId} = result;
        const cwd = known ?? result.worktree ?? (run.start.kind === 'new' ? run.start.projectPath : run.start.cwd);
        const first = await read(result.text, cwd);
        if ('ok' in first) return {ok: true, value: first.value, sessionId, cwd};
        if (!sessionId) return {error: first.error, why: 'answer', sessionId};

        this.deps.log.info(`[workforce] reviewer's answer could not be used, asking once more: ${first.error}`);
        const again = await this.deps.runs.draft({
            ...run,
            start: {kind: 'continue', sessionId, cwd},
            instruction: againInstruction(first.error),
            ungated: true,
        });
        if ('error' in again) return {error: again.error, why: notFinished(again), sessionId};
        const second = await read(again.text, cwd);
        if ('ok' in second) return {ok: true, value: second.value, sessionId: again.sessionId ?? sessionId, cwd};
        return {error: second.error, why: 'answer', sessionId};
    }

    private async readStory(text: string, cwd: string, headSha: string): Promise<Read<ReviewStory>> {
        const parsed = parseStory(text);
        if ('error' in parsed) return parsed;
        const {git} = this.deps;
        if (!(await git.commitSha(cwd, headSha))) {
            return {error: `The head commit ${headSha} is not in this worktree: fetch it and check it out first.`};
        }
        const lines = new Map<string, number | null>();
        for (const {path} of storyAnchors(parsed.story)) {
            if (lines.has(path)) continue;
            const bytes = await git.blob(cwd, headSha, path);
            lines.set(path, bytes && lineCount(bytes));
        }
        const problems = anchorProblems(parsed.story, (path) => lines.get(path) ?? null);
        return problems.length > 0 ? {error: problems.join('\n')} : {ok: true, value: parsed.story};
    }

    /** Where a screenshot step plugs in: after the story is made and checked, before the note goes up. */
    private async takeScreenshots(note: StoryNote): Promise<readonly BeforeAfter[]> {
        try {
            return (await this.deps.screenshots?.(note)) ?? [];
        } catch (err) {
            this.deps.log.warn(`[workforce] no screenshots of ${where(note)}:`, (err as Error).message);
            return [];
        }
    }
}

function notFinished(result: {readonly ranOut?: true}): FailedWhy {
    return result.ranOut ? 'ran-out' : 'run';
}

function where(pr: {readonly repository: string; readonly number: number}): string {
    return `${pr.repository}#${pr.number}`;
}

function basename(path: string): string {
    return path.replace(/\/+$/, '').split('/').at(-1)!;
}

/** Lines as an editor numbers them: a last one without a newline counts. */
function lineCount(bytes: Uint8Array): number {
    let count = 0;
    for (const byte of bytes) if (byte === 10) count++;
    return bytes.length > 0 && bytes[bytes.length - 1] !== 10 ? count + 1 : count;
}
