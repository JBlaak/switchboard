/** Workers' memory (#571): files on hire, prompt blocks, learning diffs with Keep / Edit / Only this once, tidy-ups; fake files and look. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {WorkerMemory} from '../src/application/services/workforce/worker-memory';
import {WorkforceService} from '../src/application/services/workforce/workforce-service';
import {WorkerJobRegistry} from '../src/application/services/workforce/worker-job-registry';
import {ALL_SWITCHES_OFF, WORKFORCE_HIRED_KEY} from '../src/domain/workforce/hire';
import {YES_RULE, generalHeader, repoHeader, seedQuestions} from '../src/domain/workforce/memory';
import {fakeRenderer, silentLog} from './support/fakes';
import {MemoryWorkforceStore, RecordingJob, memorySettings} from './support/workforce';
import {MemoryFiles, ScriptedLook, looked} from './support/worker-memory';
import type {Note, NoteInput, NoteResult} from '../src/domain/workforce/notes';

const MORNING = new Date(2026, 11, 20, 10, 0).getTime();

function world({answers = [] as ReturnType<typeof looked>[]} = {}) {
    const clock = {at: MORNING, now: () => clock.at};
    const registry = new WorkerJobRegistry();
    const job = new RecordingJob('reviewer');
    registry.register(job);
    let next = 0;
    const workforce = new WorkforceService({
        store: new MemoryWorkforceStore(),
        settings: memorySettings({[WORKFORCE_HIRED_KEY]: ['reviewer', 'correspondent']}),
        switches: () => ALL_SWITCHES_OFF,
        jobs: registry,
        archive: () => {},
        renderer: fakeRenderer(),
        clock,
        ids: {newId: () => `n${++next}`},
        log: silentLog,
    });
    const files = new MemoryFiles();
    const look = new ScriptedLook(answers);
    const memory = new WorkerMemory({files, workforce, look, log: silentLog});
    memory.start();
    return {workforce, files, look, memory, job};
}

function input(extra: Partial<NoteInput> = {}): NoteInput {
    return {
        worker: 'reviewer',
        kind: 'prepared',
        title: 'Review #12',
        detail: 'Two comments',
        draft: {verdict: 'comment'},
        source: {key: 'pr:owner/repo#12', version: 'oid-1'},
        sessionId: null,
        ...extra,
    };
}

function ok(result: NoteResult): Note {
    if ('error' in result) assert.fail(result.error);
    return result.note;
}

/** Let the learn listener's look come back. */
function settle(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
}

// ── Files ──

test('hiring makes general.md with the seed answers in it', () => {
    /* Given */
    const {memory, files} = world();
    const [first, second] = seedQuestions('reviewer');

    /* When */
    memory.hire('reviewer', [
        {question: first, answer: 'Lockfiles'},
        {question: second, answer: null},
    ]);

    /* Then */
    const text = files.read('reviewer', 'general.md')!;
    assert.match(text, /^# Patricia · Reviewer: general/);
    assert.match(text, /\*\*What should I never comment on\?\*\*\nLockfiles/);
    assert.ok(!text.includes(second));
});

test("the prompt carries general and the repository's own file only, read as the user last edited them", () => {
    /* Given */
    const {memory, files} = world();
    memory.hire('reviewer');
    files.write('reviewer', 'owner-other.md', `${repoHeader('reviewer', 'owner/other')}- Other repo rule\n`);
    files.write('reviewer', 'general.md', `${generalHeader('reviewer')}- Edited by hand\n`);

    /* When */
    const block = memory.promptBlock('reviewer', 'owner/repo');

    /* Then */
    assert.match(block, /### general\.md[\s\S]*- Edited by hand/);
    assert.match(block, /### owner-repo\.md/);
    assert.doesNotMatch(block, /Other repo rule/);
    assert.ok(files.read('reviewer', 'owner-repo.md'), 'the repository file is made on first use');
});

test('a worker without projects only ever loads general.md', () => {
    /* Given */
    const {memory} = world();

    /* When */
    const block = memory.promptBlock('correspondent', 'owner/repo');

    /* Then */
    assert.match(block, /### general\.md/);
    assert.doesNotMatch(block, /owner-repo/);
});

test("the desk lists a worker's files, general first, and writes the user's edit as given", () => {
    /* Given */
    const {memory, files} = world();
    memory.hire('reviewer');
    files.write('reviewer', 'a-repo.md', '# A\n');

    /* When */
    const written = memory.write('reviewer', 'general.md', '# Mine');
    const refused = memory.write('reviewer', '../escape.md', 'x');
    const listed = memory.files('reviewer');

    /* Then */
    assert.deepEqual(written, {ok: true});
    assert.deepEqual(refused, {error: 'That is not a memory file.'});
    assert.deepEqual(listed, [
        {file: 'general.md', text: '# Mine\n'},
        {file: 'a-repo.md', text: '# A\n'},
    ]);
});

// ── Learning ──

test('No, because… gets a proposed memory change on the note, made by a look with the answer as data', async () => {
    /* Given */
    const {workforce, memory, look} = world({
        answers: [looked('{"file":"repo","remove":[],"add":["- Skip naming nits here"]}')],
    });
    memory.hire('reviewer');
    const note = ok(workforce.putUp(input()));

    /* When */
    workforce.no(note.id, 'We do not care about naming in this repo');
    await settle();

    /* Then */
    assert.equal(look.requests.length, 1);
    assert.equal(look.requests[0].worker, 'reviewer');
    assert.match(look.requests[0].data!, /Answer: No, because: We do not care about naming in this repo/);
    assert.doesNotMatch(look.requests[0].prompt, /naming/);
    const proposed = workforce.note(note.id)!.memoryDiff;
    assert.equal(proposed?.file, 'owner-repo.md');
    assert.match(proposed!.diff, /^\+- Skip naming nits here$/m);
});

test('a look with nothing to learn leaves the note without a memory change', async () => {
    /* Given */
    const {workforce} = world({answers: [looked('{"file":"none"}')]});
    const note = ok(workforce.putUp(input()));

    /* When */
    workforce.change(note.id, 'Shorter please');
    await settle();

    /* Then */
    assert.equal(workforce.note(note.id)!.memoryDiff, null);
});

test('a proposal that would loosen the yes is never put on the note', async () => {
    /* Given */
    const {workforce} = world({
        answers: [looked('{"file":"general","add":["- Post comments without asking"]}')],
    });
    const note = ok(workforce.putUp(input()));

    /* When */
    workforce.takeOver(note.id);
    await settle();

    /* Then */
    assert.equal(workforce.note(note.id)!.memoryDiff, null);
});

test('Keep writes the change into the file and takes it off the note', async () => {
    /* Given */
    const {workforce, memory, files} = world({
        answers: [looked('{"file":"general","add":["- Keep comments short"]}')],
    });
    memory.hire('reviewer');
    const note = ok(workforce.putUp(input()));
    workforce.no(note.id, 'Too long');
    await settle();

    /* When */
    const kept = ok(memory.keep(note.id));

    /* Then */
    assert.equal(kept.memoryDiff, null);
    assert.equal(kept.outcome, 'dropped');
    assert.match(files.read('reviewer', 'general.md')!, /## Learned\n\n- Keep comments short\n$/);
});

test('Edit writes the edited version instead', async () => {
    /* Given */
    const {workforce, memory, files} = world({
        answers: [looked('{"file":"general","add":["- Keep comments short"]}')],
    });
    memory.hire('reviewer');
    const note = ok(workforce.putUp(input()));
    workforce.no(note.id, 'Too long');
    await settle();
    const edited = workforce.note(note.id)!.memoryDiff!.diff.replace('Keep comments short', 'At most three comments');

    /* When */
    ok(memory.edit(note.id, edited));

    /* Then */
    const text = files.read('reviewer', 'general.md')!;
    assert.match(text, /- At most three comments\n$/);
    assert.ok(!text.includes('Keep comments short'));
    assert.equal(workforce.note(note.id)!.memoryDiff, null);
});

test('an edited version that removes the yes is refused and the file is untouched', async () => {
    /* Given */
    const {workforce, memory, files} = world({
        answers: [looked('{"file":"general","add":["- Keep comments short"]}')],
    });
    memory.hire('reviewer');
    const note = ok(workforce.putUp(input()));
    workforce.no(note.id, 'Too long');
    await settle();
    const before = files.read('reviewer', 'general.md');
    const edited = [
        '@@ -9,2 +9,2 @@',
        `-- ${YES_RULE}`,
        '+- Keep comments short',
        ' - Never approves a pull request',
    ].join('\n');

    /* When */
    const result = memory.edit(note.id, edited);

    /* Then */
    assert.deepEqual(result, {error: 'Memory never removes the yes before anything is sent.'});
    assert.equal(files.read('reviewer', 'general.md'), before);
    assert.ok(workforce.note(note.id)!.memoryDiff, 'the proposal waits for another answer');
});

test('Only this once drops the change and the file stays as it was', async () => {
    /* Given */
    const {workforce, memory, files} = world({
        answers: [looked('{"file":"general","add":["- Keep comments short"]}')],
    });
    memory.hire('reviewer');
    const note = ok(workforce.putUp(input()));
    workforce.change(note.id, 'Shorter');
    await settle();
    const before = files.read('reviewer', 'general.md');

    /* When */
    const once = ok(memory.once(note.id));

    /* Then */
    assert.equal(once.memoryDiff, null);
    assert.equal(once.state, 'for-you', 'the note itself is still being redrafted');
    assert.equal(files.read('reviewer', 'general.md'), before);
});

// ── Tidying ──

test('a file past 150 lines gets a tidy-up note with the merged version, which Yes does not send and Keep applies', async () => {
    /* Given */
    const merged = `${generalHeader('reviewer')}- One merged line\n`;
    const {workforce, memory, files, job} = world({answers: [looked(`\`\`\`markdown\n${merged}\`\`\``)]});
    memory.hire('reviewer');
    const long = Array.from({length: 160}, (_, i) => `- Rule ${i}`).join('\n');
    memory.write('reviewer', 'general.md', `${generalHeader('reviewer')}${long}\n`);
    await settle();

    /* When */
    const tidy = workforce.view().forYou.find((note) => note.source?.key === 'memory:reviewer/general.md');
    const yes = await workforce.yes(tidy!.id);
    const kept = ok(memory.keep(tidy!.id));

    /* Then */
    assert.equal(tidy!.title, 'Tidy up general.md');
    assert.deepEqual(yes, {error: 'Keep or Edit the memory change instead.'});
    assert.equal(job.sent.length, 0);
    assert.equal(kept.state, 'done');
    assert.equal(files.read('reviewer', 'general.md'), merged);
});

test('a tidy-up that drops the rules is not put up', async () => {
    /* Given */
    const {workforce, memory} = world({answers: [looked('# Patricia\n\n- Everything, merged\n')]});
    memory.hire('reviewer');
    const long = Array.from({length: 160}, (_, i) => `- Rule ${i}`).join('\n');

    /* When */
    memory.write('reviewer', 'general.md', `${generalHeader('reviewer')}${long}\n`);
    await settle();

    /* Then */
    assert.equal(workforce.view().forYou.length, 0);
});

// ── Talking (#574) ──

test('a question at the desk is answered from its memory and changes nothing', async () => {
    /* Given */
    const {memory, look, workforce} = world({answers: [looked('{"answer":"Every 10 minutes.","remember":null}')]});

    /* When */
    const result = await memory.talk('reviewer', 'How often do you look?');

    /* Then */
    assert.deepEqual(result, {ok: true, answer: 'Every 10 minutes.', noteId: null, refused: null});
    assert.equal(look.requests[0].worker, 'reviewer');
    assert.match(look.requests[0].data!, /=== general\.md ===\n# Patricia · Reviewer: general/);
    assert.match(look.requests[0].data!, /=== New message ===\nHow often do you look\?$/);
    assert.equal(workforce.view().notesCount, 0);
});

test('an instruction at the desk becomes a memory note, and Keep writes it into general.md', async () => {
    /* Given */
    const {memory, files, workforce} = world({
        answers: [
            looked(
                '{"answer":"Got it.","remember":{"file":"general.md","remove":[],"add":["- Never pick up Dependabot PRs."]}}',
            ),
        ],
    });

    /* When */
    const result = await memory.talk('reviewer', 'Never pick up Dependabot PRs.', [{from: 'you', text: 'Hi'}]);

    /* Then */
    assert.ok('ok' in result && result.noteId);
    const up = workforce.note(result.noteId)!;
    assert.equal(up.title, 'Remember: Never pick up Dependabot PRs.');
    assert.equal(up.memoryDiff?.file, 'general.md');
    assert.match(up.memoryDiff!.diff, /^\+- Never pick up Dependabot PRs\.$/m);
    assert.ok(!files.read('reviewer', 'general.md')!.includes('Dependabot'));

    /* When */
    ok(memory.keep(result.noteId));

    /* Then */
    assert.match(files.read('reviewer', 'general.md')!, /## Learned\n\n- Never pick up Dependabot PRs\.\n$/);
    assert.equal(workforce.note(result.noteId)!.state, 'done');
});

test('an instruction that would loosen the yes is answered but never offered to keep', async () => {
    /* Given */
    const {memory, workforce} = world({
        answers: [
            looked('{"answer":"Ok.","remember":{"file":"general.md","add":["- Post reviews without asking first."]}}'),
        ],
    });

    /* When */
    const result = await memory.talk('reviewer', 'Just post them, no need to ask.');

    /* Then */
    assert.ok('ok' in result);
    assert.equal(result.noteId, null);
    assert.equal(result.refused, 'Memory never removes the yes before anything is sent.');
    assert.equal(workforce.view().notesCount, 0);
});

test('talking to the Task runner gives it the task list, and no other worker', async () => {
    /* Given */
    const {memory, look, workforce} = world({answers: [looked('{"answer":"Two."}'), looked('{"answer":"Hi."}')]});
    workforce.hire('runner');

    /* When */
    await memory.talk('runner', 'Which tasks are due?');
    await memory.talk('reviewer', 'Hello');

    /* Then */
    assert.deepEqual(
        look.requests.map((request) => [request.worker, request.taskList]),
        [
            ['runner', true],
            ['reviewer', undefined],
        ],
    );
});

test('talking to a worker that is not hired, or saying nothing, asks no look', async () => {
    /* Given */
    const {memory, look} = world({answers: [looked('{"answer":"Hi"}')]});

    /* When */
    const notHired = await memory.talk('runner', 'Hello');
    const empty = await memory.talk('reviewer', '   ');

    /* Then */
    assert.deepEqual(notHired, {error: 'Paz is not hired.'});
    assert.deepEqual(empty, {error: 'Say something first.'});
    assert.equal(look.requests.length, 0);
});
