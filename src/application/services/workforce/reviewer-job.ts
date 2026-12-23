/**
 * Patricia · Reviewer (#575): the `WorkerJob` the worker loop drives. She
 * prepares each PR waiting on the user as a review story (`review-story.ts`),
 * one note per PR, or per stack for its bottom PR.
 *
 * - `look`: the user's open PRs (the read Not landed shares) and one small
 *   search for review requests, then one read of the facts of those that may
 *   need preparing (`FACTS_PER_LOOK`). No model, so it goes on when her share
 *   is used up.
 *   - An own PR is prepared once `notReady` finds nothing; until then its
 *     reason is kept for the board (`held`).
 *   - A review request is prepared as soon as it is seen.
 *   - Either goes up without a story when it waited `REQUEST_WAIT_MS`: her
 *     share is used up, or others were first. It gets its story later.
 *   - Notes that never get a run: an external author, no local project, and
 *     a request nothing happened on for a week.
 * - `draft`: the runs (`StoryRuns`). One that failed goes up as such and is
 *   not tried again at that head unless the user asks.
 * - After a push the note stays; ten quiet minutes later the same session
 *   reads what is new and the note is brought up to date.
 * - `prepare`: the user asks for it now, also when idle or out of share.
 * - `isStale`: merged, closed, landed, or no longer asking for the review.
 *   Notes of before the stories (`kind: 'review'`) go at the first sweep.
 *
 * Nothing here writes to GitHub, and no run can (`JobSpec.deniedTools`).
 */
import {DRAFTS_PER_LOOK} from '../../../domain/workforce/cadence';
import {PUSH_QUIET_MS, REQUEST_WAIT_MS, notReady, notReadyWords} from '../../../domain/workforce/review-ready';
import {isStoryNote} from '../../../domain/workforce/review-story';
import {
    FACTS_PER_LOOK,
    isIdleRequest,
    isReviewNote,
    isSettled,
    latestNotes,
    requestGone,
    reviewKey,
    reviewSource,
    saysNotPrepared,
    stackBottoms,
    storyNoteInput,
} from '../../../domain/workforce/reviewer';
import type {OpenPullRequest} from '../../../domain/merge-manager/not-landed';
import type {ReviewActionResult} from '../../../domain/workforce/review-page';
import type {NotReady, OwnPullRequestFacts} from '../../../domain/workforce/review-ready';
import type {NotPrepared, StoryNote} from '../../../domain/workforce/review-story';
import type {PreparationFacts, PullRequestId, ReviewRequest, ReviewRequests} from '../../../domain/workforce/reviewer';
import type {Note, NoteInput, NoteResult} from '../../../domain/workforce/notes';
import type {JobId} from '../../../domain/workforce/catalogue';
import type {Clock} from '../../ports/clock';
import type {GitHubReviews} from '../../ports/github-reviews';
import type {Logger} from '../../ports/logger';
import type {LookResult, SendResult, WorkCandidate, WorkerJob} from '../../ports/worker-job';
import type {StoryRuns} from './story-runs';

const WORKER = 'reviewer';

export interface ReviewerJobDeps {
    github: Pick<GitHubReviews, 'reviewRequests' | 'preparationFacts'>;
    /** The user's open PRs in known projects; null when they could not be read now. */
    ownPullRequests(): Promise<readonly OpenPullRequest[] | null>;
    stories: Pick<StoryRuns, 'prepare'>;
    workforce: {
        isHired(job: JobId): boolean;
        /** Her notes for the user now; `history` is cut short. */
        openNotes(): readonly Note[];
        history(worker: JobId): Note[];
        note(id: string): Note | null;
        putUp(input: NoteInput): NoteResult;
        redrafted(id: string, draft: unknown, detail?: string | null): NoteResult;
    };
    /** The local project whose origin is this `owner/name`; null when there is none to check it out in. */
    projectFor(repository: string): Promise<string | null>;
    /** In one of the Merge manager's lanes. */
    landed(repository: string, number: number): boolean;
    /** A session that opened it is working now. */
    sessionWorking(repository: string, number: number): boolean;
    /** Whether her share lets a run start now. */
    canDraft(): Promise<boolean>;
    clock: Clock;
    log: Logger;
}

/** What a candidate carries to its draft: a note as it is, or what to run. */
type ReviewContext =
    {readonly kind: 'note'; readonly input: NoteInput} | {readonly kind: 'run'; readonly work: ReviewWork};

interface ReviewWork {
    readonly facts: PreparationFacts;
    readonly above: number;
    readonly projectPath: string;
}

/** A head as she has seen it, for how long it waits and how long it has been quiet. */
interface SeenHead {
    readonly sha: string;
    readonly at: number;
    /** It replaced another head while she watched: a push at `at`. */
    readonly pushed: boolean;
}

export class ReviewerJob implements WorkerJob {
    public readonly job = WORKER;
    public readonly freeLook = true;
    /** The last search that answered, for staleness. */
    private search: (ReviewRequests & {readonly readAt: number}) | null = null;
    /** Own PRs seen merged or closed. */
    private readonly gone = new Set<string>();
    private readonly heads = new Map<string, SeenHead>();
    /** How many PRs are stacked on each, from the last look. */
    private readonly above = new Map<string, number>();
    /** When each PR's facts were last read, so the ones past `FACTS_PER_LOOK` go first next time. */
    private readonly factsRead = new Map<string, number>();
    /** What the last read of an own PR's facts held it for. */
    private readonly reasons = new Map<string, NotReady>();
    /** PRs with a run going now. */
    private readonly preparing = new Set<string>();
    /** The ones the user asked for, until their note is up to date. */
    private readonly askedFor = new Map<string, Promise<ReviewActionResult>>();
    private heldNow: readonly NotReady[] = [];
    private readonly changeListeners = new Set<() => void>();

    constructor(private readonly deps: ReviewerJobDeps) {}

    // ── For the board and the page ──

    /** Why each of the user's PRs that is not on the board is not ready, for `heldLine`. */
    public held(): readonly NotReady[] {
        return this.heldNow;
    }

    /** Hear `held` or `isPreparing` change; answers the unsubscribe. */
    public onChanged(listener: () => void): () => void {
        this.changeListeners.add(listener);
        return () => this.changeListeners.delete(listener);
    }

    /** Whether a run is preparing this PR now. */
    public isPreparing(repository: string, number: number): boolean {
        return this.preparing.has(reviewKey(repository, number));
    }

    /** How the run the user asked for ends: its note up to date, or why not. Null when none is going. */
    public finished(repository: string, number: number): Promise<ReviewActionResult> | null {
        return this.askedFor.get(reviewKey(repository, number)) ?? null;
    }

    /**
     * Prepare a PR now, by its note or by itself: past idle, just pushed and
     * her share, never past who wrote it. Answers once it has started; the note
     * says how it went (`finished`).
     */
    public async prepare(
        target: string | PullRequestId,
        options: {readonly deep: boolean},
    ): Promise<ReviewActionResult> {
        if (!this.deps.workforce.isHired(WORKER)) return {error: 'Patricia is not hired.'};
        const pr = typeof target === 'string' ? this.pullRequestOf(target) : target;
        if (!pr) return {error: 'That note is gone.'};
        const key = reviewKey(pr.repository, pr.number);
        if (this.preparing.has(key)) return {error: 'She is preparing it already.'};
        this.setPreparing(key, true);
        try {
            const work = await this.workFor(pr);
            if ('error' in work) {
                this.setPreparing(key, false);
                return work;
            }
            const finished = this.prepareAsked(work, options.deep)
                .catch((err: Error) => ({error: err.message || 'The run failed.'}))
                .finally(() => {
                    this.setPreparing(key, false);
                    this.askedFor.delete(key);
                });
            this.askedFor.set(key, finished);
            return {ok: true};
        } catch (err) {
            this.setPreparing(key, false);
            return {error: (err as Error).message || 'It could not be prepared.'};
        }
    }

    // ── WorkerJob ──

    public async look(): Promise<LookResult> {
        const [requests, own] = await Promise.all([
            this.deps.github.reviewRequests().catch(() => null),
            this.deps.ownPullRequests().catch(() => null),
        ]);
        if (!requests && !own) return {kind: 'unknown', reason: 'GitHub could not be asked for your pull requests'};
        const now = this.deps.clock.now();
        if (requests) this.search = {...requests, readAt: now};

        const notes = this.notes();
        const free: WorkCandidate[] = [];
        const held: NotReady[] = [];
        const mine = own ? this.sortOwn(own, notes, held, free, now) : [];
        const asked = requests ? await this.sortRequests(requests.requests, notes, free, now) : [];
        const leftBoard = own ? this.missingFrom(own, notes) : [];

        const facts = await this.factsOf([...leftBoard, ...asked, ...mine], now);
        if (!facts) {
            this.deps.log.info('[workforce] reviewer could not read what her pull requests stand at');
            return {kind: 'found', candidates: free};
        }
        for (const pr of leftBoard) {
            const key = reviewKey(pr.repository, pr.number);
            const state = facts.get(key)?.state;
            if (state === 'MERGED' || state === 'CLOSED') this.gone.add(key);
        }

        const ready: ReviewWork[] = [];
        for (const pr of [...asked, ...mine]) {
            const key = reviewKey(pr.repository, pr.number);
            const read = facts.get(key);
            // Not its turn to be read: what held it last time still counts.
            if (!read && this.reasons.has(key)) held.push(this.reasons.get(key)!);
            if (!read || read.state !== 'OPEN' || isSettled(notes.get(key), read.headSha)) continue;
            const seen = this.see(key, read.headSha, now);
            if (read.own) {
                const reason = this.whyNotReady(read, seen, now);
                this.reasons.delete(key);
                if (reason) {
                    this.reasons.set(key, reason);
                    held.push(reason);
                    continue;
                }
            } else {
                if (read.isDraft) continue;
                if (!read.trusted) {
                    free.push(this.withoutStory(read, 'external'));
                    continue;
                }
                // The first time she reads it at once; after a push she waits for the next one.
                const pushed = seen.pushed || (notes.has(key) && notes.get(key)!.source?.version !== read.headSha);
                if (pushed && now - lastPush(read, seen) < PUSH_QUIET_MS) continue;
            }
            const projectPath = await this.deps.projectFor(read.repository);
            if (projectPath) ready.push({facts: read, above: this.above.get(key) ?? 0, projectPath});
        }
        if (own) this.setHeld(held);

        return {kind: 'found', candidates: [...free, ...(await this.inTurn(ready, notes, now))]};
    }

    public async draft(candidate: WorkCandidate): Promise<NoteInput | null> {
        const context = candidate.context as ReviewContext;
        if (context.kind === 'note') return this.preparing.has(candidate.source.key) ? null : context.input;
        const {work} = context;
        const {key} = candidate.source;
        // The look is minutes old by now: the user may have asked for it meanwhile.
        if (this.preparing.has(key) || isSettled(this.notes().get(key), work.facts.headSha)) return null;
        this.setPreparing(key, true);
        try {
            const outcome = await this.run(work, {deep: false, asked: false});
            if (outcome.kind === 'refused') {
                this.deps.log.info(`[workforce] reviewer did not start on ${key}: ${outcome.reason}`);
                return null;
            }
            return outcome.input;
        } finally {
            this.setPreparing(key, false);
        }
    }

    /** A story is judged on its page; nothing is sent from the note. */
    public send(): Promise<SendResult> {
        return Promise.resolve({error: 'Open it to decide.'});
    }

    /** A story is not redrafted by instruction: the note stays as it is. */
    public redraft(note: Note): Promise<void> {
        this.deps.workforce.redrafted(note.id, note.draft, note.detail);
        return Promise.resolve();
    }

    public isStale(note: Note): Promise<boolean> {
        return Promise.resolve(this.stale(note));
    }

    // ── A look's sorting ──

    /** The user's PRs whose facts are worth reading; what the list already tells goes to `held`. */
    private sortOwn(
        own: readonly OpenPullRequest[],
        notes: ReadonlyMap<string, Note>,
        held: NotReady[],
        free: WorkCandidate[],
        now: number,
    ): PullRequestId[] {
        const listed = own.map((pr) => ({
            ...pr,
            baseRef: pr.baseRef ?? '',
            crossRepository: pr.crossRepository ?? false,
        }));
        return stackBottoms(listed).flatMap(({pr, above}) => {
            const key = reviewKey(pr.repository, pr.number);
            this.above.set(key, above);
            if (pr.headSha) this.see(key, pr.headSha, now);
            const note = notes.get(key);
            if (pr.headSha && isSettled(note, pr.headSha)) {
                free.push(...this.refreshed(note!, {above, checks: pr.checks}));
                return [];
            }
            const reason = notReady(
                {
                    isDraft: pr.isDraft,
                    mergeable: pr.mergeable,
                    checks: pr.checks,
                    openThreads: 0,
                    changesRequested: pr.reviewDecision === 'CHANGES_REQUESTED',
                    landed: this.deps.landed(pr.repository, pr.number),
                    sessionWorking: this.deps.sessionWorking(pr.repository, pr.number),
                    lastCommitAt: now,
                },
                now,
                true,
            );
            if (reason) held.push(reason);
            return reason ? [] : [{repository: pr.repository, number: pr.number}];
        });
    }

    /** The review requests whose facts are worth reading; the ones that get no story for now go to `free`. */
    private async sortRequests(
        requests: readonly ReviewRequest[],
        notes: ReadonlyMap<string, Note>,
        free: WorkCandidate[],
        now: number,
    ): Promise<PullRequestId[]> {
        const wanted: PullRequestId[] = [];
        for (const {pr, above} of stackBottoms(requests)) {
            const key = reviewKey(pr.repository, pr.number);
            this.above.set(key, above);
            const note = notes.get(key);
            if (isSettled(note, pr.headSha)) {
                free.push(...this.refreshed(note!, {above}));
                continue;
            }
            if (pr.isDraft) continue;
            this.see(key, pr.headSha, now);
            const why = !(await this.deps.projectFor(pr.repository))
                ? 'no-project'
                : isIdleRequest(pr, now)
                  ? 'idle'
                  : null;
            if (!why) wanted.push({repository: pr.repository, number: pr.number});
            else if (!saysNotPrepared(note, pr.headSha, why) && !hasStory(note)) {
                free.push(this.withoutStory({...pr, own: false, baseSha: null, checks: null}, why));
            }
        }
        return wanted;
    }

    /** Own PRs with a note that the list no longer has: merged or closed, once GitHub says so. */
    private missingFrom(own: readonly OpenPullRequest[], notes: ReadonlyMap<string, Note>): PullRequestId[] {
        const open = new Set(own.map((pr) => reviewKey(pr.repository, pr.number)));
        return [...notes].flatMap(([key, note]) =>
            note.state === 'for-you' && isStoryNote(note.draft) && note.draft.owner === 'own' && !open.has(key)
                ? [{repository: note.draft.repository, number: note.draft.number}]
                : [],
        );
    }

    /**
     * The runs, longest waiting first. What waited too long and will not run
     * in this look goes up without a story, unless an earlier one is there.
     */
    private async inTurn(
        ready: readonly ReviewWork[],
        notes: ReadonlyMap<string, Note>,
        now: number,
    ): Promise<WorkCandidate[]> {
        if (ready.length === 0) return [];
        const since = (work: ReviewWork): number => this.heads.get(keyOf(work.facts))?.at ?? now;
        const queue = [...ready].sort((a, b) => since(a) - since(b));
        const canDraft = await this.deps.canDraft();
        return queue.flatMap((work, place): WorkCandidate[] => {
            const run: WorkCandidate = {
                source: reviewSource(work.facts),
                title: work.facts.title,
                context: {kind: 'run', work} satisfies ReviewContext,
                again: true,
            };
            if (canDraft && place < DRAFTS_PER_LOOK) return [run];
            const note = notes.get(keyOf(work.facts));
            const why = canDraft ? null : 'out-of-share';
            const waited = now - since(work) >= REQUEST_WAIT_MS;
            if (!waited || hasStory(note) || saysNotPrepared(note, work.facts.headSha, why)) return [];
            return [this.withoutStory(work.facts, why)];
        });
    }

    // ── Preparing ──

    /** What the user asked for, checked again on GitHub, or why it is not prepared. */
    private async workFor(pr: PullRequestId): Promise<ReviewWork | {readonly error: string}> {
        const facts = await this.deps.github.preparationFacts([pr]);
        if (!facts) return {error: 'GitHub could not be read. Try again.'};
        const [read] = facts;
        if (!read) return {error: 'GitHub does not know this pull request.'};
        if (read.state !== 'OPEN') return {error: 'It is merged or closed.'};
        if (!read.trusted) return {error: 'External author, not prepared.'};
        const key = keyOf(read);
        const note = this.notes().get(key);
        if (note?.state === 'done' && note.source?.version === read.headSha) {
            return {error: 'That note was answered already.'};
        }
        const now = this.deps.clock.now();
        if (read.own) {
            const reason = this.whyNotReady(read, this.see(key, read.headSha, now), now, true);
            if (reason) return {error: `Not ready yet: ${notReadyWords(reason)}.`};
        } else if (note?.state !== 'for-you' && !this.isRequested(key)) {
            return {error: 'Your review of it is not requested.'};
        }
        const projectPath = await this.deps.projectFor(read.repository);
        if (!projectPath) return {error: `There is no local project for ${read.repository}.`};
        return {facts: read, above: this.above.get(key) ?? 0, projectPath};
    }

    private async prepareAsked(work: ReviewWork, deep: boolean): Promise<ReviewActionResult> {
        const outcome = await this.run(work, {deep, asked: true});
        if (outcome.kind === 'refused') return {error: outcome.reason};
        const current = this.notes().get(keyOf(work.facts));
        // A story of this head is worth more than word of a second run that failed.
        if (outcome.failed && hasStory(current) && current!.source?.version === work.facts.headSha) {
            return {error: outcome.failed};
        }
        const put = this.deps.workforce.putUp(outcome.input);
        if ('error' in put) return put;
        if (put.note.state !== 'for-you') return {error: 'That note was answered already.'};
        return outcome.failed ? {error: outcome.failed} : {ok: true};
    }

    private async run(
        work: ReviewWork,
        how: {readonly deep: boolean; readonly asked: boolean},
    ): Promise<{kind: 'note'; input: NoteInput; failed: string | null} | {kind: 'refused'; reason: string}> {
        const {facts, above, projectPath} = work;
        const earlier = this.notes().get(keyOf(facts));
        const note = noteOf(facts, above, null);
        const outcome = await this.deps.stories.prepare({
            note,
            facts,
            projectPath,
            before: isStoryNote(earlier?.draft) ? {note: earlier.draft, sessionId: earlier.sessionId} : null,
            ...how,
        });
        if (outcome.kind === 'refused') return outcome;
        if (outcome.kind === 'story') {
            return {kind: 'note', input: storyNoteInput(outcome.note, outcome.sessionId), failed: null};
        }
        this.deps.log.warn(`[workforce] reviewer could not prepare ${keyOf(facts)}: ${outcome.reason}`);
        const failed: StoryNote = {...note, notPrepared: {why: 'failed', detail: outcome.reason}};
        return {kind: 'note', input: storyNoteInput(failed, outcome.sessionId), failed: outcome.reason};
    }

    // ── Inside ──

    private setPreparing(key: string, on: boolean): void {
        if (on) this.preparing.add(key);
        else this.preparing.delete(key);
        this.changed();
    }

    private changed(): void {
        for (const listener of [...this.changeListeners]) listener();
    }

    private notes(): Map<string, Note> {
        return latestNotes([...this.deps.workforce.openNotes(), ...this.deps.workforce.history(WORKER)]);
    }

    private pullRequestOf(noteId: string): PullRequestId | null {
        const draft = this.deps.workforce.note(noteId)?.draft;
        return isStoryNote(draft) ? {repository: draft.repository, number: draft.number} : null;
    }

    private isRequested(key: string): boolean {
        return this.search?.requests.some((pr) => reviewKey(pr.repository, pr.number) === key) ?? false;
    }

    /** The facts of the ones read longest ago, as many as one look may ask for; null when GitHub did not answer. */
    private async factsOf(prs: readonly PullRequestId[], now: number): Promise<Map<string, PreparationFacts> | null> {
        if (prs.length === 0) return new Map();
        const last = (pr: PullRequestId): number => this.factsRead.get(keyOf(pr)) ?? 0;
        const turn = [...prs].sort((a, b) => last(a) - last(b)).slice(0, FACTS_PER_LOOK);
        const facts = await this.deps.github.preparationFacts(turn).catch(() => null);
        if (!facts) return null;
        for (const pr of turn) this.factsRead.set(keyOf(pr), now);
        return new Map(facts.map((pr) => [keyOf(pr), pr]));
    }

    private whyNotReady(facts: PreparationFacts, seen: SeenHead, now: number, asked = false): NotReady | null {
        const own: OwnPullRequestFacts = {
            isDraft: facts.isDraft,
            mergeable: facts.mergeable,
            checks: facts.checks,
            openThreads: facts.openThreads,
            changesRequested: facts.changesRequested,
            landed: this.deps.landed(facts.repository, facts.number),
            sessionWorking: this.deps.sessionWorking(facts.repository, facts.number),
            lastCommitAt: lastPush(facts, seen),
        };
        return notReady(own, now, asked);
    }

    private see(key: string, sha: string, now: number): SeenHead {
        const had = this.heads.get(key);
        if (had?.sha === sha) return had;
        const seen: SeenHead = {sha, at: now, pushed: had !== undefined};
        this.heads.set(key, seen);
        return seen;
    }

    private withoutStory(pr: NotePullRequest, why: NotPrepared | null): WorkCandidate {
        const note = noteOf(pr, this.above.get(keyOf(pr)) ?? 0, why);
        return noteCandidate(storyNoteInput(note, null));
    }

    /** The note again when what it says around its story changed: its checks, or the PRs above it. */
    private refreshed(note: Note, facts: Partial<Pick<StoryNote, 'above' | 'checks'>>): WorkCandidate[] {
        if (note.state !== 'for-you' || !isStoryNote(note.draft)) return [];
        const next: StoryNote = {...note.draft, ...facts};
        if (next.above === note.draft.above && next.checks === note.draft.checks) return [];
        return [noteCandidate(storyNoteInput(next, note.sessionId))];
    }

    private stale(note: Note): boolean {
        // Her memory's and connectors' notes are not about a PR.
        if (!isReviewNote(note)) return false;
        if (!isStoryNote(note.draft)) return true;
        const {repository, number, owner} = note.draft;
        if (this.deps.landed(repository, number)) return true;
        return owner === 'own' ? this.gone.has(note.source!.key) : requestGone(note, this.search);
    }

    private setHeld(held: readonly NotReady[]): void {
        const same = held.length === this.heldNow.length && held.every((reason, i) => reason === this.heldNow[i]);
        if (same) return;
        this.heldNow = held;
        this.changed();
    }
}

type NotePullRequest = Pick<
    PreparationFacts,
    'repository' | 'number' | 'title' | 'url' | 'author' | 'own' | 'headSha' | 'baseSha' | 'checks'
>;

function noteOf(pr: NotePullRequest, above: number, why: NotPrepared | null): StoryNote {
    return {
        kind: 'story',
        owner: pr.own ? 'own' : 'colleague',
        repository: pr.repository,
        number: pr.number,
        prTitle: pr.title,
        url: pr.url,
        author: pr.author,
        headSha: pr.headSha,
        baseSha: pr.baseSha,
        checks: pr.checks,
        above,
        worktree: null,
        story: null,
        notPrepared: why && {why, detail: null},
        screenshots: [],
    };
}

function noteCandidate(input: NoteInput): WorkCandidate {
    return {
        source: input.source!,
        title: input.title,
        context: {kind: 'note', input} satisfies ReviewContext,
        free: true,
        again: true,
    };
}

function keyOf(pr: PullRequestId): string {
    return reviewKey(pr.repository, pr.number);
}

/** A note for the user that has a story, of any head. */
function hasStory(note: Note | undefined): boolean {
    return note?.state === 'for-you' && isStoryNote(note.draft) && note.draft.story !== null;
}

/** A commit can be older than its push, so a head seen to change counts from then. */
function lastPush(facts: PreparationFacts, seen: SeenHead): number {
    return seen.pushed ? Math.max(facts.lastCommitAt, seen.at) : facts.lastCommitAt;
}
