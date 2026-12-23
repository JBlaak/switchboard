/**
 * Patricia · Reviewer (#575): the `WorkerJob` the worker loop drives.
 *
 * - `look`: one small GitHub search for PRs waiting on the user's review
 *   (no model, so free); the ones in a repository with a local project, not
 *   draft PRs, and not answered at this head yet, are candidates. The search
 *   is kept for `isStale`.
 * - `draft`: a headless draft run (`WorkerRuns.draft`) in a scratch worktree
 *   of that project, with the repository's memory file in its system
 *   prompt. It reads, may run tests, and answers with one review; nothing is
 *   posted. A run that answered no review is not tried again at that head
 *   until Switchboard restarts.
 * - `send`: Yes posts exactly the note's review as the user, and answers the
 *   review's page.
 * - `redraft`: Change continues the draft's session with the instruction.
 * - `answer`: a colleague asks where a pull request stands: from the search and
 *   her notes, with no tools. Her own drafts may ask her colleagues, in the
 *   draft's session.
 * - `isStale`: from the last search (see `reviewStale`).
 *
 * Never approves: drafts are Comment or Request changes, and only Yes posts.
 */
import {
    REVIEW_INSTRUCTION,
    isReviewDraft,
    parseReviewDraft,
    redraftInstruction,
    reviewCandidates,
    reviewDetail,
    reviewSource,
    reviewStale,
    reviewTask,
    reviewTitle,
    reviewsData,
    reviewsPrompt,
    saidInstruction,
} from '../../../domain/workforce/reviewer';
import {colleagueData, colleagueLines, parseColleague, withHelp} from '../../../domain/workforce/huddle';
import type {ColleagueAnswer, ColleagueAsk, HuddleLine} from '../../../domain/workforce/huddle';
import {DRAFT_MODEL} from '../../../domain/workforce/runs';
import type {ReviewDraft, ReviewRequest, ReviewRequests} from '../../../domain/workforce/reviewer';
import type {Note, NoteInput, NoteResult} from '../../../domain/workforce/notes';
import type {JobId} from '../../../domain/workforce/catalogue';
import type {Clock} from '../../ports/clock';
import type {GitHubReviews} from '../../ports/github-reviews';
import type {Logger} from '../../ports/logger';
import type {LookResult, SendResult, WorkCandidate, WorkerJob} from '../../ports/worker-job';
import type {WorkerLook} from '../../ports/worker-look';
import type {HuddleWork, Huddling} from './huddles';
import type {WorkerDraftRequest, WorkerDraftResult} from './worker-runs';

const WORKER = 'reviewer';

export interface ReviewerJobDeps {
    github: GitHubReviews;
    runs: WorkerLook & {draft(request: WorkerDraftRequest): Promise<WorkerDraftResult>};
    /** Her colleagues, for what a pull request does not say. */
    huddles: Huddling;
    memory: {promptBlock(worker: JobId, repo: string | null): string};
    workforce: {
        history(worker: JobId): Note[];
        redrafted(
            id: string,
            draft: unknown,
            detail?: string | null,
            huddle?: readonly HuddleLine[] | null,
        ): NoteResult;
    };
    /** The local project whose origin is this `owner/name`; null when there is none to check it out in. */
    projectFor(repository: string): Promise<string | null>;
    clock: Clock;
    log: Logger;
}

type ReviewRun = {readonly sessionId: string | null; readonly worktree: string | null} & HuddleWork;

/** What a candidate carries to its draft. */
interface ReviewContext {
    readonly request: ReviewRequest;
    readonly projectPath: string;
}

export class ReviewerJob implements WorkerJob {
    public readonly job = WORKER;
    /** The last search that answered, for staleness. */
    private search: (ReviewRequests & {readonly readAt: number}) | null = null;
    /** `key@head` of drafts whose run answered no review: not tried again at that head. */
    private readonly failed = new Set<string>();

    constructor(private readonly deps: ReviewerJobDeps) {}

    public async look(): Promise<LookResult> {
        const read = await this.deps.github.reviewRequests();
        if (!read) return {kind: 'unknown', reason: 'GitHub could not be asked for your review requests'};
        this.search = {...read, readAt: this.deps.clock.now()};

        const projects = new Map<string, string | null>();
        for (const request of read.requests) {
            if (request.isDraft || projects.has(request.repository)) continue;
            projects.set(request.repository, await this.deps.projectFor(request.repository));
        }
        const candidates = reviewCandidates(
            read.requests,
            (repository) => !!projects.get(repository),
            this.deps.workforce.history(WORKER),
        )
            .filter((request) => !this.failed.has(failKey(request)))
            .map((request): WorkCandidate => ({
                source: reviewSource(request),
                title: reviewTitle(request),
                context: {request, projectPath: projects.get(request.repository)!} satisfies ReviewContext,
            }));
        return {kind: 'found', candidates};
    }

    public async draft(candidate: WorkCandidate): Promise<NoteInput | null> {
        const {request, projectPath} = candidate.context as ReviewContext;
        const {task, data} = reviewTask(request);
        const result = await this.review(reviewTitle(request), {
            worker: WORKER,
            start: {kind: 'new', projectPath, task, data},
            instruction: REVIEW_INSTRUCTION,
            systemPrompt: this.deps.memory.promptBlock(WORKER, request.repository),
        });
        const where = `${request.repository}#${request.number}`;
        if ('error' in result) {
            // Refused before it ran (share, cap) is tried again; a run that went wrong is not.
            if (result.sessionId) this.failed.add(failKey(request));
            this.deps.log.warn(`[workforce] reviewer could not draft ${where}: ${result.error}`);
            return null;
        }
        const review = parseReviewDraft(result.text);
        if (!review) {
            this.failed.add(failKey(request));
            this.deps.log.warn(`[workforce] reviewer's draft of ${where} held no review`);
            return null;
        }
        const draft: ReviewDraft = {
            kind: 'review',
            repository: request.repository,
            number: request.number,
            url: request.url,
            author: request.author,
            headSha: request.headSha,
            worktree: result.worktree,
            ...review,
        };
        return {
            worker: WORKER,
            kind: 'prepared',
            title: reviewTitle(request),
            detail: reviewDetail(request, review),
            draft,
            source: reviewSource(request),
            sessionId: result.sessionId,
            huddle: result.said,
        };
    }

    public async send(note: Note): Promise<SendResult> {
        const draft = note.draft;
        if (!isReviewDraft(draft)) return {error: 'This note holds no review to post.'};
        const posted = await this.deps.github.postReview(draft.repository, draft.number, {
            summary: draft.summary,
            verdict: draft.verdict,
            comments: draft.comments,
            headSha: draft.headSha,
        });
        if (!posted.ok) return {error: `Could not post the review: ${posted.reason}`};
        return {ok: true, link: posted.url ?? draft.url};
    }

    public async redraft(note: Note, instruction: string): Promise<void> {
        const draft = note.draft;
        if (!isReviewDraft(draft) || !note.sessionId) {
            this.keep(note, 'its draft session is gone');
            return;
        }
        const cwd = draft.worktree ?? (await this.deps.projectFor(draft.repository));
        if (!cwd) {
            this.keep(note, `there is no local project for ${draft.repository}`);
            return;
        }
        const result = await this.review(note.title, {
            worker: WORKER,
            start: {kind: 'continue', sessionId: note.sessionId, cwd},
            instruction: redraftInstruction(instruction),
            systemPrompt: this.deps.memory.promptBlock(WORKER, draft.repository),
        });
        if ('error' in result) {
            this.keep(note, result.error);
            return;
        }
        const review = parseReviewDraft(result.text);
        if (!review) {
            this.keep(note, 'the new draft held no review');
            return;
        }
        const next: ReviewDraft = {...draft, ...review};
        this.deps.workforce.redrafted(note.id, next, reviewDetail(draft, review), result.said);
    }

    /** A colleague's question about pull requests, from her last search and her notes. */
    public async answer(ask: ColleagueAsk): Promise<ColleagueAnswer> {
        const drafted = this.deps.workforce.history(WORKER).filter((note) => note.state === 'for-you');
        const result = await this.deps.runs.look({
            worker: WORKER,
            prompt: reviewsPrompt(colleagueLines(ask)),
            data: `${reviewsData(this.search?.requests ?? [], drafted)}\n\n${colleagueData(ask)}`,
            model: DRAFT_MODEL,
            tools: [],
        });
        return 'error' in result ? result : parseColleague(result.text, ask);
    }

    /**
     * One review, asking her colleagues on the way when it needs them: what
     * they say goes to the same session, in the same worktree.
     */
    private async review(about: string, first: WorkerDraftRequest): Promise<ReviewRun> {
        let last: WorkerDraftResult | null = null;
        const done = await this.deps.huddles.work(WORKER, about, async (help) => {
            if (last && (!last.sessionId || !last.worktree)) return {error: 'the draft session is gone'};
            last = await this.deps.runs.draft(
                last
                    ? {
                          ...first,
                          start: {kind: 'continue', sessionId: last.sessionId!, cwd: last.worktree!},
                          instruction: saidInstruction(help),
                      }
                    : {...first, instruction: withHelp(first.instruction, help)},
            );
            return last;
        });
        const ran = last as WorkerDraftResult | null;
        const kept = {sessionId: ran?.sessionId ?? null, worktree: ran?.worktree ?? null};
        return 'error' in done ? {error: done.error, ...kept} : {...done, ...kept};
    }

    public isStale(note: Note): Promise<boolean> {
        return Promise.resolve(reviewStale(note, this.search));
    }

    /** A Change that could not be made: the earlier review stays, and the note says why. */
    private keep(note: Note, why: string): void {
        this.deps.log.warn(`[workforce] reviewer could not redraft note ${note.id}: ${why}`);
        this.deps.workforce.redrafted(note.id, note.draft, `Could not redraft (${why}); this is the earlier review.`);
    }
}

function failKey(request: ReviewRequest): string {
    const source = reviewSource(request);
    return `${source.key}@${source.version}`;
}
