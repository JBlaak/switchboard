/**
 * The review page's main side: what it shows of one story note, and
 * everything the user does with it (`ReviewPageApi`).
 *
 * **State** is kept per PR until it closes, changed one step at a time (each
 * reads the row, changes it and writes it back in one go). A row that cannot
 * be read is left alone: the page and every action say so instead. Land, Send
 * and Post run one at a time per PR, without holding up agreeing or raising.
 *
 * **Posting** is the only way a review reaches GitHub from here, and the only
 * one that can approve; it takes the verdict from the user's press and
 * nothing from the story. The head is read again last thing before it, and
 * `unconfirmedPost` is written before the request: a review GitHub never
 * answered for is not tried again, but asked about (`reviewPostArrived`).
 *
 * After Land or a posted review the note is done with its link.
 */
import {
    EMPTY_STORED_REVIEW,
    EXPLAIN_TOOLS,
    actedOn,
    explainInstruction,
    isRepositoryPath,
    markChanged,
    screenshotFolder,
    screenshotType,
    seenBefore,
    sessionMessage,
    userReview,
    withAgreed,
    withRaise,
    withoutSent,
} from '../../../domain/workforce/review-actions';
import {isStoryNote} from '../../../domain/workforce/review-story';
import type {PullRequestFile, StoredReview} from '../../../domain/workforce/review-actions';
import type {
    Raise,
    ReviewActionResult,
    ReviewPageApi,
    ReviewPageView,
    ReviewVerdictChoice,
} from '../../../domain/workforce/review-page';
import type {Anchor, StoryNote} from '../../../domain/workforce/review-story';
import type {IssueKey} from '../../../domain/plan/model';
import type {JobId} from '../../../domain/workforce/catalogue';
import type {LandOptions} from '../../../domain/merge-manager/landed';
import type {Note, NoteResult} from '../../../domain/workforce/notes';
import type {Clock} from '../../ports/clock';
import type {GitWorkspace} from '../../ports/git-workspace';
import type {GitHubCli} from '../../ports/github-cli';
import type {GitHubUserReviews} from '../../ports/github-user-reviews';
import type {Logger} from '../../ports/logger';
import type {ReviewScreenshots} from '../../ports/review-screenshots';
import type {ReviewKey, ReviewStore} from '../../ports/review-store';
import type {LandResult} from '../merge-manager-service';
import type {PullRequestFix, PullRequestMessage} from './pull-request-session';
import type {WorkerDraftRequest, WorkerDraftResult} from './worker-runs';

const WORKER: JobId = 'reviewer';
/** An answer is a look at some code, not a review. */
const EXPLAIN_LIMIT_MINUTES = 5;
/** Longer files are not shown whole. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Comparisons kept: two commits always compare the same. */
const COMPARISONS_KEPT = 12;

const UNREADABLE = 'What you did with this pull request before could not be read, so it is left as it is.';

/** Prepares a note's story; the Reviewer's side of Prepare it. */
export type PrepareStory = (noteId: string, options: {deep: boolean}) => Promise<ReviewActionResult>;

export interface ReviewPageServiceDeps {
    store: ReviewStore;
    github: GitHubUserReviews & Pick<GitHubCli, 'closingIssues'>;
    workforce: {note(id: string): Note | null; handled(id: string, link: string | null): NoteResult};
    /** The session that wrote the PR, or a new one on its branch (`PullRequestSession`). */
    session: {
        send(message: PullRequestMessage): Promise<ReviewActionResult>;
        fix(request: PullRequestFix): Promise<ReviewActionResult>;
    };
    /** The Merge manager, wherever merging runs. */
    merging: {land(repository: string, number: number, options: LandOptions): Promise<LandResult>};
    runs: {draft(request: WorkerDraftRequest): Promise<WorkerDraftResult>};
    memory: {promptBlock(worker: JobId, repo: string | null): string};
    /** The local main checkout of `owner/repo`, or null when there is none. */
    checkoutOf(repository: string): Promise<string | null>;
    git: Pick<GitWorkspace, 'blob'>;
    /** Whether a local folder is still there. */
    exists(path: string): boolean;
    screenshots: ReviewScreenshots;
    prepare: PrepareStory;
    /** How the run the user asked for ends (`ReviewerJob.finished`). */
    prepareEnded(repository: string, number: number): Promise<ReviewActionResult> | null;
    clock: Clock;
    log: Logger;
}

interface StoryOf {
    readonly id: string;
    readonly note: Note;
    readonly story: StoryNote;
}

type Failed = {readonly error: string};

export class ReviewPageService implements ReviewPageApi {
    /** PRs with a Land, Send, Fix or Post on its way. */
    private readonly acting = new Set<string>();
    /** Sessions answering a question. */
    private readonly explaining = new Set<string>();
    private readonly comparisons = new Map<string, readonly PullRequestFile[]>();

    constructor(private readonly deps: ReviewPageServiceDeps) {}

    // ── Reading ──

    public async reviewPage(noteId: string): Promise<ReviewPageView | Failed> {
        const found = this.storyOf(noteId);
        if ('error' in found) return found;
        const {story} = found;
        if ('error' in this.read(story)) return {error: UNREADABLE};
        const [pr, issues] = await Promise.all([
            this.deps.github.pullRequestNow(story.repository, story.number),
            this.closedIssues(story),
        ]);
        const baseSha = story.baseSha ?? pr?.baseSha ?? null;
        const now = baseSha ? await this.compared(story.repository, baseSha, story.headSha) : null;

        // Read after the network, so the page never shows an older state than an action left.
        const review = this.read(story);
        if ('error' in review) return review;
        const before = seenBefore(review, story.headSha);
        const beforeBase = before?.baseSha ?? baseSha;
        const then =
            now && before && beforeBase ? await this.compared(story.repository, beforeBase, before.headSha) : null;
        if (before && now && !then) {
            this.deps.log.warn(`[review] ${where(story)}: the diff you saw could not be read; no changes are marked`);
        }
        // Again: the user may have acted while the earlier diff was read.
        const latest = this.read(story);
        if ('error' in latest) return latest;
        return {
            noteId,
            note: story,
            state: {
                ...latest.state,
                lastSeenSha: before?.headSha ?? null,
                // One still on its way is not one to ask about.
                unconfirmedPost: this.acting.has(keyOf(story)) ? null : latest.state.unconfirmedPost,
            },
            files: now ? markChanged(now, then) : null,
            newerHead: pr && pr.headSha !== story.headSha ? pr.headSha : null,
            issues,
        };
    }

    public async reviewFileText(noteId: string, path: string): Promise<string | null> {
        const found = this.storyOf(noteId);
        if ('error' in found || !isRepositoryPath(path) || !isCommit(found.story.headSha)) return null;
        const root = await this.deps.checkoutOf(found.story.repository);
        const bytes = root ? await this.deps.git.blob(root, found.story.headSha, path) : null;
        // A NUL is how git tells a binary file, too.
        if (!bytes || bytes.length > MAX_FILE_BYTES || bytes.includes(0)) return null;
        return new TextDecoder().decode(bytes);
    }

    public reviewScreenshot(noteId: string, name: string): Promise<string | null> {
        const found = this.storyOf(noteId);
        if ('error' in found) return Promise.resolve(null);
        const type = screenshotType(found.story, name);
        const bytes = type ? this.deps.screenshots.read(screenshotFolder(found.story), name) : null;
        return Promise.resolve(bytes ? `data:${type};base64,${Buffer.from(bytes).toString('base64')}` : null);
    }

    // ── Agree and raise ──

    public async reviewAgree(noteId: string, id: string, agreed: boolean): Promise<ReviewActionResult> {
        const open = this.openStory(noteId);
        if ('error' in open) return open;
        if (!hasItem(open.story, id)) return {error: 'That question is no longer in the story.'};
        return this.change(open.story, (review) => ({
            ...review,
            state: withAgreed(review.state, open.story.headSha, id, agreed),
        }));
    }

    public async reviewRaise(noteId: string, raise: Raise): Promise<ReviewActionResult> {
        const open = this.openStory(noteId);
        if ('error' in open) return open;
        const {story} = open;
        return this.change(story, (review) => {
            const known = review.state.raises.find((entry) => entry.id === raise.id);
            // An older one may be reworded as it stands; a new one is about what is on the page.
            if (raise.headSha !== story.headSha && known?.headSha !== raise.headSha) {
                return {error: 'The pull request moved on since you wrote that.'};
            }
            if (raise.about !== null && known?.about !== raise.about && !hasItem(story, raise.about)) {
                return {error: 'That question is no longer in the story.'};
            }
            return {...review, state: withRaise(review.state, raise)};
        });
    }

    public async reviewUnraise(noteId: string, raiseId: string): Promise<ReviewActionResult> {
        const open = this.openStory(noteId);
        if ('error' in open) return open;
        return this.change(open.story, (review) => ({
            ...review,
            state: {...review.state, raises: review.state.raises.filter((raise) => raise.id !== raiseId)},
        }));
    }

    // ── Patricia ──

    public async reviewExplain(
        noteId: string,
        question: string,
        anchor: Anchor | null,
    ): Promise<{answer: string} | {error: string}> {
        const found = this.storyOf(noteId);
        if ('error' in found) return found;
        const {note, story} = found;
        if (!question.trim()) return {error: 'Ask her something.'};
        const {sessionId} = note;
        if (!story.story || !sessionId) return {error: 'Patricia has not read this pull request.'};
        if (this.explaining.has(sessionId)) return {error: 'Patricia is still answering your last question.'};
        this.explaining.add(sessionId);
        try {
            const cwd = story.worktree ?? (await this.deps.checkoutOf(story.repository));
            if (!cwd || !this.deps.exists(cwd)) return {error: 'The checkout Patricia read it in is gone.'};
            const result = await this.deps.runs.draft({
                worker: WORKER,
                start: {kind: 'continue', sessionId, cwd},
                instruction: explainInstruction(question, anchor),
                systemPrompt: this.deps.memory.promptBlock(WORKER, story.repository),
                onlyTools: EXPLAIN_TOOLS,
                limitMinutes: EXPLAIN_LIMIT_MINUTES,
            });
            return 'error' in result ? {error: result.error} : {answer: result.text.trim()};
        } catch (err) {
            return {error: (err as Error).message || 'Patricia could not answer.'};
        } finally {
            this.explaining.delete(sessionId);
        }
    }

    public async reviewPrepare(noteId: string, deep: boolean): Promise<ReviewActionResult> {
        const open = this.openStory(noteId);
        if ('error' in open) return open;
        return this.deps.prepare(noteId, {deep});
    }

    public async reviewPrepareEnded(noteId: string): Promise<ReviewActionResult | null> {
        const found = this.storyOf(noteId);
        return 'error' in found ? found : this.deps.prepareEnded(found.story.repository, found.story.number);
    }

    // ── Fix, on any PR ──

    /** The note stays: the commits the session pushes bring a new story. */
    public reviewFix(noteId: string, headSha: string, instructions: string): Promise<ReviewActionResult> {
        return this.act(noteId, headSha, null, async ({story}) =>
            instructions.trim()
                ? this.deps.session.fix({story, instructions})
                : {error: 'Say what should change first.'},
        );
    }

    // ── The user's own PR ──

    public reviewSendToSession(noteId: string, headSha: string, extra: string): Promise<ReviewActionResult> {
        return this.act(noteId, headSha, 'own', async ({story}) => {
            const review = this.read(story);
            if ('error' in review) return review;
            const {raises} = review.state;
            if (raises.length === 0 && !extra.trim()) return {error: 'There is nothing to send yet.'};
            const {repository, number, url} = story;
            const sent = await this.deps.session.send({
                repository,
                number,
                url,
                text: sessionMessage(story, raises, extra),
            });
            if ('error' in sent) return sent;
            const cleared = this.change(story, (now) => ({...now, state: withoutSent(now.state, raises)}));
            return 'error' in cleared
                ? {error: `It was sent, but could not be taken off the page: ${cleared.error}`}
                : cleared;
        });
    }

    public reviewLand(noteId: string, headSha: string): Promise<ReviewActionResult> {
        return this.act(noteId, headSha, 'own', async ({id, story}) => {
            // The Merge manager merges whatever is there, so what is there must be what the user read.
            const now = await this.deps.github.pullRequestNow(story.repository, story.number);
            if (!now) return {error: 'GitHub could not be read. Nothing was landed.'};
            if (now.state !== 'open') return {error: `The pull request is ${now.state}. Nothing was landed.`};
            if (now.headSha !== headSha) {
                return {error: 'New commits came in that this story does not cover. Nothing was landed.'};
            }
            const result = await this.deps.merging.land(story.repository, story.number, {ownOnly: true});
            if (!result.ok) return {error: result.reason};
            this.remember(story);
            this.done(id, story.url);
            return {ok: true};
        });
    }

    // ── A colleague's PR ──

    public reviewPost(
        noteId: string,
        headSha: string,
        verdict: ReviewVerdictChoice,
        body: string,
    ): Promise<ReviewActionResult> {
        return this.act(noteId, headSha, 'colleague', async ({id, story}) => {
            const {github, clock, log} = this.deps;
            const {repository, number} = story;
            const review = this.read(story);
            if ('error' in review) return review;
            const {raises, unconfirmedPost} = review.state;
            if (unconfirmedPost) {
                return {error: 'GitHub never answered for your last review. Say whether it arrived first.'};
            }
            const older = raises.filter((raise) => raise.headSha !== headSha).length;
            if (older > 0) {
                const comments = older === 1 ? '1 comment was' : `${older} comments were`;
                return {error: `${comments} written on an older commit. Check or remove them first.`};
            }
            if (verdict !== 'APPROVE' && raises.length === 0 && !body.trim()) {
                return {error: 'Write a comment first.'};
            }

            const pr = await github.pullRequestNow(repository, number);
            const files = pr ? await this.compared(repository, pr.baseSha, headSha) : null;
            if (!pr || !files) return {error: 'GitHub could not be read. Nothing was posted.'};
            const post = userReview(headSha, verdict, body, raises, files);

            // Last thing before the request: it is posted on what the user read, or not at all.
            const now = await github.pullRequestNow(repository, number);
            if (!now) return {error: 'GitHub could not be read. Nothing was posted.'};
            if (now.state !== 'open') return {error: `The pull request is ${now.state}. Nothing was posted.`};
            if (now.headSha !== headSha) {
                return {error: 'The pull request has newer commits than the ones you read. Nothing was posted.'};
            }
            if (now.baseSha !== pr.baseSha) {
                return {error: 'The branch it goes into just changed. Nothing was posted; try again.'};
            }

            const recorded = this.change(story, (kept) => ({
                ...kept,
                state: {...kept.state, unconfirmedPost: {headSha, at: clock.now()}},
                posting: raises,
            }));
            if ('error' in recorded) return recorded;
            const answer = await github
                .submitUserReview(repository, number, post)
                .catch((err) => ({kind: 'unanswered' as const, reason: (err as Error).message}));
            log.info(`[review] ${where(story)}: ${verdict} ${answer.kind}`);
            if (answer.kind === 'unanswered') {
                return {error: `GitHub did not answer (${answer.reason}). Check whether your review arrived.`};
            }
            const settled = this.settle(story, answer.kind === 'posted');
            if (answer.kind === 'refused') return {error: `Could not post the review: ${answer.reason}`};
            if ('error' in settled) log.error(`[review] ${where(story)}: posted, but not recorded: ${settled.error}`);
            this.done(id, answer.url ?? story.url);
            return {ok: true};
        });
    }

    public async reviewPostArrived(noteId: string, arrived: boolean): Promise<ReviewActionResult> {
        const found = this.storyOf(noteId);
        if ('error' in found) return found;
        const {story} = found;
        if (this.acting.has(keyOf(story))) return {error: 'It is still on its way.'};
        const review = this.read(story);
        if ('error' in review) return review;
        const post = review.state.unconfirmedPost;
        if (!post) return {error: 'There is no review to confirm.'};
        const settled = this.settle(story, arrived);
        // One that arrived for an earlier head leaves the note about the new one.
        if ('ok' in settled && arrived && post.headSha === story.headSha) this.done(noteId, story.url);
        return settled;
    }

    // ── Forgetting ──

    /** These PRs closed or merged: what was kept of them goes. */
    public closed(prs: readonly ReviewKey[]): void {
        for (const pr of prs) {
            try {
                if (this.deps.store.read(pr).kind === 'found') this.deps.store.remove(pr);
            } catch (err) {
                this.deps.log.warn(`[review] ${pr.repository}#${pr.number} not forgotten:`, (err as Error).message);
            }
        }
    }

    /** Ask GitHub about every PR something is kept of, and forget the ones that closed. Never throws. */
    public async sweepClosed(): Promise<void> {
        try {
            for (const key of this.deps.store.keys()) {
                const pr = await this.deps.github.pullRequestNow(key.repository, key.number);
                if (pr && pr.state !== 'open') this.closed([key]);
            }
        } catch (err) {
            this.deps.log.warn('[review] closed pull requests not swept:', (err as Error).message);
        }
    }

    // ── Inside ──

    private storyOf(id: string): StoryOf | Failed {
        const note = this.deps.workforce.note(id);
        if (!note) return {error: 'That note is gone.'};
        return isStoryNote(note.draft)
            ? {id, note, story: note.draft}
            : {error: 'That note has no pull request to review.'};
    }

    /** As `storyOf`, for something to do with it: only while it is for the user. */
    private openStory(id: string): StoryOf | Failed {
        const found = this.storyOf(id);
        if ('error' in found) return found;
        return found.note.state === 'for-you' ? found : {error: 'That note was answered already.'};
    }

    /** One Land, Send, Fix or Post at a time per PR, on the right kind of PR (null: either) and on the head the user read. */
    private async act(
        noteId: string,
        headSha: string,
        owner: StoryNote['owner'] | null,
        run: (found: StoryOf) => Promise<ReviewActionResult>,
    ): Promise<ReviewActionResult> {
        const open = this.openStory(noteId);
        if ('error' in open) return open;
        if (owner !== null && open.story.owner !== owner) {
            return {
                error:
                    owner === 'own'
                        ? 'This is not your own pull request.'
                        : 'This is your own pull request; GitHub takes no review of it from you.',
            };
        }
        const key = keyOf(open.story);
        if (this.acting.has(key)) return {error: 'Something is still on its way for this pull request.'};
        // No wait since the note was read, so nothing comes between this and the lock.
        if (open.story.headSha !== headSha) return {error: 'New commits came in since you read it. Look at it again.'};
        this.acting.add(key);
        try {
            return await run(open);
        } catch (err) {
            this.deps.log.error(`[review] ${where(open.story)}:`, (err as Error).message);
            return {error: (err as Error).message || 'It did not work.'};
        } finally {
            this.acting.delete(key);
        }
    }

    private read(story: StoryNote): StoredReview | Failed {
        try {
            const read = this.deps.store.read(story);
            if (read.kind === 'unreadable') return {error: UNREADABLE};
            return read.kind === 'found' ? read.review : EMPTY_STORED_REVIEW;
        } catch (err) {
            this.deps.log.warn(`[review] ${where(story)} not read:`, (err as Error).message);
            return {error: UNREADABLE};
        }
    }

    /** One change to a PR's row, read and written in one go, with the head it was made on as acted on. */
    private change(story: StoryNote, step: (review: StoredReview) => StoredReview | Failed): ReviewActionResult {
        const review = this.read(story);
        if ('error' in review) return review;
        const next = step(review);
        if ('error' in next) return next;
        try {
            this.deps.store.save(story, actedOn(next, {headSha: story.headSha, baseSha: story.baseSha}));
            return {ok: true};
        } catch (err) {
            return {error: `It could not be kept: ${(err as Error).message}`};
        }
    }

    /** Landed: only the head is kept, and nothing is lost when even that fails. */
    private remember(story: StoryNote): void {
        const kept = this.change(story, (review) => review);
        if ('error' in kept) this.deps.log.warn(`[review] ${where(story)}: ${kept.error}`);
    }

    /** The unconfirmed post is settled; when it arrived its comments go with it. */
    private settle(story: StoryNote, arrived: boolean): ReviewActionResult {
        return this.change(story, (review) => {
            const state = arrived ? withoutSent(review.state, review.posting) : review.state;
            return {...review, posting: [], state: {...state, unconfirmedPost: null}};
        });
    }

    private done(noteId: string, link: string): void {
        const result = this.deps.workforce.handled(noteId, link);
        if ('error' in result) this.deps.log.warn(`[review] note ${noteId} not put away: ${result.error}`);
    }

    /** The issues the PR closes. Only a link hangs on them, so the page goes on without when they cannot be read. */
    private async closedIssues(story: StoryNote): Promise<readonly IssueKey[]> {
        try {
            const answers = await this.deps.github.closingIssues(story.repository, [story.number]);
            if (answers) return answers.find((answer) => answer.number === story.number)?.closes ?? [];
            this.deps.log.warn(`[review] ${where(story)}: the issues it closes could not be read`);
        } catch (err) {
            this.deps.log.warn(`[review] ${where(story)}: the issues it closes not read:`, (err as Error).message);
        }
        return [];
    }

    private async compared(
        repository: string,
        baseSha: string,
        headSha: string,
    ): Promise<readonly PullRequestFile[] | null> {
        const key = `${repository.toLowerCase()} ${baseSha} ${headSha}`;
        const known = this.comparisons.get(key);
        if (known) return known;
        const files = await this.deps.github.comparedFiles(repository, baseSha, headSha);
        if (!files) return null;
        this.comparisons.set(key, files);
        if (this.comparisons.size > COMPARISONS_KEPT) this.comparisons.delete([...this.comparisons.keys()][0]);
        return files;
    }
}

function keyOf(story: StoryNote): string {
    return `${story.repository.toLowerCase()}#${story.number}`;
}

function where(story: StoryNote): string {
    return `${story.repository}#${story.number}`;
}

function isCommit(sha: string): boolean {
    return /^[0-9a-f]{7,64}$/i.test(sha);
}

/** A decision or a finding of the story. */
function hasItem({story}: StoryNote, id: string): boolean {
    return !!story && [...story.decisions, ...story.findings].some((item) => item.id === id);
}
