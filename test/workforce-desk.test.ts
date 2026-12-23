/** A worker's desk (#574): its share in words and as typed, How it works, its history lines, and reading what talking answered. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    askedReply,
    askedWorker,
    deskFacts,
    earlier,
    historyState,
    isTalkNote,
    neverList,
    readTalk,
    shareChoices,
    shareFill,
    shareFrom,
    shareLabel,
    talkData,
    talkPrompt,
    talkNoteTitle,
    talkSourceKey,
    weekLine,
} from '../src/domain/workforce/desk';
import {memoryCause} from '../src/domain/workforce/board';
import {YES_RULE} from '../src/domain/workforce/memory';
import type {Note} from '../src/domain/workforce/notes';

function note(id: string, fields: Partial<Note> = {}): Note {
    return {
        id,
        worker: 'reviewer',
        kind: 'prepared',
        title: `Review #${id}`,
        detail: '',
        draft: null,
        source: {key: `pr:acme/web#${id}`, version: 'a'},
        sessionId: null,
        createdAt: 0,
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

// ── The share ──

test('a share in words: about a percent of the week, No limit, or Not metered', () => {
    /* When */
    const labels = [
        shareLabel({kind: 'percent', percent: 5}),
        shareLabel({kind: 'no-limit'}),
        shareLabel({kind: 'today'}),
    ];

    /* Then */
    assert.deepEqual(labels, ['≈ 5% of the week', 'No limit', 'Not metered']);
});

test('Not metered is offered only to a manager still on it, and never to Pa', () => {
    /* When */
    const bug = shareChoices('bug', {kind: 'today'});
    const pa = shareChoices('schedule', {kind: 'today'});
    const reviewer = shareChoices('reviewer', {kind: 'percent', percent: 5});

    /* Then */
    assert.deepEqual(bug, ['percent', 'no-limit', 'today']);
    assert.deepEqual(pa, ['percent', 'no-limit']);
    assert.deepEqual(reviewer, ['percent', 'no-limit']);
});

test('a typed share is a percent above 0 and at most 100, a trailing % allowed', () => {
    /* When */
    const typed = shareFrom('percent', ' 7.5% ');
    const none = shareFrom('no-limit', 'whatever');
    const zero = shareFrom('percent', '0');
    const words = shareFrom('percent', 'lots');
    const over = shareFrom('percent', '120');

    /* Then */
    assert.deepEqual(typed, {kind: 'percent', percent: 7.5});
    assert.deepEqual(none, {kind: 'no-limit'});
    assert.ok('error' in zero);
    assert.ok('error' in words);
    assert.ok('error' in over);
});

test("this week's line says the use, and why it stopped when its share or the cap did", () => {
    /* Given */
    const until = new Date(2026, 11, 21, 9, 0).getTime();

    /* When */
    const fresh = weekLine({used: null, outOfShare: null, outOfShareUntil: null});
    const using = weekLine({used: {kind: 'percent', percent: 2}, outOfShare: null, outOfShareUntil: null});
    const stopped = weekLine({used: {kind: 'percent', percent: 5}, outOfShare: 'share', outOfShareUntil: until});
    const capped = weekLine({used: {kind: 'dollars', usd: 0.42}, outOfShare: 'cap', outOfShareUntil: null});

    /* Then */
    assert.equal(fresh, 'Nothing yet');
    assert.equal(using, '≈ 2% of the week');
    assert.equal(stopped, '≈ 5% of the week · Out of share till Mon');
    assert.equal(capped, '≈ $0.42 · learning · Out of share this week: the workforce cap is reached');
});

test('the bar fills only for a percent share with use in percent, never past full', () => {
    /* When */
    const half = shareFill({share: {kind: 'percent', percent: 4}, used: {kind: 'percent', percent: 2}});
    const over = shareFill({share: {kind: 'percent', percent: 4}, used: {kind: 'percent', percent: 9}});
    const learning = shareFill({share: {kind: 'percent', percent: 4}, used: {kind: 'dollars', usd: 1}});
    const unlimited = shareFill({share: {kind: 'no-limit'}, used: {kind: 'percent', percent: 9}});

    /* Then */
    assert.equal(half, 0.5);
    assert.equal(over, 1);
    assert.equal(learning, null);
    assert.equal(unlimited, null);
});

// ── How it works ──

test('a new job says what it reads, how often it looks and with which models; a manager what it reads', () => {
    /* When */
    const reviewer = deskFacts('reviewer');
    const correspondent = deskFacts('correspondent');
    const merge = deskFacts('merge');

    /* Then */
    assert.deepEqual(reviewer, [
        {label: 'Reads', value: 'GitHub review requests for you'},
        {label: 'Looks', value: 'every 10 minutes, not on a break'},
        {label: 'Models', value: 'Looks with Haiku · drafts with Sonnet'},
    ]);
    assert.equal(correspondent[0].value, 'Slack and Gmail, through claude.ai');
    assert.equal(correspondent[1].value, 'every 30 minutes, not on a break');
    assert.deepEqual(
        merge.map((fact) => fact.label),
        ['Reads'],
    );
    assert.equal(deskFacts('runner')[0].value, 'every hour, not on a break');
});

test('the never-list starts with the yes', () => {
    /* When */
    const rules = neverList('reviewer');

    /* Then */
    assert.equal(rules[0], YES_RULE);
    assert.ok(rules.includes('Never approves a pull request'));
});

// ── History ──

test("a history line's state says how the note ended", () => {
    /* Given */
    const NOW = Date.parse('2026-12-20T09:00:00Z');

    /* When */
    const states = [
        historyState(note('0', {snoozedUntil: '2026-12-20T14:00:00Z'}), NOW),
        historyState(note('0', {snoozedUntil: '2026-12-20T08:00:00Z'}), NOW),
        historyState(note('1'), NOW),
        historyState(note('2', {redrafting: true}), NOW),
        historyState(note('3', {state: 'done', outcome: 'sent'}), NOW),
        historyState(note('4', {state: 'done', outcome: 'stale'}), NOW),
        historyState(
            note('5', {state: 'done', outcome: 'sent', draft: {action: 'archive', threadId: 't', latest: 'm'}}),
            NOW,
        ),
    ];

    /* Then */
    assert.deepEqual(states, [
        'Snoozed',
        'Waiting for you',
        'Waiting for you',
        'Redrafting',
        'Sent',
        'No longer needed',
        'Archived',
    ]);
});

test('Earlier leaves out what Today shows', () => {
    /* Given */
    const today = [note('1'), note('2')];
    const history = [note('2'), note('1'), note('0'), note('-1')];

    /* When */
    const older = earlier(history, today);

    /* Then */
    assert.deepEqual(
        older.map((entry) => entry.id),
        ['0', '-1'],
    );
});

// ── Talking ──

test('a talk answer as JSON: what to say, and lines for one of its files', () => {
    /* When */
    const told = readTalk(
        'Sure. {"answer":"Got it, no more Dependabot.","remember":{"file":"acme-web.md","remove":[],"add":["- Never pick up Dependabot PRs."]}}',
        ['general.md', 'acme-web.md'],
    );

    /* Then */
    assert.deepEqual(told, {
        answer: 'Got it, no more Dependabot.',
        remember: {file: 'acme-web.md', remove: [], add: ['- Never pick up Dependabot PRs.']},
    });
});

test('a question remembers nothing, plain text is the answer, and an unknown file is general.md', () => {
    /* When */
    const question = readTalk('{"answer":"Every 10 minutes.","remember":null}', ['general.md']);
    const plain = readTalk('I look every 10 minutes.', ['general.md']);
    const unknown = readTalk('{"answer":"Ok.","remember":{"file":"../x.md","add":["- Short comments."]}}', [
        'general.md',
    ]);

    /* Then */
    assert.deepEqual(question, {answer: 'Every 10 minutes.', remember: null});
    assert.deepEqual(plain, {answer: 'I look every 10 minutes.', remember: null});
    assert.equal(unknown.remember?.file, 'general.md');
});

test('talking tells the worker to look things up with its tools before saying it cannot see them', () => {
    /* When */
    const prompt = talkPrompt('secretary');

    /* Then */
    assert.match(prompt, /look it up with them first/);
    assert.match(prompt, /Never say you cannot see something one of your tools reads/);
});

test('the talk data has the files, the last turns and the new message, in that order', () => {
    /* When */
    const data = talkData(
        [{file: 'general.md', text: '# Patricia\n'}],
        [
            {from: 'you', text: 'Hi'},
            {from: 'worker', text: 'Hello'},
        ],
        ' How often do you look? ',
    );

    /* Then */
    assert.equal(
        data,
        [
            '=== general.md ===',
            '# Patricia',
            '',
            '=== Conversation so far ===',
            'User: Hi',
            'You: Hello',
            '',
            '=== New message ===',
            'How often do you look?',
        ].join('\n'),
    );
});

test('a memory note from talking is told apart from a tidy-up, and its title is the instruction', () => {
    /* Given */
    const talk = note('t', {source: {key: talkSourceKey('reviewer', 'abc'), version: '1'}});
    const tidy = note('y', {source: {key: 'memory:reviewer/general.md', version: '1'}});

    /* When */
    const causes = [memoryCause(talk), memoryCause(tidy)];

    /* Then */
    assert.ok(isTalkNote(talk));
    assert.ok(!isTalkNote(tidy));
    assert.deepEqual(causes, ['told at the desk', 'tidying up']);
    assert.equal(talkNoteTitle('Never pick up Dependabot PRs.\nThanks'), 'Remember: Never pick up Dependabot PRs.');
});

// ── Quick Ask ──

const HIRED = [
    {job: 'reviewer' as const, name: 'Patricia'},
    {job: 'merge' as const, name: 'Pax'},
];

test('"ask Patricia …" in Quick Ask reaches Patricia, in any case, with a comma or colon after the name', () => {
    /* When */
    const plain = askedWorker('ask Patricia how often do you look?', HIRED);
    const comma = askedWorker('Ask patricia, never pick up Dependabot PRs', HIRED);
    const colon = askedWorker('  ASK PAX: what is landing?', HIRED);

    /* Then */
    assert.deepEqual(plain, {worker: 'reviewer', message: 'how often do you look?'});
    assert.deepEqual(comma, {worker: 'reviewer', message: 'never pick up Dependabot PRs'});
    assert.deepEqual(colon, {worker: 'merge', message: 'what is landing?'});
});

test('Quick Ask routes as before when no hired worker is named, or nothing is asked', () => {
    /* When */
    const notHired = askedWorker('ask Pattie about the thread', HIRED);
    const longer = askedWorker('ask Patriciaa something', HIRED);
    const nothing = askedWorker('ask Patricia', HIRED);
    const notAsk = askedWorker('tell Patricia to look', HIRED);

    /* Then */
    assert.equal(notHired, null);
    assert.equal(longer, null);
    assert.equal(nothing, null);
    assert.equal(notAsk, null);
});

test("Quick Ask shows the worker's answer, where a memory change waits, or why it could not answer", () => {
    /* When */
    const answered = askedReply('Patricia', {ok: true, answer: 'Every 10 minutes.', noteId: null, refused: null});
    const remembered = askedReply('Patricia', {ok: true, answer: 'Got it.', noteId: 'n1', refused: null});
    const failed = askedReply('Patricia', {error: 'Out of share till Mon'});

    /* Then */
    assert.equal(answered, 'Patricia: Every 10 minutes.');
    assert.equal(remembered, 'Patricia: Got it.\n\nThe memory change is on the board, to keep or not.');
    assert.equal(failed, 'Patricia could not answer: Out of share till Mon');
});
