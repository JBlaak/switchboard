/**
 * Hires talking to each other (domain/workforce/huddle, `Huddles`): who may
 * be asked, how many runs one piece of work may take, and what the office
 * and the board see of it.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    MAX_ANSWERS,
    MAX_HUDDLES,
    MAX_ROUNDS,
    huddleMembers,
    huddleStatus,
    parseColleague,
    parseQuestions,
} from '../src/domain/workforce/huddle';
import {workforceView} from '../src/domain/workforce/view';
import {huddlesWith} from './support/workforce';
import type {Huddle, HuddleHelp} from '../src/domain/workforce/huddle';

/** A lead's run answering each time in turn, the last answer again after that. */
function leadRun(...answers: string[]) {
    const helps: HuddleHelp[] = [];
    return {
        helps,
        run: async (help: HuddleHelp) => {
            helps.push(help);
            return {ok: true as const, text: answers[Math.min(helps.length, answers.length) - 1]!};
        },
    };
}

const ask = (...who: string[]): string => JSON.stringify({ask: who.map((w) => ({who: w, question: `Q for ${w}`}))});

const HUDDLE: Huddle = {
    id: 'h1',
    lead: 'correspondent',
    about: 'Reply to Sam',
    lines: [
        {from: 'correspondent', to: 'secretary', text: 'When?'},
        {from: 'secretary', to: 'runner', text: 'What is due?'},
    ],
    ended: false,
};

test('work that needs nobody is one run and no huddle', async () => {
    /* Given */
    const {huddles} = huddlesWith({secretary: () => ({answer: 'x'})});
    const lead = leadRun('{"reply": "Yes"}');

    /* When */
    const done = await huddles.work('correspondent', 'Reply', lead.run);

    /* Then */
    assert.deepEqual(done, {ok: true, text: '{"reply": "Yes"}', said: null});
    assert.equal(lead.helps.length, 1);
    assert.deepEqual(huddles.recent(), []);
});

test('two colleagues asked at once both answer, and the second hears the first', async () => {
    /* Given */
    const {huddles, heard} = huddlesWith({
        secretary: () => ({answer: 'Thursday'}),
        runner: () => ({answer: 'Nothing due'}),
    });
    const lead = leadRun(ask('Patsy', 'Paz'), '{"reply": "Thursday"}');

    /* When */
    await huddles.work('correspondent', 'Reply', lead.run);

    /* Then */
    assert.deepEqual(
        heard.map((h) => h.to),
        ['secretary', 'runner'],
    );
    assert.deepEqual(
        heard[1]!.ask.said.map((line) => line.text),
        ['Q for Patsy', 'Thursday'],
    );
});

test('a lead that keeps asking is made to finish, within the runs one huddle may take', async () => {
    /* Given */
    const {huddles, heard} = huddlesWith({
        secretary: (a) => (a.mayAsk.length ? {ask: {to: 'runner', question: 'due?'}} : {answer: 'a'}),
        runner: (a) => (a.mayAsk.length ? {ask: {to: 'secretary', question: 'free?'}} : {answer: 'b'}),
    });
    const lead = leadRun(ask('Patsy', 'Paz'));

    /* When */
    await huddles.work('correspondent', 'Reply', lead.run);

    /* Then */
    assert.ok(heard.length <= MAX_ANSWERS);
    assert.ok(lead.helps.length <= MAX_ROUNDS + 1);
    assert.doesNotMatch(lead.helps[lead.helps.length - 1]!.prompt, /"ask"/);
    assert.equal(huddles.recent()[0]!.ended, true);
});

test('on a break nobody is asked', async () => {
    /* Given */
    const {huddles, heard} = huddlesWith({secretary: () => ({answer: 'x'})}, {breakNow: () => true});
    const lead = leadRun(ask('Patsy'));

    /* When */
    await huddles.work('correspondent', 'Reply', lead.run);

    /* Then */
    assert.equal(heard.length, 0);
    assert.equal(lead.helps[0]!.prompt, '');
});

test('each line is told as it is said, and a run that fails still ends the huddle', async () => {
    /* Given */
    const seen: Array<[number, boolean]> = [];
    const {huddles} = huddlesWith(
        {secretary: () => ({answer: 'Thursday'})},
        {changed: () => seen.push([huddles.recent()[0]!.lines.length, huddles.recent()[0]!.ended])},
    );
    let turn = 0;

    /* When */
    const done = await huddles.work('correspondent', 'Reply', async () =>
        turn++ ? {error: 'Out of share'} : {ok: true, text: ask('Patsy')},
    );

    /* Then */
    assert.deepEqual(done, {error: 'Out of share'});
    assert.deepEqual(seen, [
        [1, false],
        [2, false],
        [2, true],
    ]);
});

test('only the last few huddles are kept', async () => {
    /* Given */
    const {huddles} = huddlesWith({secretary: () => ({answer: 'x'})});

    /* When */
    for (let i = 0; i < MAX_HUDDLES + 2; i++) {
        await huddles.work('correspondent', `Reply ${i}`, leadRun(ask('Patsy'), '{}').run);
    }

    /* Then */
    assert.equal(huddles.recent().length, MAX_HUDDLES);
    assert.equal(huddles.recent()[0]!.about, 'Reply 2');
});

test('questions only go to colleagues that may be asked, one each', () => {
    /* Given */
    const text = JSON.stringify({
        ask: [
            {who: 'patsy', question: 'one'},
            {who: 'Patsy', question: 'two'},
            {who: 'Pax', question: 'three'},
            {who: 'Paz', question: ' '},
        ],
    });

    /* When */
    const questions = parseQuestions(text, ['secretary', 'runner']);

    /* Then */
    assert.deepEqual(questions, [{to: 'secretary', question: 'one'}]);
});

test('an answer that is not one is an error, never a guess', () => {
    /* Given */
    const asked = {from: 'correspondent', question: 'q', said: [], mayAsk: []} as const;

    /* When */
    const answers = ['{"unavailable": true}', 'Probably Tuesday.', ask('Paz')].map((t) => parseColleague(t, asked));

    /* Then */
    assert.ok(answers.every((answer) => 'error' in answer));
});

test('while they talk, everyone in it says so, and nobody else', () => {
    /* When */
    const view = workforceView(['reviewer', 'correspondent', 'secretary', 'runner'], [], [], 0, undefined, undefined, [
        HUDDLE,
    ]);

    /* Then */
    assert.deepEqual(huddleMembers(HUDDLE), ['correspondent', 'secretary', 'runner']);
    assert.deepEqual(
        view.workers.map((worker) => worker.status),
        [
            'Nothing for you',
            'Talking with Patsy and Paz',
            'Talking with Pattie and Paz',
            'Talking with Pattie and Patsy',
        ],
    );
    assert.equal(huddleStatus([{...HUDDLE, ended: true}], 'runner'), null);
});
