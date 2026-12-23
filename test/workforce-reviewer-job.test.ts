/** Patricia's job adapter (#575) with a fake GitHub and fake story runs: look, draft, prepare, held and staleness. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {WorkCandidate} from '../src/application/ports/worker-job';
import {ReviewerJob} from '../src/application/services/workforce/reviewer-job';
import type {StoryOutcome, StoryRequest} from '../src/application/services/workforce/story-runs';
import type {OpenPullRequest} from '../src/domain/merge-manager/not-landed';
import {placeNote, takenOver, wentStale} from '../src/domain/workforce/notes';
import type {Note, NoteInput, NoteResult} from '../src/domain/workforce/notes';
import {IDLE_MS, REQUEST_WAIT_MS, heldLine} from '../src/domain/workforce/review-ready';
import type {ReviewStory, StoryNote} from '../src/domain/workforce/review-story';
import {RETRY_AFTER_MS} from '../src/domain/workforce/reviewer';
import type {PreparationFacts, ReviewRequest, ReviewRequests} from '../src/domain/workforce/reviewer';
import {silentLog} from './support/fakes';
import {huddlesWith} from './support/workforce';

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function pr(number: number) {
    return {
        repository: 'acme/web',
        number,
        title: `Change ${number}`,
        url: `https://github.com/acme/web/pull/${number}`,
        isDraft: false,
        headSha: `head${number}`,
        headRef: `branch-${number}`,
        baseRef: 'main',
    };
}

function request(number: number, fields: Partial<ReviewRequest> = {}): ReviewRequest {
    return {...pr(number), author: 'jane', crossRepository: false, updatedAt: NOW, ...fields};
}

function open(number: number, fields: Partial<OpenPullRequest> = {}): OpenPullRequest {
    return {
        ...pr(number),
        createdAt: NOW - HOUR,
        reviewDecision: null,
        mergeable: 'MERGEABLE',
        checks: 'success',
        reviewRequested: [],
        changesRequestedBy: [],
        approvedBy: [],
        ...fields,
    };
}

function facts(number: number, fields: Partial<PreparationFacts> = {}): PreparationFacts {
    return {
        ...pr(number),
        state: 'OPEN',
        author: 'jane',
        own: false,
        trusted: true,
        baseSha: 'base',
        mergeable: 'MERGEABLE',
        checks: 'success',
        openThreads: 0,
        changesRequested: false,
        lastCommitAt: NOW - HOUR,
        automatedReview: false,
        changedFiles: 1,
        files: [{path: 'src/a.ts', lines: 5}],
        ...fields,
    };
}
const mine = (number: number, fields: Partial<PreparationFacts> = {}) =>
    facts(number, {own: true, author: 'joris', ...fields});

const STORY: ReviewStory = {
    headline: 'Follows the system theme.',
    quick: null,
    answers: [],
    behaviours: [],
    decisions: [],
    findings: [],
    diagram: null,
};

/** A board that keeps notes as the workforce service does. */
function setup() {
    const now = {t: NOW};
    const world = {
        requests: {requests: [], complete: true} as ReviewRequests | null,
        own: [] as OpenPullRequest[] | null,
        facts: [] as PreparationFacts[],
        landed: new Set<number>(),
        working: new Set<number>(),
        canDraft: true,
        outcome: null as StoryOutcome | null,
    };
    const asked: number[][] = [];
    const runs: StoryRequest[] = [];
    const notes: Note[] = [];
    let ids = 0;
    const putUp = (input: NoteInput): NoteResult => {
        const {note} = placeNote(notes, input, `n${++ids}`, now.t);
        const at = notes.findIndex((had) => had.id === note.id);
        if (at < 0) notes.push(note);
        else notes[at] = note;
        return {ok: true, note};
    };
    const job = new ReviewerJob({
        github: {
            reviewRequests: async () => world.requests,
            preparationFacts: async (prs) => {
                asked.push(prs.map((wanted) => wanted.number));
                return world.facts.filter((read) => prs.some((wanted) => wanted.number === read.number));
            },
        },
        ownPullRequests: async () => world.own,
        stories: {
            prepare: async (req) => {
                runs.push(req);
                const note = {...req.note, story: STORY, worktree: '/w'};
                return world.outcome ?? {kind: 'story', note, sessionId: `read-${req.note.number}`};
            },
        },
        workforce: {
            isHired: () => true,
            openNotes: () => notes.filter((note) => note.state === 'for-you'),
            latestAbout: (_worker, key) => notes.filter((note) => note.source?.key === key).at(-1) ?? null,
            note: (id) => notes.find((note) => note.id === id) ?? null,
            putUp,
            redrafted: () => ({error: 'not kept in this fake'}),
        },
        projectFor: async (repository) => (repository === 'acme/web' ? '/code/web' : null),
        landed: (_repository, number) => world.landed.has(number),
        sessionWorking: (_repository, number) => world.working.has(number),
        canDraft: async () => world.canDraft,
        clock: {now: () => now.t},
        log: silentLog,
    });
    const look = async (): Promise<readonly WorkCandidate[]> => {
        const result = await job.look();
        assert.equal(result.kind, 'found');
        return result.kind === 'found' ? result.candidates : [];
    };
    /** One look, everything it found put up. */
    const round = async (): Promise<void> => {
        for (const candidate of await look()) {
            const input = await job.draft(candidate);
            if (input) putUp(input);
        }
    };
    const board = () =>
        notes
            .filter((note) => note.state === 'for-you')
            .map((note) => note.draft as StoryNote)
            .map((draft) => [draft.number, draft.story ? 'story' : (draft.notPrepared?.why ?? 'waiting')]);
    /** What the loop does after a look. */
    const sweep = async (): Promise<void> => {
        for (const [i, note] of notes.entries()) {
            if (note.state !== 'for-you' || !(await job.isStale(note))) continue;
            const ended = wentStale(note, now.t);
            if ('ok' in ended) notes[i] = ended.note;
        }
    };
    return {job, world, now, asked, runs, notes, look, round, board, sweep};
}

test('a look finds review requests and own PRs that are ready, and one draft makes one story note', async () => {
    /* Given */
    const {world, round, board, notes, runs} = setup();
    world.requests = {requests: [request(12)], complete: true};
    world.own = [open(7)];
    world.facts = [facts(12), mine(7)];

    /* When */
    await round();

    /* Then */
    assert.deepEqual(board().sort(), [
        [12, 'story'],
        [7, 'story'],
    ]);
    const own = notes.find((note) => (note.draft as StoryNote).number === 7)!;
    assert.deepEqual(
        [(own.draft as StoryNote).owner, own.title, own.sessionId, own.source],
        ['own', '#7 · Change 7', 'read-7', {key: 'review:acme/web#7', version: 'head7'}],
    );
    assert.deepEqual([runs[0].projectPath, runs[0].asked, runs[0].deep], ['/code/web', false, false]);
});

test('GitHub is unknown only when neither list could be read, never nothing new', async () => {
    /* Given */
    const {job, world, look} = setup();
    world.requests = null;
    world.own = [open(7)];
    world.facts = [mine(7)];

    /* When */
    const partly = await look();
    world.own = null;
    const none = await job.look();

    /* Then */
    assert.equal(partly.length, 1);
    assert.equal(none.kind, 'unknown');
});

test('own PRs that are not ready stay off the board with their reason, and cost no read when the list tells', async () => {
    /* Given */
    const {job, world, round, board, asked} = setup();
    world.own = [open(1, {isDraft: true}), open(2, {checks: 'pending'}), ...[3, 4, 5, 6, 7].map((n) => open(n))];
    world.landed.add(3);
    world.working.add(4);
    world.facts = [
        mine(5, {openThreads: 2}),
        mine(6, {lastCommitAt: NOW - MINUTE}),
        mine(7, {lastCommitAt: NOW - IDLE_MS - 1}),
    ];
    const told: number[] = [];
    job.onChanged(() => void told.push(job.held().length));

    /* When */
    await round();
    await round();

    /* Then */
    assert.deepEqual(board(), []);
    assert.deepEqual(asked[0], [5, 6, 7]);
    assert.equal(
        heldLine(job.held()),
        'Not ready yet: 1 session working · 1 draft · 1 CI running · 1 open thread · 1 just pushed · 1 idle for a week',
    );
    assert.deepEqual(told, [7]);
});

test('an external author, a missing project and an idle request go up at once, without a run', async () => {
    /* Given */
    const {world, round, board, runs, look} = setup();
    world.requests = {
        requests: [
            request(1),
            request(2, {repository: 'acme/elsewhere'}),
            request(3, {updatedAt: NOW - IDLE_MS - 1}),
            request(4, {isDraft: true}),
        ],
        complete: true,
    };
    world.facts = [facts(1, {trusted: false})];

    /* When */
    await round();
    const again = await look();

    /* Then */
    assert.deepEqual(board(), [
        [2, 'no-project'],
        [3, 'idle'],
        [1, 'external'],
    ]);
    assert.deepEqual(runs, []);
    assert.deepEqual(again, []);
});

test('out of share, a PR goes up without a story after 30 minutes and gets one when the share is back', async () => {
    /* Given */
    const {world, now, round, board} = setup();
    world.requests = {requests: [request(12)], complete: true};
    world.facts = [facts(12)];
    world.canDraft = false;

    /* When */
    await round();
    const early = board();
    now.t += REQUEST_WAIT_MS;
    await round();
    const waited = board();
    world.canDraft = true;
    await round();

    /* Then */
    assert.deepEqual(early, []);
    assert.deepEqual(waited, [[12, 'out-of-share']]);
    assert.deepEqual(board(), [[12, 'story']]);
});

test('with too many waiting, the longest waiting run and the rest go up after 30 minutes', async () => {
    /* Given */
    const {world, now, look, job} = setup();
    world.requests = {requests: [1, 2, 3].map((n) => request(n)), complete: true};
    world.facts = [1, 2, 3].map((n) => facts(n));
    await look();
    now.t += REQUEST_WAIT_MS;

    /* When */
    const found = await look();

    /* Then */
    assert.deepEqual(
        found.map((c) => [c.source.key, c.free ?? false]),
        [
            ['review:acme/web#1', false],
            ['review:acme/web#2', false],
            ['review:acme/web#3', true],
        ],
    );
    const waiting = (await job.draft(found[2]))!.draft as StoryNote;
    assert.deepEqual([waiting.story, waiting.notPrepared], [null, null]);
});

test('a stack is one note for its bottom PR, and says when another PR is put on top', async () => {
    /* Given */
    const {world, round, board, notes, runs} = setup();
    world.own = [open(2, {baseRef: 'branch-1'}), open(1)];
    world.facts = [mine(1), mine(2), mine(3)];
    await round();
    const before = (notes[0].draft as StoryNote).above;

    /* When */
    world.own.push(open(3, {baseRef: 'branch-2'}));
    await round();

    /* Then */
    assert.deepEqual(board(), [[1, 'story']]);
    assert.equal(before, 1);
    assert.equal((notes[0].draft as StoryNote).above, 2);
    assert.equal(notes[0].sessionId, 'read-1');
    assert.equal(runs.length, 1);
});

test('after a push the note stays, and ten quiet minutes later it is brought up to date from its session', async () => {
    /* Given */
    const {world, now, round, runs, notes, job} = setup();
    world.requests = {requests: [request(12)], complete: true};
    world.facts = [facts(12)];
    await round();
    now.t += HOUR;
    world.requests = {requests: [request(12, {headSha: 'pushed', updatedAt: now.t})], complete: true};
    // The commit itself is older than its push.
    world.facts = [facts(12, {headSha: 'pushed'})];

    /* When */
    await round();
    const early = runs.length;
    const stale = await job.isStale(notes[0]);
    now.t += 10 * MINUTE;
    await round();

    /* Then */
    assert.equal(early, 1);
    assert.equal(stale, false);
    assert.equal(runs.length, 2);
    assert.deepEqual([runs[1].before?.note.headSha, runs[1].before?.sessionId], ['head12', 'read-12']);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].source?.version, 'pushed');
});

test('an answer that cannot be used goes up as failed and is not tried again at that head', async () => {
    /* Given */
    const {world, round, board, runs, notes} = setup();
    world.requests = {requests: [request(12)], complete: true};
    world.facts = [facts(12)];
    world.outcome = {kind: 'failed', reason: 'no readable JSON', sessionId: 'r', why: 'answer'};

    /* When */
    await round();
    await round();

    /* Then */
    assert.deepEqual(board(), [[12, 'failed']]);
    assert.equal((notes[0].draft as StoryNote).notPrepared?.detail, 'no readable JSON');
    assert.equal(runs.length, 1);
});

test('a note goes stale when its PR merged, landed, or no longer asks for a review', async () => {
    /* Given */
    const {job, world, now, round, notes} = setup();
    world.requests = {requests: [request(12)], complete: true};
    world.own = [open(1), open(2)];
    world.facts = [facts(12), mine(1), mine(2)];
    await round();
    await round();
    const staleOnes = async () => {
        const stale: number[] = [];
        for (const note of notes) if (await job.isStale(note)) stale.push((note.draft as StoryNote).number);
        return stale.sort((a, b) => a - b);
    };
    const before = await staleOnes();
    now.t += HOUR;

    /* When */
    world.requests = {requests: [], complete: true};
    world.own = [open(2)];
    world.facts = [mine(1, {state: 'MERGED'}), mine(2)];
    world.landed.add(2);
    await round();

    /* Then */
    assert.equal(notes.length, 3);
    assert.deepEqual(before, []);
    assert.deepEqual(await staleOnes(), [1, 2, 12]);
});

test('an own PR the list no longer has is not stale until GitHub says it closed', async () => {
    /* Given */
    const {job, world, round, notes} = setup();
    world.own = [open(1)];
    world.facts = [mine(1)];
    await round();

    /* When */
    world.own = [];
    await round();

    /* Then */
    assert.equal(await job.isStale(notes[0]), false);
});

test('a review drafted before the stories goes stale; her memory and connector notes do not', async () => {
    /* Given */
    const {job} = setup();
    const note = (key: string, draft: unknown) => ({source: {key, version: 'v'}, draft, state: 'for-you'}) as Note;
    const notes = [
        note('review:acme/web#12', {kind: 'review', summary: 's'}),
        note('memory:reviewer/general.md', null),
        note('connector:Slack', null),
    ];

    /* When */
    const stale = await Promise.all(notes.map((n) => job.isStale(n)));

    /* Then */
    assert.deepEqual(stale, [true, false, false]);
});

// ── Back again ──

test('a PR that is back at the same head after its note went stale is prepared again, a landed one is not', async () => {
    /* Given */
    const {world, now, round, sweep, board, runs} = setup();
    const both = {requests: [request(12), request(13)], complete: true};
    world.requests = both;
    world.own = [open(1)];
    world.facts = [facts(12), facts(13), mine(1)];
    await round();
    await round();
    const first = runs.length;
    now.t += MINUTE;

    /* When */
    // 12 no longer asked of the user, 13 landed, 1 closed.
    world.requests = {requests: [request(13)], complete: true};
    world.landed.add(13);
    world.own = [];
    world.facts = [mine(1, {state: 'CLOSED'})];
    await round();
    await sweep();
    const gone = board();
    await round();
    const whileGone = runs.length;
    now.t += MINUTE;
    world.requests = both;
    world.landed.clear();
    world.own = [open(1)];
    world.facts = [facts(12), facts(13), mine(1)];
    await round();
    await round();
    await sweep();

    /* Then */
    assert.deepEqual([first, whileGone, runs.length], [3, 3, 6]);
    assert.deepEqual(gone, []);
    assert.deepEqual(board().sort(), [
        [1, 'story'],
        [12, 'story'],
        [13, 'story'],
    ]);
});

test('a landed review request gets no note without a story either, which would go stale at once', async () => {
    /* Given */
    const {world, round, sweep, notes} = setup();
    world.requests = {requests: [request(2, {repository: 'acme/elsewhere'})], complete: true};
    await round();
    world.landed.add(2);
    await sweep();

    /* When */
    await round();

    /* Then */
    assert.deepEqual(
        notes.map((note) => note.outcome),
        ['stale'],
    );
});

test('a review drafted before the stories makes place for a story at the same head', async () => {
    /* Given */
    const {world, notes, sweep, round, board} = setup();
    const old = placeNote(
        [],
        {
            worker: 'reviewer',
            kind: 'prepared',
            title: 'Review',
            detail: '',
            draft: {kind: 'review'},
            source: {key: 'review:acme/web#12', version: 'head12'},
            sessionId: null,
        },
        'old',
        NOW - HOUR,
    );
    notes.push(old.note);
    await sweep();
    world.requests = {requests: [request(12)], complete: true};
    world.facts = [facts(12)];

    /* When */
    await round();

    /* Then */
    assert.equal(notes.length, 2);
    assert.deepEqual(board(), [[12, 'story']]);
});

test('a PR the user answered stays answered at that head, also by Prepare it', async () => {
    /* Given */
    const {job, world, notes, round, runs} = setup();
    world.requests = {requests: [request(12)], complete: true};
    world.facts = [facts(12)];
    await round();
    const answered = takenOver(notes[0], NOW);
    if ('ok' in answered) notes[0] = answered.note;

    /* When */
    await round();
    const asked = await job.prepare({repository: 'acme/web', number: 12}, {deep: false});

    /* Then */
    assert.deepEqual(asked, {error: 'That note was answered already.'});
    assert.equal(runs.length, 1);
});

// ── Trying again ──

test('a run that did not finish is tried again after a rest, and goes up as failed after the last', async () => {
    /* Given */
    const {world, now, round, board, runs} = setup();
    world.requests = {requests: [request(12)], complete: true};
    world.facts = [facts(12)];
    world.outcome = {kind: 'failed', reason: 'exit 1', sessionId: null, why: 'run'};
    const seen: unknown[] = [];

    /* When */
    await round();
    await round();
    seen.push([runs.length, board()]);
    now.t += RETRY_AFTER_MS[0];
    await round();
    await round();
    seen.push([runs.length, board()]);
    now.t += RETRY_AFTER_MS[1];
    await round();
    await round();
    seen.push([runs.length, board()]);

    /* Then */
    assert.deepEqual(seen, [
        [1, []],
        [2, [[12, 'waiting']]],
        [3, [[12, 'failed']]],
    ]);
});

test('a usage limit ends the look, and every PR gets its story once it is over', async () => {
    /* Given */
    const {world, now, round, board, runs} = setup();
    world.requests = {requests: [1, 2, 3].map((n) => request(n)), complete: true};
    world.facts = [1, 2, 3].map((n) => facts(n));
    world.outcome = {kind: 'failed', reason: 'exit 1', sessionId: null, why: 'ran-out'};

    /* When */
    await round();
    const inOneLook = runs.length;
    await round();
    await round();
    world.outcome = null;
    now.t += RETRY_AFTER_MS[0];
    await round();
    await round();

    /* Then */
    assert.equal(inOneLook, 1);
    assert.deepEqual(board().sort(), [
        [1, 'story'],
        [2, 'story'],
        [3, 'story'],
    ]);
});

test('Prepare it that did not finish says why and settles nothing', async () => {
    /* Given */
    const {job, world, now, round, board} = setup();
    world.requests = {requests: [request(12)], complete: true};
    world.facts = [facts(12)];
    world.outcome = {kind: 'failed', reason: 'its 30 min limit', sessionId: null, why: 'run'};

    /* When */
    await job.prepare({repository: 'acme/web', number: 12}, {deep: false}); // not known as requested yet
    await job.look();
    await job.prepare({repository: 'acme/web', number: 12}, {deep: false});
    const ended = await job.finished('acme/web', 12);
    const after = board();
    world.outcome = null;
    now.t += RETRY_AFTER_MS[0];
    await round();

    /* Then */
    assert.deepEqual(ended, {error: 'its 30 min limit'});
    assert.deepEqual(after, []);
    assert.deepEqual(board(), [[12, 'story']]);
});

test('a PR pushed to, landed, merged, no longer ready or no longer asked for since the look is not run', async () => {
    /* Given */
    const changes: ((s: ReturnType<typeof setup>) => void | Promise<unknown>)[] = [
        ({world}) => void (world.facts = [mine(1, {headSha: 'pushed'})]),
        ({world}) => void world.landed.add(1),
        ({world}) => void (world.facts = [mine(1, {state: 'MERGED'})]),
        ({world}) => void (world.facts = [mine(1, {openThreads: 1})]),
        ({world}) => void (world.facts = []),
    ];
    const ran: number[] = [];

    /* When */
    for (const change of [() => undefined, ...changes]) {
        const s = setup();
        s.world.own = [open(1)];
        s.world.facts = [mine(1)];
        const [found] = await s.look();
        await change(s);
        await s.job.draft(found);
        ran.push(s.runs.length);
    }
    const asked = setup();
    asked.world.requests = {requests: [request(12)], complete: true};
    asked.world.facts = [facts(12)];
    const [found] = await asked.look();
    asked.world.requests = {requests: [], complete: true};
    await asked.look();
    await asked.job.draft(found);

    /* Then */
    assert.deepEqual(ran, [1, 0, 0, 0, 0, 0]);
    assert.equal(asked.runs.length, 0);
});

// ── Prepare it ──

test('Prepare it works on an idle PR without a note, out of share, and in full when asked', async () => {
    /* Given */
    const {job, world, runs, board} = setup();
    world.canDraft = false;
    world.facts = [mine(7, {lastCommitAt: NOW - 2 * IDLE_MS})];
    const target = {repository: 'acme/web', number: 7};

    /* When */
    const [started, twice] = await Promise.all([job.prepare(target, {deep: true}), job.prepare(target, {deep: false})]);
    await job.finished('acme/web', 7);

    /* Then */
    assert.deepEqual(started, {ok: true});
    assert.deepEqual(twice, {error: 'She is preparing it already.'});
    assert.deepEqual([runs.length, runs[0].asked, runs[0].deep], [1, true, true]);
    assert.deepEqual(board(), [[7, 'story']]);
    assert.equal(job.isPreparing('acme/web', 7), false);
});

test('Prepare it on a note runs again; a failure keeps the story that was there', async () => {
    /* Given */
    const {job, world, round, notes, board, runs} = setup();
    world.requests = {requests: [request(12)], complete: true};
    world.facts = [facts(12)];
    await round();
    world.outcome = {kind: 'failed', reason: 'no readable JSON', sessionId: 'r', why: 'answer'};

    /* When */
    const started = await job.prepare(notes[0].id, {deep: true});
    await job.finished('acme/web', 12);

    /* Then */
    assert.deepEqual(started, {ok: true});
    assert.equal(runs.length, 2);
    assert.deepEqual(board(), [[12, 'story']]);
});

test('Prepare it refuses an external author, a PR that is not ready, and one that is not asked of the user', async () => {
    /* Given */
    const {job, world, runs} = setup();
    world.facts = [facts(1, {trusted: false}), mine(2, {openThreads: 1}), facts(3), mine(4, {state: 'MERGED'})];

    /* When */
    const answers = await Promise.all(
        [1, 2, 3, 4, 5].map((number) => job.prepare({repository: 'acme/web', number}, {deep: false})),
    );

    /* Then */
    assert.deepEqual(answers, [
        {error: 'External author, not prepared.'},
        {error: 'Not ready yet: open thread.'},
        {error: 'Your review of it is not requested.'},
        {error: 'It is merged or closed.'},
        {error: 'GitHub does not know this pull request.'},
    ]);
    assert.deepEqual(runs, []);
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
