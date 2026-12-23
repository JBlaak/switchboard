/** Patricia's job adapter (#575) with a fake GitHub and fake runs: look, draft, send, redraft and staleness. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {GitHubWrite} from '../src/application/ports/github-cli';
import type {GitHubReviews, ReviewToPost} from '../src/application/ports/github-reviews';
import {ReviewerJob} from '../src/application/services/workforce/reviewer-job';
import type {WorkerDraftRequest, WorkerDraftResult} from '../src/application/services/workforce/worker-runs';
import type {JobId} from '../src/domain/workforce/catalogue';
import type {Note, NoteInput, NoteResult} from '../src/domain/workforce/notes';
import type {ReviewDraft, ReviewRequest, ReviewRequests} from '../src/domain/workforce/reviewer';
import type {WorkerLookRequest} from '../src/application/ports/worker-look';
import type {Huddling} from '../src/application/services/workforce/huddles';
import {silentLog} from './support/fakes';
import {huddlesWith} from './support/workforce';

const NOW = 1_700_000_000_000;

function request(number: number, fields: Partial<ReviewRequest> = {}): ReviewRequest {
    return {
        repository: 'acme/web',
        number,
        title: `Change ${number}`,
        url: `https://github.com/acme/web/pull/${number}`,
        author: 'jane',
        headSha: `head${number}`,
        isDraft: false,
        ...fields,
    };
}

const REVIEW_TEXT = [
    'Done.',
    '```json',
    JSON.stringify({
        summary: 'One problem.',
        verdict: 'REQUEST_CHANGES',
        comments: [{path: 'src/a.ts', line: 4, side: 'RIGHT', body: 'Off by one.'}],
    }),
    '```',
].join('\n');

class FakeGitHub implements GitHubReviews {
    public read: ReviewRequests | null = {requests: [], complete: true};
    public readonly posted: Array<{repository: string; number: number; review: ReviewToPost}> = [];
    public postAnswer: GitHubWrite<{url: string | null}> = {
        ok: true,
        url: 'https://github.com/acme/web/pull/12#review-1',
    };

    public reviewRequests(): Promise<ReviewRequests | null> {
        return Promise.resolve(this.read);
    }

    public postReview(repository: string, number: number, review: ReviewToPost) {
        this.posted.push({repository, number, review});
        return Promise.resolve(this.postAnswer);
    }
}

function setup(options: {history?: Note[]; projects?: Record<string, string>; huddles?: Huddling} = {}) {
    const github = new FakeGitHub();
    const drafts: WorkerDraftRequest[] = [];
    const looks: WorkerLookRequest[] = [];
    const runAnswers: WorkerDraftResult[] = [];
    const redrafted: Array<{id: string; draft: unknown; detail: string | null | undefined}> = [];
    const now = {t: NOW};
    const projects = options.projects ?? {'acme/web': '/code/web'};
    const job = new ReviewerJob({
        github,
        runs: {
            look: async (req) => {
                looks.push(req);
                return {ok: true, text: JSON.stringify({answer: 'Still in review.'}), costUsd: 0.01};
            },
            draft: (req) => {
                drafts.push(req);
                return Promise.resolve(
                    runAnswers.shift() ?? {
                        ok: true,
                        text: REVIEW_TEXT,
                        sessionId: 'draft-1',
                        worktree: '/code/web/.claude/worktrees/worker-reviewer-1',
                        costUsd: 0.1,
                        connectors: {},
                    },
                );
            },
        },
        huddles: options.huddles ?? huddlesWith().huddles,
        memory: {promptBlock: (worker: JobId, repo: string | null) => `memory of ${worker} for ${repo}`},
        workforce: {
            history: () => options.history ?? [],
            redrafted: (id, draft, detail): NoteResult => {
                redrafted.push({id, draft, detail});
                return {error: 'not kept in this fake'};
            },
        },
        projectFor: (repository) => Promise.resolve(projects[repository] ?? null),
        clock: {now: () => now.t},
        log: silentLog,
    });
    return {job, github, looks, drafts, runAnswers, redrafted, now};
}

function asNote(input: NoteInput, fields: Partial<Note> = {}): Note {
    return {
        id: 'n1',
        ...input,
        createdAt: NOW,
        answeredAt: null,
        state: 'for-you',
        outcome: null,
        sentLink: null,
        reason: null,
        changes: [],
        redrafting: false,
        memoryDiff: null,
        ...fields,
    } as Note;
}

test('a look finds the PRs waiting on your review that have a local project to check them out in', async () => {
    /* Given */
    const {job, github} = setup();
    github.read = {
        requests: [request(12), request(13, {repository: 'acme/nowhere'}), request(14, {isDraft: true})],
        complete: true,
    };

    /* When */
    const look = await job.look();

    /* Then */
    assert.equal(look.kind, 'found');
    assert.deepEqual(look.kind === 'found' && look.candidates.map((c) => [c.source, c.title]), [
        [{key: 'review:acme/web#12', version: 'head12'}, 'Review ready · #12 · Change 12'],
    ]);
});

test('a look that could not ask GitHub is unknown, never nothing new', async () => {
    /* Given */
    const {job, github} = setup();
    github.read = null;

    /* When */
    const look = await job.look();

    /* Then */
    assert.equal(look.kind, 'unknown');
});

test('a PR you already said No to at this head is not drafted again', async () => {
    /* Given */
    const {job, github} = setup({
        history: [
            asNote(
                {
                    worker: 'reviewer',
                    kind: 'prepared',
                    title: 't',
                    detail: '',
                    draft: null,
                    source: {key: 'review:acme/web#12', version: 'head12'},
                    sessionId: null,
                },
                {state: 'done', outcome: 'dropped'},
            ),
        ],
    });
    github.read = {requests: [request(12)], complete: true};

    /* When */
    const look = await job.look();

    /* Then */
    assert.deepEqual(look, {kind: 'found', candidates: []});
});

test("a requested PR is drafted in its project with the repository's memory, and leads to one prepared note", async () => {
    /* Given */
    const {job, github, drafts} = setup();
    github.read = {requests: [request(12)], complete: true};
    const look = await job.look();
    const candidate = look.kind === 'found' ? look.candidates[0] : null;

    /* When */
    const note = await job.draft(candidate!);

    /* Then */
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].worker, 'reviewer');
    assert.equal(drafts[0].systemPrompt, 'memory of reviewer for acme/web');
    assert.equal(drafts[0].start.kind, 'new');
    assert.equal(drafts[0].start.kind === 'new' && drafts[0].start.projectPath, '/code/web');
    assert.match(drafts[0].start.kind === 'new' ? drafts[0].start.task : '', /git checkout --detach head12/);
    assert.deepEqual(note, {
        worker: 'reviewer',
        kind: 'prepared',
        title: 'Review ready · #12 · Change 12',
        detail: 'acme/web · by jane · Request changes · 1 comment',
        draft: {
            kind: 'review',
            repository: 'acme/web',
            number: 12,
            url: 'https://github.com/acme/web/pull/12',
            author: 'jane',
            headSha: 'head12',
            worktree: '/code/web/.claude/worktrees/worker-reviewer-1',
            summary: 'One problem.',
            verdict: 'REQUEST_CHANGES',
            comments: [{path: 'src/a.ts', line: 4, side: 'RIGHT', body: 'Off by one.'}],
        } satisfies ReviewDraft,
        source: {key: 'review:acme/web#12', version: 'head12'},
        sessionId: 'draft-1',
        huddle: null,
    });
});

test('a draft run that answered no review puts nothing up and is not tried again at that head', async () => {
    /* Given */
    const {job, github, runAnswers} = setup();
    github.read = {requests: [request(12)], complete: true};
    runAnswers.push({ok: true, text: 'I gave up.', sessionId: 'd', worktree: null, costUsd: 0.1, connectors: {}});
    const first = await job.look();

    /* When */
    const note = await job.draft(first.kind === 'found' ? first.candidates[0] : (null as never));
    const again = await job.look();

    /* Then */
    assert.equal(note, null);
    assert.deepEqual(again, {kind: 'found', candidates: []});
});

test('a draft refused before it ran (out of share) is tried again at the next look', async () => {
    /* Given */
    const {job, github, runAnswers} = setup();
    github.read = {requests: [request(12)], complete: true};
    runAnswers.push({error: 'Out of share till Monday'});
    const first = await job.look();

    /* When */
    const note = await job.draft(first.kind === 'found' ? first.candidates[0] : (null as never));
    const again = await job.look();

    /* Then */
    assert.equal(note, null);
    assert.equal(again.kind === 'found' && again.candidates.length, 1);
});

test('Post review posts exactly the drafted review on its commit, and answers its page', async () => {
    /* Given */
    const {job, github} = setup();
    github.read = {requests: [request(12)], complete: true};
    const look = await job.look();
    const note = asNote((await job.draft(look.kind === 'found' ? look.candidates[0] : (null as never)))!);

    /* When */
    const sent = await job.send(note);

    /* Then */
    assert.deepEqual(sent, {ok: true, link: 'https://github.com/acme/web/pull/12#review-1'});
    assert.deepEqual(github.posted, [
        {
            repository: 'acme/web',
            number: 12,
            review: {
                summary: 'One problem.',
                verdict: 'REQUEST_CHANGES',
                comments: [{path: 'src/a.ts', line: 4, side: 'RIGHT', body: 'Off by one.'}],
                headSha: 'head12',
            },
        },
    ]);
});

test('a review GitHub refused is not sent, and says why', async () => {
    /* Given */
    const {job, github} = setup();
    github.read = {requests: [request(12)], complete: true};
    github.postAnswer = {ok: false, reason: 'Validation Failed'};
    const look = await job.look();
    const note = asNote((await job.draft(look.kind === 'found' ? look.candidates[0] : (null as never)))!);

    /* When */
    const sent = await job.send(note);

    /* Then */
    assert.deepEqual(sent, {error: 'Could not post the review: Validation Failed'});
});

test('a note whose draft is not a review, or would approve, posts nothing', async () => {
    /* Given */
    const {job, github} = setup();
    const base = {
        worker: 'reviewer' as const,
        kind: 'prepared' as const,
        title: 't',
        detail: '',
        source: {key: 'review:acme/web#12', version: 'head12'},
        sessionId: null,
    };
    const approving = {
        kind: 'review',
        repository: 'acme/web',
        number: 12,
        url: 'u',
        author: null,
        headSha: 'head12',
        worktree: null,
        summary: 'LGTM',
        verdict: 'APPROVE',
        comments: [],
    };

    /* When */
    const answers = [await job.send(asNote({...base, draft: {}})), await job.send(asNote({...base, draft: approving}))];

    /* Then */
    assert.deepEqual(answers, [
        {error: 'This note holds no review to post.'},
        {error: 'This note holds no review to post.'},
    ]);
    assert.deepEqual(github.posted, []);
});

test("Change continues the draft's session in its worktree with the instruction, and redrafts the same note", async () => {
    /* Given */
    const {job, github, drafts, runAnswers, redrafted} = setup();
    github.read = {requests: [request(12)], complete: true};
    const look = await job.look();
    const note = asNote((await job.draft(look.kind === 'found' ? look.candidates[0] : (null as never)))!);
    runAnswers.push({
        ok: true,
        text: '{"summary": "Fine after all.", "verdict": "COMMENT", "comments": []}',
        sessionId: 'draft-1',
        worktree: null,
        costUsd: 0.05,
        connectors: {},
    });

    /* When */
    await job.redraft(note, 'Drop the off-by-one, it is intended');

    /* Then */
    assert.deepEqual(drafts[1].start, {
        kind: 'continue',
        sessionId: 'draft-1',
        cwd: '/code/web/.claude/worktrees/worker-reviewer-1',
    });
    assert.match(drafts[1].instruction, /Drop the off-by-one, it is intended/);
    assert.equal(drafts[1].systemPrompt, 'memory of reviewer for acme/web');
    assert.equal(redrafted.length, 1);
    assert.equal(redrafted[0].id, 'n1');
    assert.deepEqual(
        [
            (redrafted[0].draft as ReviewDraft).summary,
            (redrafted[0].draft as ReviewDraft).verdict,
            (redrafted[0].draft as ReviewDraft).headSha,
        ],
        ['Fine after all.', 'COMMENT', 'head12'],
    );
    assert.equal(redrafted[0].detail, 'acme/web · by jane · Comment · no inline comments');
});

test('a Change that could not run keeps the earlier review and says why', async () => {
    /* Given */
    const {job, github, runAnswers, redrafted} = setup();
    github.read = {requests: [request(12)], complete: true};
    const look = await job.look();
    const note = asNote((await job.draft(look.kind === 'found' ? look.candidates[0] : (null as never)))!);
    runAnswers.push({error: 'its 30 min limit', sessionId: 'draft-1'});

    /* When */
    await job.redraft(note, 'Shorter');

    /* Then */
    assert.equal(redrafted[0].draft, note.draft);
    assert.equal(redrafted[0].detail, 'Could not redraft (its 30 min limit); this is the earlier review.');
});

test('a note goes stale when its PR stops asking you or its head moves, as the last look saw it', async () => {
    /* Given */
    const {job, github, now} = setup();
    github.read = {requests: [request(12), request(13)], complete: true};
    const look = await job.look();
    const candidates = look.kind === 'found' ? look.candidates : [];
    const twelve = asNote((await job.draft(candidates[0]))!, {createdAt: NOW});
    const thirteen = asNote((await job.draft(candidates[1]))!, {id: 'n2', createdAt: NOW});
    const before = [await job.isStale(twelve), await job.isStale(thirteen)];
    now.t = NOW + 600_000;
    github.read = {requests: [request(13, {headSha: 'pushed'})], complete: true};

    /* When */
    await job.look();
    const after = [await job.isStale(twelve), await job.isStale(thirteen)];

    /* Then */
    assert.deepEqual(before, [false, false]);
    assert.deepEqual(after, [true, true]);
});

test('a note is not stale while no look has read GitHub', async () => {
    /* Given */
    const {job} = setup();
    const note = asNote({
        worker: 'reviewer',
        kind: 'prepared',
        title: 't',
        detail: '',
        draft: null,
        source: {key: 'review:acme/web#12', version: 'head12'},
        sessionId: null,
    });

    /* When */
    const stale = await job.isStale(note);

    /* Then */
    assert.equal(stale, false);
});

test('a review that needs a colleague goes on in the same session with what was said', async () => {
    /* Given */
    const {huddles} = huddlesWith({correspondent: () => ({answer: 'Jane agreed to keep the old flag.'})});
    const {job, github, drafts, runAnswers} = setup({huddles});
    github.read = {requests: [request(12)], complete: true};
    runAnswers.push({
        ok: true,
        text: JSON.stringify({ask: [{who: 'Pattie', question: 'Was dropping the flag agreed?'}]}),
        sessionId: 'draft-1',
        worktree: '/code/web/wt',
        costUsd: 0.1,
        connectors: {},
    });
    const look = await job.look();

    /* When */
    const input = await job.draft(look.kind === 'found' ? look.candidates[0]! : assert.fail());

    /* Then */
    assert.equal(drafts.length, 2);
    assert.deepEqual(drafts[1]!.start, {kind: 'continue', sessionId: 'draft-1', cwd: '/code/web/wt'});
    assert.match(drafts[1]!.instruction, /SWITCHBOARD-SAID-BEGIN>>>[\s\S]*keep the old flag/);
    assert.equal(input!.huddle!.length, 2);
    assert.equal(input!.sessionId, 'draft-1');
});

test('she tells a colleague where a pull request stands, with no tools', async () => {
    /* Given */
    const {job, github, looks} = setup();
    github.read = {requests: [request(12)], complete: true};
    await job.look();

    /* When */
    const answer = await job.answer({from: 'correspondent', question: 'Is #12 in?', said: [], mayAsk: []});

    /* Then */
    assert.deepEqual(answer, {answer: 'Still in review.'});
    assert.deepEqual(looks[0]!.tools, []);
    assert.match(looks[0]!.data!, /acme\/web#12/);
});
