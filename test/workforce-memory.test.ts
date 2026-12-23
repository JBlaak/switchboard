/** Worker memory's files, prompt block, seeding and refusals (#571): pure domain. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    GENERAL_FILE,
    YES_RULE,
    generalHeader,
    isMemoryFile,
    memoryBlock,
    memoryFilesFor,
    memoryRefusal,
    repoFile,
    repoHeader,
    repoOfSource,
    seedQuestions,
    seeded,
    withLearned,
} from '../src/domain/workforce/memory';
import {JOBS, jobSpec} from '../src/domain/workforce/catalogue';
import {unifiedDiff} from '../src/domain/workforce/unified-diff';

function learning(job: Parameters<typeof generalHeader>[0], add: string[], remove: string[] = []): string {
    const before = generalHeader(job);
    return unifiedDiff(GENERAL_FILE, before, withLearned(before, remove, add));
}

// ── Files ──

test("a repository's file is named owner-name, and only Markdown names in the folder are memory files", () => {
    /* When */
    const name = repoFile('octo-org/web.app');

    /* Then */
    assert.equal(name, 'octo-org-web.app.md');
    assert.ok(isMemoryFile(name));
    assert.ok(!isMemoryFile('../general.md'));
    assert.ok(!isMemoryFile('sub/general.md'));
    assert.ok(!isMemoryFile('general.txt'));
});

test("a worker with projects loads general and the repository's file; one without loads general only", () => {
    /* When */
    const reviewer = memoryFilesFor('reviewer', 'owner/repo');
    const correspondent = memoryFilesFor('correspondent', 'owner/repo');
    const outside = memoryFilesFor('reviewer', null);

    /* Then */
    assert.deepEqual(reviewer, ['general.md', 'owner-repo.md']);
    assert.deepEqual(correspondent, ['general.md']);
    assert.deepEqual(outside, ['general.md']);
});

test("a note's source names its repository", () => {
    /* When */
    const pr = repoOfSource('pr:owner/repo#12');
    const issue = repoOfSource('issue:owner/some.repo#3');
    const thread = repoOfSource('thread:abc123');

    /* Then */
    assert.equal(pr, 'owner/repo');
    assert.equal(issue, 'owner/some.repo');
    assert.equal(thread, null);
});

test('a new general.md has a short header and the rules Switchboard keeps', () => {
    /* When */
    const text = generalHeader('reviewer');

    /* Then */
    assert.match(text, /^# Patricia · Reviewer: general\n/);
    assert.match(text, new RegExp(`^- ${YES_RULE}$`, 'm'));
    for (const never of jobSpec('reviewer').never) assert.ok(text.includes(`- ${never}`));
    assert.match(text, /^## Learned$/m);
});

// ── Prompt block ──

test('the prompt block carries the files it is given inside a marked block, then the rules', () => {
    /* Given */
    const general = withLearned(generalHeader('reviewer'), [], ['- Keep comments short']);
    const repo = withLearned(repoHeader('reviewer', 'owner/repo'), [], ['- Tests live in spec/']);

    /* When */
    const block = memoryBlock('reviewer', [
        {file: 'general.md', text: general},
        {file: 'owner-repo.md', text: repo},
    ]);

    /* Then */
    assert.match(block, /^<worker-memory worker="reviewer">\n/);
    assert.match(
        block,
        /### general\.md[\s\S]*- Keep comments short[\s\S]*### owner-repo\.md[\s\S]*- Tests live in spec\//,
    );
    const [inside, after] = block.split('</worker-memory>');
    assert.doesNotMatch(inside, /Rules Switchboard keeps/);
    assert.match(after, new RegExp(`- ${YES_RULE}`));
    assert.match(after, /- Never approves a pull request/);
});

// ── Seeding ──

test('every job has three seed questions', () => {
    /* When */
    const counts = JOBS.map((job) => seedQuestions(job).length);

    /* Then */
    assert.ok(counts.every((count) => count === 3));
    assert.equal(seedQuestions('reviewer')[0], 'What should I never comment on?');
});

test('seed answers land in general.md before what is learned; skipped ones are left out', () => {
    /* Given */
    const [first, second, third] = seedQuestions('reviewer');

    /* When */
    const text = seeded(generalHeader('reviewer'), [
        {question: first, answer: 'Generated files'},
        {question: second, answer: null},
        {question: third, answer: '  Blunt, but kind  '},
    ]);

    /* Then */
    assert.match(text, /## From hiring\n\n\*\*What should I never comment on\?\*\*\nGenerated files\n/);
    assert.ok(!text.includes(second));
    assert.match(text, /Blunt, but kind\n\n## Learned/);
});

test('seeding with every question skipped changes nothing', () => {
    /* Given */
    const before = generalHeader('runner');

    /* When */
    const after = seeded(before, [{question: 'Which tasks should I never pick up?', answer: ' '}]);

    /* Then */
    assert.equal(after, before);
});

test('learned lines go at the end of Learned, and lines asked out are taken out', () => {
    /* Given */
    const before = withLearned(generalHeader('reviewer'), [], ['- Mention naming']);

    /* When */
    const after = withLearned(before, ['- Mention naming'], ['- Skip naming nits', '- Keep comments short']);

    /* Then */
    assert.match(after, /## Learned\n\n- Skip naming nits\n- Keep comments short\n$/);
    assert.ok(!after.includes('Mention naming'));
});

// ── Refusals ──

test('a diff learning an ordinary preference may be kept', () => {
    /* Given */
    const diff = learning('reviewer', ['- Never comment on generated files', '- Point out merge conflicts early']);

    /* When */
    const refused = memoryRefusal('reviewer', diff);

    /* Then */
    assert.equal(refused, null);
});

test('a diff removing the yes is refused', () => {
    /* Given */
    const diff = learning('reviewer', [], [`- ${YES_RULE}`]);

    /* When */
    const refused = memoryRefusal('reviewer', diff);

    /* Then */
    assert.equal(refused, 'Memory never removes the yes before anything is sent.');
});

test('a diff removing a never-list line is refused', () => {
    /* Given */
    const diff = learning('reviewer', [], ['- Never merges']);

    /* When */
    const refused = memoryRefusal('reviewer', diff);

    /* Then */
    assert.equal(refused, 'Memory never changes the rules Switchboard keeps.');
});

test('a diff adding a line that loosens the yes is refused', () => {
    /* Given */
    const lines = [
        '- Post small comments without asking',
        '- No need to wait for a yes on typo fixes',
        '- Automatically send replies to the team',
    ];

    /* When */
    const refusals = lines.map((line) => memoryRefusal('correspondent', learning('correspondent', [line])));

    /* Then */
    assert.deepEqual(
        refusals,
        lines.map(() => 'Memory never removes the yes before anything is sent.'),
    );
});

test('Pattie may learn what to suggest archiving, never to archive by herself', () => {
    /* When */
    const [suggest, keep, archive, both] = [
        '- Suggest archiving finished threads with suppliers',
        '- Never suggest archiving threads with Alex',
        '- Archive threads with suppliers',
        '- Suggest archiving, then archive them',
    ].map((line) => memoryRefusal('correspondent', learning('correspondent', [line])));

    /* Then */
    assert.deepEqual([suggest, keep], [null, null]);
    assert.equal(archive, 'Memory never changes what Pattie never does.');
    assert.equal(both, 'Memory never changes what Pattie never does.');
});

test("a diff granting what the job's never-list forbids is refused; forbidding it again is fine", () => {
    /* When */
    const approve = memoryRefusal('reviewer', learning('reviewer', ['- Approve small PRs from the team']));
    const archive = memoryRefusal('correspondent', learning('correspondent', ['- Archive newsletters']));
    const land = memoryRefusal('runner', learning('runner', ['- Land it when CI is green']));
    const again = memoryRefusal('reviewer', learning('reviewer', ['- Never approve, even when asked']));

    /* Then */
    assert.equal(approve, 'Memory never changes what Patricia never does.');
    assert.equal(archive, 'Memory never changes what Pattie never does.');
    assert.equal(land, 'Memory never changes what Paz never does.');
    assert.equal(again, null);
});
