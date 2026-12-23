/** Fakes for the review page: a store in memory, a GitHub that posts nothing, and a story note. */
import type {PullRequestCloses} from '../../src/application/ports/github-cli';
import type {
    GitHubUserReviews,
    PullRequestNow,
    ReviewSubmission,
} from '../../src/application/ports/github-user-reviews';
import type {ReviewKey, ReviewStore, StoredReviewRead} from '../../src/application/ports/review-store';
import type {Note} from '../../src/domain/workforce/notes';
import {readStoredReview} from '../../src/domain/workforce/review-actions';
import type {PullRequestFile, StoredReview, UserReview} from '../../src/domain/workforce/review-actions';
import type {Raise} from '../../src/domain/workforce/review-page';
import type {StoryNote} from '../../src/domain/workforce/review-story';

export const HEAD = 'a'.repeat(40);
export const NEWER = 'b'.repeat(40);
export const BASE = 'c'.repeat(40);

export class MemoryReviewStore implements ReviewStore {
    public readonly rows = new Map<string, string>();

    public read(key: ReviewKey): StoredReviewRead {
        const row = this.rows.get(id(key));
        if (row === undefined) return {kind: 'none'};
        const review = row.startsWith('{') ? readStoredReview(JSON.parse(row)) : null;
        return review ? {kind: 'found', review} : {kind: 'unreadable'};
    }

    public save(key: ReviewKey, review: StoredReview): void {
        this.rows.set(id(key), JSON.stringify(review));
    }

    public remove(key: ReviewKey): void {
        this.rows.delete(id(key));
    }

    public keys(): ReviewKey[] {
        return [...this.rows.keys()].map((key) => {
            const [repository, number] = key.split('#');
            return {repository, number: Number(number)};
        });
    }
}

function id(key: ReviewKey): string {
    return `${key.repository.toLowerCase()}#${key.number}`;
}

export class FakeUserReviews implements GitHubUserReviews {
    public now: PullRequestNow | null = {
        state: 'open',
        headSha: HEAD,
        baseSha: BASE,
        branch: 'dark-mode',
        headRepository: 'acme/web',
    };
    /** Answers for the coming reads, before `now`. */
    public readonly next: (PullRequestNow | null)[] = [];
    /** By head commit. */
    public readonly files = new Map<string, PullRequestFile[]>();
    public answer: ReviewSubmission = {kind: 'posted', url: 'https://github.com/acme/web/pull/7#review-1'};
    public readonly submitted: UserReview[] = [];
    public whileSubmitting: () => void = () => {};

    /** What `closingIssues` answers; an error is thrown. */
    public closes: PullRequestCloses[] | null | Error = [];

    public closingIssues(): Promise<PullRequestCloses[] | null> {
        return this.closes instanceof Error ? Promise.reject(this.closes) : Promise.resolve(this.closes);
    }

    public pullRequestNow(): Promise<PullRequestNow | null> {
        return Promise.resolve(this.next.length > 0 ? this.next.shift()! : this.now);
    }

    public comparedFiles(_repository: string, _base: string, head: string): Promise<PullRequestFile[] | null> {
        return Promise.resolve(this.files.get(head) ?? null);
    }

    public submitUserReview(_repository: string, _number: number, review: UserReview): Promise<ReviewSubmission> {
        this.submitted.push(review);
        this.whileSubmitting();
        return Promise.resolve(this.answer);
    }
}

export function changedFile(path: string, patch: string | null): PullRequestFile {
    return {path, previousPath: null, status: 'modified', additions: 1, deletions: 0, patch};
}

export function raiseOf(fields: Partial<Raise> = {}): Raise {
    return {
        id: 'r1',
        about: null,
        anchor: {path: 'src/a.ts', startLine: 2, endLine: 2},
        body: 'Rename this.',
        headSha: HEAD,
        ...fields,
    };
}

export function storyNote(fields: Partial<StoryNote> = {}): StoryNote {
    return {
        kind: 'story',
        owner: 'own',
        repository: 'acme/web',
        number: 7,
        prTitle: 'Dark mode',
        url: 'https://github.com/acme/web/pull/7',
        author: 'jane',
        headSha: HEAD,
        baseSha: BASE,
        checks: 'success',
        above: 0,
        worktree: '/code/web/.claude/worktrees/worker-reviewer-1',
        story: {
            headline: 'Adds dark mode.',
            quick: null,
            answers: [],
            behaviours: [],
            decisions: [{id: 'd1', question: 'Follow the system?', why: '', anchors: []}],
            findings: [],
            diagram: null,
        },
        notPrepared: null,
        screenshots: [{name: 'Settings', before: null, after: 'settings.png'}],
        ...fields,
    };
}

export function noteWith(draft: unknown, fields: Partial<Note> = {}): Note {
    return {
        id: 'n1',
        worker: 'reviewer',
        kind: 'prepared',
        title: 'Dark mode',
        detail: '',
        draft,
        source: {key: 'review:acme/web#7', version: HEAD},
        sessionId: 'patricia-1',
        createdAt: 1,
        answeredAt: null,
        state: 'for-you',
        outcome: null,
        sentLink: null,
        reason: null,
        changes: [],
        redrafting: false,
        memoryDiff: null,
        ...fields,
    };
}
