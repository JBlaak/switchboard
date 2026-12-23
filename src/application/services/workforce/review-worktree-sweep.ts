/**
 * Clears away the scratch worktrees the Reviewer read PRs in, once nothing
 * needs them: a story keeps its worktree while its note is for the user, so a
 * push or a question goes on where she was.
 *
 * Only worktrees she made (`worker-reviewer-<stamp>`) and only after a day.
 * Never one a session of the user's works in, nor one whose note was taken
 * over: what is in there is theirs. Git refuses one with uncommitted changes,
 * and that is left as it is.
 */
import {basename, dirname, sep} from 'node:path';
import {isStoryNote} from '../../../domain/workforce/review-story';
import type {Note} from '../../../domain/workforce/notes';
import type {Clock} from '../../ports/clock';
import type {GitWorkspace, GitWorktrees} from '../../ports/git-workspace';
import type {Logger} from '../../ports/logger';
import type {WorkforceService} from './workforce-service';

export const REVIEW_WORKTREE_SWEEP_MS = 6 * 60 * 60_000;
const KEEP_MS = 24 * 60 * 60_000;
/** Far more notes than a sweep's worktrees can come from. */
const HISTORY = 2_000;
const HERS = /^worker-(reviewer-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d))$/;

export interface ReviewWorktreeSweepDeps {
    workforce: Pick<WorkforceService, 'history'>;
    checkoutOf(repository: string): Promise<string | null>;
    git: Pick<GitWorkspace, 'worktrees'> & Pick<GitWorktrees, 'removeWorktree' | 'deleteBranch'>;
    /** Where the user's own sessions, and every running one, work. */
    sessionPaths(): string[];
    clock: Clock;
    log: Logger;
}

export class ReviewWorktreeSweep {
    private going = false;

    constructor(private readonly deps: ReviewWorktreeSweepDeps) {}

    public async sweep(): Promise<void> {
        if (this.going) return;
        this.going = true;
        try {
            const notes = this.deps.workforce.history('reviewer', HISTORY);
            const kept = notes.filter((n) => n.state === 'for-you' || n.outcome === 'taken-over').flatMap(worktreeOf);
            const projects = new Set<string>();
            for (const repository of new Set(notes.flatMap(repositoryOf))) {
                const project = await this.deps.checkoutOf(repository);
                if (project) projects.add(project);
            }
            for (const project of projects) await this.clear(project, kept);
        } catch (err) {
            this.deps.log.warn('[workforce] could not clear review worktrees:', (err as Error).message);
        } finally {
            this.going = false;
        }
    }

    private async clear(project: string, kept: readonly string[]): Promise<void> {
        for (const {path} of await this.deps.git.worktrees(project)) {
            const madeAt = madeByHer(path);
            if (madeAt === null || this.deps.clock.now() - madeAt < KEEP_MS) continue;
            // Asked again each time: a session may have started there meanwhile.
            const used = [...kept, ...this.deps.sessionPaths()];
            if (used.some((at) => at === path || at.startsWith(path + sep))) continue;
            const removed = await this.deps.git.removeWorktree(project, path);
            if (!removed.ok) {
                this.deps.log.info(`[workforce] kept ${path}: ${removed.reason}`);
                continue;
            }
            // She reads on a detached head, so her branch never got a commit.
            await this.deps.git.deleteBranch(project, basename(path).replace(HERS, 'worker/$1'));
        }
    }
}

function madeByHer(path: string): number | null {
    const match = HERS.exec(basename(path));
    if (!match || basename(dirname(path)) !== 'worktrees') return null;
    const [year, month, day, hour, minute, second] = match.slice(2).map(Number) as number[];
    return new Date(year!, month! - 1, day, hour, minute, second).getTime();
}

function worktreeOf(note: Note): string[] {
    const worktree = (note.draft as {worktree?: unknown} | null)?.worktree;
    return typeof worktree === 'string' ? [worktree] : [];
}

function repositoryOf(note: Note): string[] {
    const draft = note.draft as {kind?: unknown; repository?: unknown} | null;
    // Reviews from before the stories left worktrees too.
    return (isStoryNote(draft) || draft?.kind === 'review') && typeof draft.repository === 'string'
        ? [draft.repository]
        : [];
}
