/**
 * The session that wrote a pull request, and one message to it from the
 * review page.
 *
 * - **Which**: a session whose transcript opened or linked the PR, the one
 *   that worked on its branch first, then one that is not archived, then the
 *   newest; else one that worked on the branch without opening it. Never a
 *   worker's or an errand's: those are not in the user's session list.
 * - **How**: typed at its prompt when it runs. One that ended is resumed as
 *   its row would, and typed to once it shows its prompt. A session in the
 *   middle of a turn is left alone, and says so.
 * - **None left** (or its folder is gone): a new session in a worktree on the
 *   PR's branch starts with the message.
 *
 * **Fix** (`fix`) skips all that: always a new session on the PR's branch, in
 * the worktree the branch has or a new one. Not while another session is in
 * the middle of a turn there: two would edit the same files.
 */
import {isErrandBranch} from '../../../domain/merge-manager/errands';
import {isSamePullRequest} from '../../../domain/merge-manager/archive-on-merge';
import {isRemoteProjectPath} from '../../../domain/project/remote-target';
import {sameRepository} from '../../../domain/project/repo-url';
import {fixInstruction, newSessionMessage} from '../../../domain/workforce/review-actions';
import type {ReviewActionResult} from '../../../domain/workforce/review-page';
import type {StoryNote} from '../../../domain/workforce/review-story';
import type {SessionOptions} from '../../../domain/launch/session-options';
import type {Timers} from '../../ports/clock';
import type {GitWorktrees} from '../../ports/git-workspace';
import type {GitHubUserReviews, PullRequestNow} from '../../ports/github-user-reviews';
import type {IdGenerator} from '../../ports/ids';
import type {Logger} from '../../ports/logger';
import type {RendererGateway} from '../../ports/renderer-gateway';
import type {SessionPrompter} from '../../ports/session-prompter';
import type {IssueSessionCandidate} from '../issue-session-service';
import type {OpenSessionRequest, OpenSessionResult} from '../session-launcher';
import type {BranchWorktreeRequest, BranchWorktrees} from '../support/branch-worktrees';

/** How long a resumed session may take to show its prompt. */
export const PROMPT_WAIT_MS = 60_000;

export interface PullRequestSessionDeps {
    /** Every listed and running session. */
    sessions(): IssueSessionCandidate[];
    /** A worker's or an errand's session, which the user does not see in their list. */
    notTheirs(sessionId: string): boolean;
    prompter: Pick<SessionPrompter, 'runningId' | 'isBusy' | 'onIdle' | 'onExit' | 'send'>;
    launcher: {open(request: OpenSessionRequest): Promise<OpenSessionResult>};
    /** The options a session in this folder starts or resumes with. */
    optionsFor(projectPath: string): SessionOptions;
    worktrees: Pick<BranchWorktrees<IssueSessionCandidate>, 'branchesOf' | 'prepare'>;
    /** The local main checkout of `owner/repo`, or null when there is none. */
    checkoutOf(repository: string): Promise<string | null>;
    git: Pick<GitWorktrees, 'fetchBranch'>;
    github: Pick<GitHubUserReviews, 'pullRequestNow'>;
    /** Whether a local folder is still there. */
    exists(path: string): boolean;
    /** Whether a path is on a remote with no Switchboard agent: no session is resumed there. */
    agentlessRemote(path: string): boolean;
    renderer: Pick<RendererGateway, 'sessionStarted'>;
    ids: IdGenerator;
    timers: Timers;
    log: Logger;
}

export interface PullRequestMessage {
    readonly repository: string;
    readonly number: number;
    readonly url: string;
    readonly text: string;
}

export interface PullRequestFix {
    readonly story: Pick<StoryNote, 'repository' | 'number' | 'url' | 'headSha' | 'owner'>;
    /** What to change, in the user's words. */
    readonly instructions: string;
}

export class PullRequestSession {
    constructor(private readonly deps: PullRequestSessionDeps) {}

    /** Deliver the message, or say why it was not. Never throws. */
    public async send(message: PullRequestMessage): Promise<ReviewActionResult> {
        try {
            const pr = await this.deps.github.pullRequestNow(message.repository, message.number);
            const wrote = await this.writer(message, pr?.branch ?? null);
            if (wrote) return await this.deliver(wrote, message.text);
            if (!pr) return {error: 'GitHub could not be read, so there is no branch to start a session on.'};
            return await this.startOn(pr, message);
        } catch (err) {
            return {error: (err as Error).message || 'The session could not be reached.'};
        }
    }

    /** Start a new session on the PR's branch with the user's instructions, or say why not. Never throws. */
    public async fix({story, instructions}: PullRequestFix): Promise<ReviewActionResult> {
        try {
            const pr = await this.deps.github.pullRequestNow(story.repository, story.number);
            if (!pr) return {error: 'GitHub could not be read, so there is no branch to start a session on.'};
            if (pr.state !== 'open') return {error: `The pull request is ${pr.state}.`};
            const at = await this.checkoutFor(pr, story.repository);
            if ('error' in at) return at;
            const prepared = await this.deps.worktrees.prepare({...at, existing: 'reuse'});
            if (!prepared.ok) return {error: prepared.reason};
            const {worktreePath} = prepared;
            if (this.busyIn(worktreePath)) {
                return {error: 'Another session is working in its worktree. Try again when its turn is over.'};
            }
            return await this.startIn(worktreePath, story, fixInstruction({...story, branch: pr.branch}, instructions));
        } catch (err) {
            return {error: (err as Error).message || 'The session could not be started.'};
        }
    }

    /** Whether a session is in the middle of a turn in this folder or below it. */
    private busyIn(folder: string): boolean {
        const {prompter} = this.deps;
        return this.deps.sessions().some(({sessionId, projectPath}) => {
            if (projectPath !== folder && !projectPath.startsWith(folder + '/')) return false;
            const running = prompter.runningId(sessionId);
            return running !== null && prompter.isBusy(running);
        });
    }

    /** The session that opened the PR, still there to talk to; null when there is none. */
    private async writer(message: PullRequestMessage, branch: string | null): Promise<IssueSessionCandidate | null> {
        const linked = this.deps
            .sessions()
            .filter(
                (session) =>
                    session.pullRequests.some((pr) => isSamePullRequest(pr, message)) && this.reachable(session),
            );
        const ranked = await Promise.all(
            linked.map(async (session) => ({
                session,
                onBranch:
                    linked.length > 1 && branch !== null
                        ? (await this.deps.worktrees.branchesOf(session)).includes(branch)
                        : false,
            })),
        );
        ranked.sort(
            (a, b) =>
                Number(b.onBranch) - Number(a.onBranch) ||
                Number(a.session.archived ?? false) - Number(b.session.archived ?? false) ||
                b.session.activeAt - a.session.activeAt,
        );
        return ranked[0]?.session ?? null;
    }

    /** Running, or with a conversation and a folder to resume it in. */
    private reachable(session: IssueSessionCandidate): boolean {
        if (this.deps.notTheirs(session.sessionId)) return false;
        if (this.deps.prompter.runningId(session.sessionId)) return true;
        if (!session.folder) return false;
        return isRemoteProjectPath(session.projectPath)
            ? !this.deps.agentlessRemote(session.projectPath)
            : this.deps.exists(session.projectPath);
    }

    private async deliver(session: IssueSessionCandidate, text: string): Promise<ReviewActionResult> {
        const {prompter, launcher, renderer, log} = this.deps;
        const {sessionId, projectPath} = session;
        if (!prompter.runningId(sessionId)) {
            const remote = isRemoteProjectPath(projectPath) ? {type: 'remote', remoteKind: 'claude'} : {};
            const opened = await launcher.open({
                sessionId,
                projectPath,
                isNew: false,
                options: {...this.deps.optionsFor(projectPath), ...remote},
            });
            if (!opened.ok) return {error: `Its session could not be resumed: ${opened.error ?? 'it did not open'}`};
            renderer.sessionStarted(sessionId, projectPath);
            if (!(await this.atPrompt(sessionId))) {
                return {error: 'Its session was resumed but did not come to its prompt. Nothing was sent.'};
            }
        }
        const running = prompter.runningId(sessionId);
        if (!running) return {error: 'Its session ended before the message was sent.'};
        if (prompter.isBusy(running)) {
            return {error: 'Its session is working. Nothing was sent; try again when its turn is over.'};
        }
        prompter.send(running, text);
        log.info(`[review] sent the review to session=${running}`);
        return {ok: true};
    }

    /** Whether the session came to its prompt in time. */
    private atPrompt(sessionId: string): Promise<boolean> {
        const {prompter, timers} = this.deps;
        if (!prompter.isBusy(sessionId)) return Promise.resolve(true);
        return new Promise((resolve) => {
            const settle = (ready: boolean): void => {
                idle.dispose();
                exit.dispose();
                timers.clearTimeout(timer);
                resolve(ready);
            };
            const idle = prompter.onIdle(sessionId, () => {
                if (!prompter.isBusy(sessionId)) settle(true);
            });
            const exit = prompter.onExit(sessionId, () => settle(false));
            const timer = timers.setTimeout(() => settle(false), PROMPT_WAIT_MS);
        });
    }

    /** No session opened it: one that worked on its branch, else a new one there. */
    private async startOn(pr: PullRequestNow, message: PullRequestMessage): Promise<ReviewActionResult> {
        const {worktrees} = this.deps;
        const {repository, number} = message;
        const {branch} = pr;
        const at = await this.checkoutFor(pr, repository);
        if ('error' in at) return at;

        let prepared = await worktrees.prepare(at);
        if (!prepared.ok && prepared.existing) {
            const {sessionId} = prepared.existing;
            const known = this.deps.sessions().find((session) => session.sessionId === sessionId);
            if (known && this.reachable(known)) return this.deliver(known, message.text);
            prepared = await worktrees.prepare({root: at.root, branch, existing: 'reuse'});
        }
        if (!prepared.ok) return {error: prepared.reason};
        const prompt = newSessionMessage({repository, number, branch}, message.text);
        return this.startIn(prepared.worktreePath, message, prompt);
    }

    /** Where a worktree of the PR's branch comes from, freshly fetched; or why there can be none. */
    private async checkoutFor(
        pr: PullRequestNow,
        repository: string,
    ): Promise<Pick<Required<BranchWorktreeRequest>, 'root' | 'branch' | 'base'> | {readonly error: string}> {
        const {branch} = pr;
        if (!pr.headRepository || !sameRepository(pr.headRepository, repository)) {
            return {error: 'Its branch is in a fork, so no session can be started on it here.'};
        }
        if (!isErrandBranch(branch)) return {error: `"${branch}" is not a branch a session can start on.`};
        const root = await this.deps.checkoutOf(repository);
        if (!root) return {error: `There is no local project for ${repository}.`};
        const fetched = await this.deps.git.fetchBranch(root, branch);
        if (!fetched.ok) return {error: `${branch} could not be fetched: ${fetched.reason}`};
        return {root, branch, base: () => Promise.resolve({base: `origin/${branch}`, warnings: []})};
    }

    /** A new session in this worktree, starting on `initialPrompt`, with its row in the sidebar. */
    private async startIn(
        worktreePath: string,
        {repository, number}: {readonly repository: string; readonly number: number},
        initialPrompt: string,
    ): Promise<ReviewActionResult> {
        const {launcher, renderer, ids, log} = this.deps;
        const sessionId = ids.newId();
        const {worktree: _worktree, ...options} = this.deps.optionsFor(worktreePath);
        const opened = await launcher.open({
            sessionId,
            projectPath: worktreePath,
            isNew: true,
            options: {...options, initialPrompt},
        });
        if (!opened.ok) return {error: `No session could be started: ${opened.error ?? 'it did not open'}`};
        renderer.sessionStarted(sessionId, worktreePath);
        log.info(`[review] ${repository}#${number}: session=${sessionId} started in ${worktreePath}`);
        return {ok: true};
    }
}
