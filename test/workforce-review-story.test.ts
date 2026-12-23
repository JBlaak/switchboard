import {test} from 'node:test';
import assert from 'node:assert/strict';
import {anchorProblems, parseStory, storyBrief, storyCounts} from '../src/domain/workforce/review-story';
import {EMPTY_REVIEW_STATE, openDecisions, openQuestion} from '../src/domain/workforce/review-page';
import {IDLE_MS, PUSH_QUIET_MS, heldLine, notReady} from '../src/domain/workforce/review-ready';
import type {ReviewStory, StoryNote} from '../src/domain/workforce/review-story';
import type {OwnPullRequestFacts} from '../src/domain/workforce/review-ready';

const answers = ['why', 'what', 'fit', 'risk', 'right'].map((question) => ({question, answer: `The ${question}.`}));
const anchor = {path: 'src/a.ts', startLine: 2, endLine: 4};

function told(value: unknown): string {
    return 'Here it is.\n```json\n' + JSON.stringify(value) + '\n```';
}

function storyOf(value: unknown): ReviewStory {
    const parsed = parseStory(told(value));
    assert.ok('ok' in parsed, JSON.stringify(parsed));
    return parsed.story;
}

function noteOf(story: ReviewStory | null, extra: Partial<StoryNote> = {}): StoryNote {
    return {
        kind: 'story',
        owner: 'own',
        repository: 'acme/web',
        number: 7,
        prTitle: 'Dark mode',
        url: 'https://github.com/acme/web/pull/7',
        author: 'me',
        headSha: 'abc',
        baseSha: null,
        checks: 'success',
        above: 0,
        worktree: null,
        story,
        notPrepared: null,
        screenshots: [],
        ...extra,
    };
}

test('a story that leaves out a required answer is refused by name', () => {
    /* Given */
    const text = told({headline: 'Adds dark mode.', answers: answers.slice(0, 3)});
    /* When */
    const parsed = parseStory(text);
    /* Then */
    assert.deepEqual(parsed, {error: 'The story does not answer: risk, right.'});
});

test('a quick story needs no answers, but not when something is left to decide', () => {
    /* Given */
    const quick = {headline: 'Bumps a version.', quick: 'Nothing for you: a version bump.'};
    /* When */
    const plain = storyOf(quick);
    const asked = storyOf({...quick, decisions: [{question: 'Now?'}]});
    /* Then */
    assert.equal(plain.quick, 'Nothing for you: a version bump.');
    assert.equal(asked.quick, null);
});

test('a behaviour without a named test is never proven', () => {
    /* Given / When */
    const story = storyOf({headline: 'H.', answers, behaviours: [{text: 'Saves', proof: 'tested', test: null}]});
    /* Then */
    assert.equal(story.behaviours[0]!.proof, 'not-tested');
});

test('at most five decisions, each with an id of its own', () => {
    /* Given */
    const decisions = Array.from({length: 7}, (_, i) => ({id: 'same', question: `Q${i}?`}));
    /* When */
    const story = storyOf({headline: 'H.', answers, decisions});
    /* Then */
    assert.equal(story.decisions.length, 5);
    assert.equal(new Set(story.decisions.map((d) => d.id)).size, 5);
});

test('a question told again keeps its id wherever it stands, and another one under its number gets its own', () => {
    /* Given */
    const stay = {question: 'Should it stay?', why: 'It costs.', anchors: [anchor]};
    const crash = {claim: 'Crashes', fix: 'Guard it', severity: 'bug', anchor};
    const first = storyOf({
        headline: 'H.',
        answers,
        decisions: [{id: 'd1', ...stay}],
        findings: [{id: 'f1', ...crash}],
    });
    /* When */
    const again = storyOf({
        headline: 'H.',
        answers,
        decisions: [
            {id: 'd1', question: 'May it be deleted?'},
            {id: 'd2', ...stay},
        ],
        findings: [
            {id: 'f1', ...crash, claim: 'Leaks'},
            {id: 'f2', ...crash, checked: 'Ran it.'},
        ],
    });
    /* Then */
    assert.equal(again.decisions[1]!.id, first.decisions[0]!.id);
    assert.notEqual(again.decisions[0]!.id, first.decisions[0]!.id);
    assert.equal(again.findings[1]!.id, first.findings[0]!.id);
    assert.notEqual(again.findings[0]!.id, first.findings[0]!.id);
});

test('an anchor outside the repository is dropped, one past the end of its file is a problem', () => {
    /* Given */
    const decisions = [
        {question: 'Q?', anchors: [anchor, {...anchor, path: '../../.ssh/id'}, {...anchor, path: 'gone.ts'}]},
    ];
    const story = storyOf({headline: 'H.', answers, decisions});
    /* When */
    const problems = anchorProblems(story, (path) => (path === 'src/a.ts' ? 3 : null));
    /* Then */
    assert.deepEqual(problems, ['src/a.ts:2-4 is past its end (3 lines)', 'gone.ts is not a file at the head']);
});

test('the note says one sentence and its counts', () => {
    /* Given */
    const story = storyOf({
        headline: 'Adds dark mode.',
        answers,
        decisions: [{question: 'A?'}, {question: 'B?'}],
        findings: [{claim: 'Crashes', severity: 'bug', anchor}],
    });
    /* When */
    const note = noteOf(story, {above: 3});
    /* Then */
    assert.equal(storyBrief(note), 'Adds dark mode.');
    assert.equal(storyCounts(note), '2 decisions for you · 1 possible bug · CI green · 3 more above it');
});

test('agreeing or raising closes a decision, on that head only', () => {
    /* Given */
    const story = storyOf({
        headline: 'H.',
        answers,
        decisions: [{question: 'A?'}, {question: 'B?'}],
    });
    const [a, b] = story.decisions.map((decision) => decision.id);
    const raise = {id: 'r', about: b!, anchor: null, body: 'Change it', headSha: 'abc'};
    const state = {...EMPTY_REVIEW_STATE, agreed: [`abc:${a}`], raises: [raise]};
    /* When */
    const now = openDecisions(noteOf(story), state);
    const afterPush = openDecisions(noteOf(story, {headSha: 'def'}), state);
    /* Then */
    assert.deepEqual(now, []);
    assert.deepEqual(afterPush, [a, b]);
    assert.equal(openQuestion(2, 'Land'), '2 decisions still open. Land anyway?');
});

test('an own PR is held for its first reason, and Prepare it passes idle', () => {
    /* Given */
    const now = 100 * IDLE_MS;
    const ready: OwnPullRequestFacts = {
        isDraft: false,
        mergeable: 'MERGEABLE',
        checks: 'success',
        openThreads: 0,
        changesRequested: false,
        landed: false,
        sessionWorking: false,
        lastCommitAt: now - PUSH_QUIET_MS,
    };
    const idle = {...ready, lastCommitAt: now - IDLE_MS - 1};
    /* When / Then */
    assert.equal(notReady(ready, now), null);
    assert.equal(notReady({...ready, isDraft: true, checks: 'pending'}, now), 'draft');
    assert.equal(notReady({...ready, lastCommitAt: now - 1}, now), 'just-pushed');
    assert.equal(notReady(idle, now), 'idle');
    assert.equal(notReady(idle, now, true), null);
    assert.equal(heldLine(['draft', 'checks-running', 'draft', 'landed']), 'Not ready yet: 2 draft · 1 CI running');
});
