/**
 * Pattie · Correspondent (#576): what her look finds waiting, the reply she
 * drafts, the one tool a send gets, and when a note goes stale. Every run is
 * a fake: nothing here reaches Slack or Gmail.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {WorkerLookRequest, WorkerLookResult} from '../src/application/ports/worker-look';
import type {HeadlessResult} from '../src/application/services/headless-run';
import {CorrespondentJob} from '../src/application/services/workforce/correspondent-job';
import {WorkerRuns} from '../src/application/services/workforce/worker-runs';
import {alreadyHad} from '../src/domain/workforce/cadence';
import {
    CORRESPONDENT_READ_TOOLS,
    CORRESPONDENT_SEND_TOOLS,
    GMAIL_ARCHIVE_TOOL,
    GMAIL_REPLY_TOOL,
    GMAIL_THREAD_TOOL,
    SLACK_SEND_TOOL,
    parseLook,
} from '../src/domain/workforce/correspondent';
import type {ArchiveDraft, ReplyDraft, WaitingThread} from '../src/domain/workforce/correspondent';
import {jobSpec} from '../src/domain/workforce/catalogue';
import type {Note, NoteInput, NoteResult} from '../src/domain/workforce/notes';
import {DEFAULT_WORKING_HOURS} from '../src/domain/workforce/working-hours';
import {silentLog} from './support/fakes';
import {huddlesWith} from './support/workforce';

/** Tuesday 22 December 2026, 15:00 local. */
const NOW = new Date(2026, 11, 22, 15, 0).getTime();
const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();

/** Runs answered in turn by `answers`; every request kept. */
function fakeRuns(...answers: Array<WorkerLookResult | string>) {
    const requests: WorkerLookRequest[] = [];
    return {
        requests,
        look: async (request: WorkerLookRequest): Promise<WorkerLookResult> => {
            requests.push(request);
            const answer = answers.shift() ?? {error: 'no answer left'};
            return typeof answer === 'string' ? {ok: true, text: answer, costUsd: 0.01} : answer;
        },
    };
}

function job(runs: ReturnType<typeof fakeRuns>, open: Note[] = [], huddles = huddlesWith().huddles) {
    const redrafts: Array<{id: string; draft: unknown; detail: string | null; huddle?: unknown}> = [];
    const correspondent = new CorrespondentJob({
        runs,
        workforce: {
            redrafted: (id, draft, detail, huddle): NoteResult => {
                redrafts.push({id, draft, detail, ...(huddle ? {huddle} : {})});
                return {error: 'not kept in this fake'};
            },
        },
        openNotes: () => open,
        workingHours: () => DEFAULT_WORKING_HOURS,
        huddles,
        clock: {now: () => NOW},
        log: silentLog,
    });
    return {correspondent, redrafts};
}

function slackThread(fields: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        service: 'slack',
        channel: 'C0FAKE1',
        threadTs: '1766400000.000100',
        threadId: null,
        latest: '1766400000.000200',
        from: 'Sam',
        where: '#release',
        waitingSince: iso(NOW - 3 * HOUR),
        waitHours: null,
        summary: 'Asks for the staging link',
        messages: [{from: 'Sam', at: iso(NOW - 3 * HOUR), text: 'Can you send me the staging link?'}],
        ...fields,
    };
}

function lookText(fields: Record<string, unknown> = {}): string {
    return JSON.stringify({slack: 'ok', gmail: 'ok', waiting: [], latest: [], ...fields});
}

const SLACK_DRAFT: ReplyDraft = {
    service: 'slack',
    channel: 'C0FAKE1',
    threadTs: '1766400000.000100',
    threadId: null,
    replyTo: null,
    from: 'Sam',
    where: '#release',
    text: 'Here it is: https://staging.example.com\n\n— sent from the board',
    messages: [{from: 'Sam', at: '', text: 'Can you send me the staging link?'}],
};

const GMAIL_DRAFT: ReplyDraft = {
    service: 'gmail',
    channel: null,
    threadTs: null,
    threadId: 'thread-fake-9',
    replyTo: 'message-fake-12',
    from: 'Alex',
    where: 'Invoice March',
    text: 'Thanks Alex, I will pay it on Friday.',
    messages: [],
};

function note(draft: ReplyDraft, fields: Partial<Note> = {}): Note {
    return {
        id: 'n1',
        worker: 'correspondent',
        kind: 'prepared',
        title: 'Reply to Sam in #release',
        detail: 'Asks for the staging link',
        draft,
        source: {key: 'slack:C0FAKE1:1766400000.000100', version: '1766400000.000200'},
        sessionId: null,
        createdAt: NOW - HOUR,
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

// ── Look ──

test('only threads that waited 2 working hours, or her memory’s wait for them, become candidates', async () => {
    /* Given */
    const runs = fakeRuns(
        lookText({
            waiting: [
                slackThread({channel: 'C0FAKE1', waitingSince: iso(NOW - 3 * HOUR)}),
                slackThread({channel: 'C0FAKE2', waitingSince: iso(NOW - 1 * HOUR)}),
                slackThread({channel: 'C0FAKE3', waitingSince: iso(NOW - 1 * HOUR), waitHours: 0.5}),
                {
                    service: 'gmail',
                    threadId: 'thread-fake-9',
                    latest: 'message-fake-12',
                    from: 'Alex',
                    where: 'Invoice March',
                    // Monday 16:00: one working hour that day and six on Tuesday.
                    waitingSince: iso(new Date(2026, 11, 21, 16, 0).getTime()),
                    summary: 'Asks when the invoice is paid',
                    messages: [],
                },
            ],
        }),
    );
    const {correspondent} = job(runs);

    /* When */
    const result = await correspondent.look();

    /* Then */
    assert.equal(result.kind, 'found');
    assert.deepEqual(
        result.kind === 'found' ? result.candidates.map((c) => [c.source.key, c.source.version, c.title]) : [],
        [
            ['gmail:thread-fake-9', 'message-fake-12', 'Reply to Alex: Invoice March'],
            ['slack:C0FAKE1:1766400000.000100', '1766400000.000200', 'Reply to Sam in #release'],
            ['slack:C0FAKE3:1766400000.000100', '1766400000.000200', 'Reply to Sam in #release'],
        ],
    );
});

test('a look reads with the read tools only and follows the threads already on the board', async () => {
    /* Given */
    const runs = fakeRuns(lookText());
    const {correspondent} = job(runs, [note(SLACK_DRAFT)]);

    /* When */
    await correspondent.look();

    /* Then */
    const request = runs.requests[0];
    assert.equal(request.worker, 'correspondent');
    assert.equal(request.model, undefined);
    assert.deepEqual(request.tools, CORRESPONDENT_READ_TOOLS);
    assert.ok(!request.tools!.some((tool) => CORRESPONDENT_SEND_TOOLS.includes(tool)));
    assert.match(request.data ?? '', /"key": "slack:C0FAKE1:1766400000.000100"/);
});

test('a look that could not read either service, or answered something else, is unknown, not empty', async () => {
    /* Given */
    const runs = fakeRuns(lookText({slack: 'unavailable', gmail: 'unavailable'}), 'I could not find anything.', {
        error: 'Out of share till Mon',
    });
    const {correspondent} = job(runs);

    /* When */
    const neither = await correspondent.look();
    const prose = await correspondent.look();
    const refused = await correspondent.look();

    /* Then */
    assert.deepEqual(
        [neither, prose, refused].map((r) => r.kind),
        ['unknown', 'unknown', 'unknown'],
    );
    assert.deepEqual(refused, {kind: 'unknown', reason: 'Out of share till Mon'});
});

test("a look's answer keeps only whole threads of services it read, once each", () => {
    /* Given */
    const text =
        'Here you go:\n' +
        lookText({
            gmail: 'unavailable',
            waiting: [
                slackThread(),
                slackThread({summary: 'the same thread again'}),
                slackThread({channel: 'C0FAKE2', latest: null}),
                slackThread({channel: 'C0FAKE3', waitingSince: 'yesterday-ish'}),
                {service: 'gmail', threadId: 't', latest: 'm', waitingSince: iso(NOW - 9 * HOUR)},
            ],
            latest: [
                {key: 'gmail:t', latest: 'm2'},
                {key: 'slack:C0FAKE9', latest: '1766400000.000900'},
            ],
        });

    /* When */
    const answer = parseLook(text);

    /* Then */
    assert.deepEqual(answer?.read, {slack: true, gmail: false});
    assert.deepEqual(
        answer?.waiting.map((t) => [t.channel, t.summary]),
        [['C0FAKE1', 'Asks for the staging link']],
    );
    assert.deepEqual(
        [...(answer?.latest ?? new Map())],
        [
            ['slack:C0FAKE9', '1766400000.000900'],
            ['slack:C0FAKE1:1766400000.000100', '1766400000.000200'],
        ],
    );
});

test('a thread already up at the same message is not drafted again; a newer message is', async () => {
    /* Given */
    const runs = fakeRuns(
        lookText({waiting: [slackThread()]}),
        lookText({waiting: [slackThread({latest: '1766400000.000300'})]}),
    );
    const {correspondent} = job(runs);
    const up = [note(SLACK_DRAFT)];

    /* When */
    const first = await correspondent.look();
    const second = await correspondent.look();

    /* Then */
    const sources = [first, second].map((r) => (r.kind === 'found' ? r.candidates[0].source : null));
    assert.equal(alreadyHad(sources[0]!, up), true);
    assert.equal(alreadyHad(sources[1]!, up), false);
});

// ── Draft ──

test('a draft writes the reply from the thread, which goes in the data, never the prompt', async () => {
    /* Given */
    const runs = fakeRuns(
        lookText({waiting: [slackThread()]}),
        JSON.stringify({reply: 'Here it is: https://staging.example.com'}),
    );
    const {correspondent} = job(runs);
    const looked = await correspondent.look();
    const candidate = looked.kind === 'found' ? looked.candidates[0] : null;

    /* When */
    const input = (await correspondent.draft(candidate!)) as NoteInput;

    /* Then */
    const request = runs.requests[1];
    assert.equal(request.model, 'sonnet');
    assert.deepEqual(request.tools, CORRESPONDENT_READ_TOOLS);
    assert.match(request.data ?? '', /Can you send me the staging link\?/);
    assert.doesNotMatch(request.prompt, /staging link/);
    assert.equal(input.kind, 'prepared');
    assert.equal(input.title, 'Reply to Sam in #release');
    assert.deepEqual(input.source, {key: 'slack:C0FAKE1:1766400000.000100', version: '1766400000.000200'});
    assert.deepEqual(
        [(input.draft as ReplyDraft).text, (input.draft as ReplyDraft).channel, (input.draft as ReplyDraft).threadTs],
        ['Here it is: https://staging.example.com', 'C0FAKE1', '1766400000.000100'],
    );
});

test('no note when the draft finds no reply is needed', async () => {
    /* Given */
    const runs = fakeRuns(JSON.stringify({reply: null, why: 'Only a thanks'}));
    const {correspondent} = job(runs);
    const thread = parseLook(lookText({waiting: [slackThread()]}))!.waiting[0] as WaitingThread;

    /* When */
    const input = await correspondent.draft({source: {key: 'k', version: 'v'}, title: 't', context: thread});

    /* Then */
    assert.equal(input, null);
});

// ── Asking colleagues ──

const FREE = 'Free on Thursday 7 January 2027, 10:00–11:00.';
const QUESTION = 'Is there an hour free on 6, 7 or 8 January 2027?';
const ASK_PATSY = JSON.stringify({ask: [{who: 'Patsy', question: QUESTION}]});

function dateCandidate() {
    const thread = parseLook(lookText({waiting: [slackThread({summary: 'Asks for a date'})]}))!.waiting[0];
    return {source: {key: 'k', version: 'v'}, title: 'Reply to Sam in #release', context: thread};
}

test('a reply that needs a date is worked out by three hires together, and the note keeps what they said', async () => {
    /* Given */
    const due = 'The release is still open, due Wednesday 6 January 2027.';
    const runs = fakeRuns(ASK_PATSY, JSON.stringify({reply: 'Thursday at 10:00 works.'}));
    const {huddles, heard} = huddlesWith({
        secretary: (ask) =>
            ask.mayAsk.length ? {ask: {to: 'runner', question: 'What is due that week?'}} : {answer: FREE},
        runner: () => ({answer: due}),
    });
    const {correspondent} = job(runs, [], huddles);

    /* When */
    const input = await correspondent.draft(dateCandidate());

    /* Then */
    assert.deepEqual(
        heard.map(({to, ask}) => [ask.from, to, ask.question]),
        [
            ['correspondent', 'secretary', QUESTION],
            ['secretary', 'runner', 'What is due that week?'],
            ['correspondent', 'secretary', QUESTION],
        ],
    );
    assert.deepEqual(input!.huddle, [
        {from: 'correspondent', to: 'secretary', text: QUESTION},
        {from: 'secretary', to: 'runner', text: 'What is due that week?'},
        {from: 'runner', to: 'secretary', text: due},
        {from: 'secretary', to: 'correspondent', text: FREE},
    ]);
    const [first, second] = runs.requests;
    assert.match(first.prompt, /Patsy, who reads the user's calendar/);
    assert.match(first.prompt, /Paz, who reads the user's task list/);
    assert.ok(second.data!.includes(FREE) && second.data!.includes(due));
    assert.ok(!second.prompt.includes(FREE));
    assert.deepEqual(second.tools, CORRESPONDENT_READ_TOOLS);
    assert.equal((input!.draft as ReplyDraft).text, 'Thursday at 10:00 works.');
    assert.equal(input!.detail, 'Asks for a date');
});

test('when a colleague cannot answer, the reply is still drafted, with the date left to the user', async () => {
    /* Given */
    const runs = fakeRuns(ASK_PATSY, JSON.stringify({reply: 'How about [date]?'}));
    const {huddles} = huddlesWith({secretary: () => ({error: 'Out of share till Mon'})});
    const {correspondent} = job(runs, [], huddles);

    /* When */
    const input = await correspondent.draft(dateCandidate());

    /* Then */
    assert.match(runs.requests[1].prompt, /in brackets/);
    assert.match(runs.requests[1].data!, /Patsy to Pattie: I could not find that out\./);
    assert.ok(!runs.requests[1].data!.includes('Out of share'));
    assert.equal((input!.draft as ReplyDraft).text, 'How about [date]?');
});

test('with nobody else hired nothing offers to ask, and a question anyway goes nowhere', async () => {
    /* Given */
    const runs = fakeRuns(ASK_PATSY);
    const {correspondent} = job(runs);

    /* When */
    const input = await correspondent.draft(dateCandidate());

    /* Then */
    assert.equal(input, null);
    assert.equal(runs.requests.length, 1);
    assert.doesNotMatch(runs.requests[0].prompt, /Patsy|"ask"/);
});

test('a Change can ask again, and what was said for it goes with the new draft', async () => {
    /* Given */
    const runs = fakeRuns(ASK_PATSY, JSON.stringify({reply: 'Thursday at 10:00?'}));
    const {correspondent, redrafts} = job(runs, [], huddlesWith({secretary: () => ({answer: FREE})}).huddles);

    /* When */
    await correspondent.redraft(note(SLACK_DRAFT), 'A week later');

    /* Then */
    assert.match(runs.requests[1].prompt, /A week later/);
    assert.deepEqual(redrafts, [
        {
            id: 'n1',
            draft: {...SLACK_DRAFT, text: 'Thursday at 10:00?'},
            detail: null,
            huddle: [
                {from: 'correspondent', to: 'secretary', text: QUESTION},
                {from: 'secretary', to: 'correspondent', text: FREE},
            ],
        },
    ]);
});

test('she answers a colleague from Slack and Gmail with her read tools only, the question as data', async () => {
    /* Given */
    const runs = fakeRuns(JSON.stringify({answer: 'Sam agreed to Thursday.'}));
    const {correspondent} = job(runs);
    const question = 'What did Sam agree to?';

    /* When */
    const answer = await correspondent.answer({from: 'secretary', question, said: [], mayAsk: []});

    /* Then */
    assert.deepEqual(answer, {answer: 'Sam agreed to Thursday.'});
    assert.deepEqual(runs.requests[0].tools, CORRESPONDENT_READ_TOOLS);
    assert.ok(runs.requests[0].data!.includes(question) && !runs.requests[0].prompt.includes(question));
});

// ── Send ──

test('Yes sends exactly the stored Slack reply in its thread, with the Slack send tool alone', async () => {
    /* Given */
    const runs = fakeRuns(JSON.stringify({sent: true, link: 'https://example.slack.com/archives/C0FAKE1/p1'}));
    const {correspondent} = job(runs);

    /* When */
    const result = await correspondent.send(note(SLACK_DRAFT));

    /* Then */
    assert.deepEqual(result, {ok: true, link: 'https://example.slack.com/archives/C0FAKE1/p1'});
    assert.equal(runs.requests.length, 1);
    assert.deepEqual(runs.requests[0].tools, [SLACK_SEND_TOOL]);
    assert.deepEqual(JSON.parse(runs.requests[0].data!), {
        channel_id: 'C0FAKE1',
        message: SLACK_DRAFT.text,
        thread_ts: '1766400000.000100',
    });
    assert.ok(jobSpec('correspondent').sendTools.includes(SLACK_SEND_TOOL));
    assert.ok(!jobSpec('correspondent').allowedTools.includes(SLACK_SEND_TOOL));
});

test('Yes on an email replies to the waiting message with the Gmail reply tool alone', async () => {
    /* Given */
    const runs = fakeRuns(JSON.stringify({sent: true, link: null}));
    const {correspondent} = job(runs);

    /* When */
    const result = await correspondent.send(
        note(GMAIL_DRAFT, {source: {key: 'gmail:thread-fake-9', version: 'message-fake-12'}}),
    );

    /* Then */
    assert.deepEqual(result, {ok: true, link: null});
    assert.deepEqual(runs.requests[0].tools, [GMAIL_REPLY_TOOL]);
    assert.deepEqual(JSON.parse(runs.requests[0].data!), {messageId: 'message-fake-12', body: GMAIL_DRAFT.text});
});

test('a DM message not in a thread is answered in the DM, without starting a thread', async () => {
    /* Given */
    const runs = fakeRuns(JSON.stringify({sent: true, link: null}));
    const {correspondent} = job(runs);

    /* When */
    await correspondent.send(note({...SLACK_DRAFT, channel: 'D0FAKE1', threadTs: null}));

    /* Then */
    assert.deepEqual(JSON.parse(runs.requests[0].data!), {channel_id: 'D0FAKE1', message: SLACK_DRAFT.text});
});

test('a send that failed, refused or said nothing clear is an error, and a note without a reply sends nothing', async () => {
    /* Given */
    const runs = fakeRuns(JSON.stringify({sent: false, why: 'channel_not_found'}), 'Done!', {
        error: 'Out of share till Mon',
    });
    const {correspondent} = job(runs);

    /* When */
    const failed = await correspondent.send(note(SLACK_DRAFT));
    const unclear = await correspondent.send(note(SLACK_DRAFT));
    const refused = await correspondent.send(note(SLACK_DRAFT));
    const empty = await correspondent.send(note(SLACK_DRAFT, {draft: {}}));

    /* Then */
    assert.deepEqual(failed, {error: 'channel_not_found'});
    assert.match('error' in unclear ? unclear.error : '', /check the thread/);
    assert.deepEqual(refused, {error: 'Out of share till Mon'});
    assert.deepEqual(empty, {error: 'This note has no reply to send.'});
    assert.equal(runs.requests.length, 3);
});

// ── Change ──

test('Change redrafts the same reply with the instruction and keeps where it goes', async () => {
    /* Given */
    const runs = fakeRuns(JSON.stringify({reply: 'Link: https://staging.example.com'}));
    const {correspondent, redrafts} = job(runs);

    /* When */
    await correspondent.redraft(note(SLACK_DRAFT), 'Shorter');

    /* Then */
    assert.match(runs.requests[0].prompt, /Shorter/);
    assert.deepEqual(runs.requests[0].tools, CORRESPONDENT_READ_TOOLS);
    assert.deepEqual(redrafts, [
        {id: 'n1', draft: {...SLACK_DRAFT, text: 'Link: https://staging.example.com'}, detail: null},
    ]);
});

test('a Change that failed brings the note back as it was, saying why', async () => {
    /* Given */
    const runs = fakeRuns({error: 'Out of share till Mon'});
    const {correspondent, redrafts} = job(runs);

    /* When */
    await correspondent.redraft(note(SLACK_DRAFT), 'Shorter');

    /* Then */
    assert.deepEqual(redrafts[0].draft, SLACK_DRAFT);
    assert.match(redrafts[0].detail ?? '', /Could not change the reply: Out of share till Mon/);
});

// ── Stale ──

test('a note goes stale when the thread moved on since, and not when it could not be read', async () => {
    /* Given */
    const open = [note(SLACK_DRAFT)];
    const key = 'slack:C0FAKE1:1766400000.000100';
    const runs = fakeRuns(
        lookText({latest: [{key, latest: '1766400000.000200'}]}),
        lookText({latest: [{key, latest: '1766400000.000500'}]}),
        {error: 'offline'},
        lookText({slack: 'unavailable', latest: [{key, latest: '1766400000.000500'}]}),
    );
    const {correspondent} = job(runs, open);

    /* When */
    const stale: boolean[] = [];
    for (let i = 0; i < 4; i++) {
        await correspondent.look();
        stale.push(await correspondent.isStale(open[0]));
    }

    /* Then */
    assert.deepEqual(stale, [false, true, false, false]);
});

test('a reconnect note is never stale through her', async () => {
    /* Given */
    const runs = fakeRuns(lookText({latest: [{key: 'connector:Slack', latest: 'x'}]}));
    const {correspondent} = job(runs);
    await correspondent.look();

    /* When */
    const stale = await correspondent.isStale(
        note(SLACK_DRAFT, {kind: 'needs-you', draft: null, source: {key: 'connector:Slack', version: 'needs-auth'}}),
    );

    /* Then */
    assert.equal(stale, false);
});

// ── Archive ──

const ARCHIVE_DRAFT: ArchiveDraft = {action: 'archive', threadId: 'thread-done-1', latest: 'message-done-3'};

function finishedThread(fields: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        threadId: 'thread-done-1',
        latest: 'message-done-3',
        from: 'Alex',
        where: 'Invoice March',
        // Monday 09:00: a working day and six hours before NOW.
        lastAt: iso(new Date(2026, 11, 21, 9, 0).getTime()),
        labels: ['INBOX', 'IMPORTANT'],
        why: 'Alex confirmed the payment; nothing left to answer.',
        ...fields,
    };
}

function archiveNote(fields: Partial<Note> = {}): Note {
    return note(GMAIL_DRAFT, {
        title: 'Archive the thread with Alex: Invoice March',
        draft: ARCHIVE_DRAFT,
        source: {key: 'gmail:thread-done-1:archive', version: 'message-done-3'},
        ...fields,
    });
}

test('a finished email thread gets a note suggesting to archive it, after the replies and without a draft run', async () => {
    /* Given */
    const runs = fakeRuns(lookText({waiting: [slackThread()], finished: [finishedThread()]}));
    const {correspondent} = job(runs);

    /* When */
    const looked = await correspondent.look();
    const candidates = looked.kind === 'found' ? looked.candidates : [];
    const input = await correspondent.draft(candidates[1]);

    /* Then */
    assert.deepEqual(
        candidates.map((c) => c.title),
        ['Reply to Sam in #release', 'Archive the thread with Alex: Invoice March'],
    );
    assert.deepEqual(input, {
        worker: 'correspondent',
        kind: 'prepared',
        title: 'Archive the thread with Alex: Invoice March',
        detail: 'Alex confirmed the payment; nothing left to answer.',
        draft: ARCHIVE_DRAFT,
        source: {key: 'gmail:thread-done-1:archive', version: 'message-done-3'},
        sessionId: null,
    });
    assert.equal(runs.requests.length, 1);
});

test('no archive suggestion for a thread that is recent, unread, starred, out of the inbox, unexplained or waiting', async () => {
    /* Given */
    const waitingEmail = {
        service: 'gmail',
        threadId: 'waiting',
        latest: 'm',
        from: 'Kim',
        where: 'Planning',
        waitingSince: iso(NOW - HOUR),
        messages: [],
    };
    const runs = fakeRuns(
        lookText({
            waiting: [waitingEmail],
            finished: [
                finishedThread({threadId: 'recent', lastAt: iso(NOW - 5 * HOUR)}),
                finishedThread({threadId: 'unread', labels: ['INBOX', 'UNREAD']}),
                finishedThread({threadId: 'starred', labels: ['INBOX', 'STARRED']}),
                finishedThread({threadId: 'archived', labels: ['IMPORTANT']}),
                finishedThread({threadId: 'unlabelled', labels: undefined}),
                finishedThread({threadId: 'unexplained', why: ''}),
                finishedThread({threadId: 'waiting'}),
            ],
        }),
        lookText({gmail: 'unavailable', finished: [finishedThread()]}),
    );
    const {correspondent} = job(runs);

    /* When */
    const looked = await correspondent.look();
    const unread = await correspondent.look();

    /* Then */
    assert.deepEqual(looked, {kind: 'found', candidates: []});
    assert.deepEqual(unread, {kind: 'found', candidates: []});
});

test('no archive suggestion while its reply is on the board, or while three suggestions already are', async () => {
    /* Given */
    const finished = [finishedThread()];
    const reply = note({...GMAIL_DRAFT, threadId: 'thread-done-1'});
    const three = ['a', 'b', 'c'].map((id) => archiveNote({id, draft: {...ARCHIVE_DRAFT, threadId: id}}));

    /* When */
    const replying = await job(fakeRuns(lookText({finished})), [reply]).correspondent.look();
    const full = await job(fakeRuns(lookText({finished})), three).correspondent.look();
    const room = await job(fakeRuns(lookText({finished})), three.slice(1)).correspondent.look();

    /* Then */
    assert.deepEqual(
        [replying, full, room].map((r) => (r.kind === 'found' ? r.candidates.length : null)),
        [0, 0, 1],
    );
});

test('a No to archiving is not asked again until the thread moves on; a sent reply does not rule it out', async () => {
    /* Given */
    const {correspondent} = job(fakeRuns(lookText({finished: [finishedThread()]})));
    const looked = await correspondent.look();
    const source = looked.kind === 'found' ? looked.candidates[0].source : null;
    const refused = archiveNote({state: 'done', outcome: 'dropped'});
    const replied = note(GMAIL_DRAFT, {
        state: 'done',
        outcome: 'sent',
        source: {key: 'gmail:thread-done-1', version: 'message-done-3'},
    });

    /* When */
    const afterNo = alreadyHad(source!, [refused]);
    const afterReply = alreadyHad(source!, [replied]);
    const movedOn = alreadyHad({...source!, version: 'message-done-4'}, [refused]);

    /* Then */
    assert.deepEqual([afterNo, afterReply, movedOn], [true, false, false]);
});

test('Yes archives that thread only, with the archive tool and the read that checks for a newer message', async () => {
    /* Given */
    const runs = fakeRuns(JSON.stringify({sent: true, link: null}));
    const {correspondent} = job(runs);

    /* When */
    const result = await correspondent.send(archiveNote());

    /* Then */
    assert.deepEqual(result, {ok: true, link: null});
    assert.deepEqual(runs.requests[0].tools, [GMAIL_THREAD_TOOL, GMAIL_ARCHIVE_TOOL]);
    assert.deepEqual(JSON.parse(runs.requests[0].data!), {threadId: 'thread-done-1', latest: 'message-done-3'});
    assert.match(runs.requests[0].prompt, /labelIds \["INBOX"\]/);
    assert.ok(jobSpec('correspondent').sendTools.includes(GMAIL_ARCHIVE_TOOL));
    assert.ok(!jobSpec('correspondent').allowedTools.includes(GMAIL_ARCHIVE_TOOL));
});

test('an archive that was held back, or said nothing clear, is an error', async () => {
    /* Given */
    const newer = 'A newer message came in, so the thread stays in the inbox.';
    const runs = fakeRuns(JSON.stringify({sent: false, why: newer}), JSON.stringify({sent: false}), 'Done!');
    const {correspondent} = job(runs);

    /* When */
    const held = await correspondent.send(archiveNote());
    const unexplained = await correspondent.send(archiveNote());
    const unclear = await correspondent.send(archiveNote());

    /* Then */
    assert.deepEqual(held, {error: newer});
    assert.deepEqual(unexplained, {error: 'The thread was not archived.'});
    assert.match('error' in unclear ? unclear.error : '', /check it in Gmail/);
});

test('an archive suggestion goes stale when the thread moved on, waits on the user or left the inbox', async () => {
    /* Given */
    const open = [archiveNote()];
    const key = 'gmail:thread-done-1';
    const same = {key, latest: 'message-done-3', inInbox: true};
    const waiting = {
        service: 'gmail',
        threadId: 'thread-done-1',
        latest: 'message-done-3',
        waitingSince: iso(NOW - HOUR),
        messages: [],
    };
    const runs = fakeRuns(
        lookText({latest: [same]}),
        lookText({latest: [{...same, latest: 'message-done-4'}]}),
        lookText({latest: [{...same, inInbox: false}]}),
        lookText({latest: [same], waiting: [waiting]}),
        lookText({gmail: 'unavailable', latest: [{...same, inInbox: false}]}),
        {error: 'offline'},
    );
    const {correspondent} = job(runs, open);

    /* When */
    const stale: boolean[] = [];
    for (let i = 0; i < 6; i++) {
        await correspondent.look();
        stale.push(await correspondent.isStale(open[0]));
    }

    /* Then */
    assert.deepEqual(stale, [false, true, true, true, false, false]);
    assert.match(runs.requests[0].data ?? '', /"key": "gmail:thread-done-1"/);
});

// ── Through the workers' runs ──

test('a connector that needs signing in puts up a reconnect note through her runs', async () => {
    /* Given */
    const notes: NoteInput[] = [];
    const result = (text: string, connectors: HeadlessResult['connectors']): HeadlessResult => ({
        status: 'done',
        reason: null,
        text,
        cost: null,
        connectors,
        sessionId: null,
        worktree: null,
        quiet: true,
        startedAt: NOW - 1000,
        endedAt: NOW,
    });
    const looks: Array<{tools: readonly string[]; connectors: readonly string[]}> = [];
    const runs = new WorkerRuns({
        headless: {
            look: async (request) => {
                looks.push(request);
                return result(lookText({gmail: 'unavailable'}), {Slack: 'ok', Gmail: 'needs-auth'});
            },
            draft: async () => result('', {}),
        },
        budget: {
            canStart: async () => ({ok: true}),
            record: (input) => ({...input, id: 'x'}),
            readWeek: async () => ({percent: 40, reset: null}),
            remainingUsd: () => 0.5,
        },
        workforce: {
            putUp: (input) => {
                notes.push(input);
                return {error: 'not kept in this fake'};
            },
            tagSession: () => undefined,
        },
        lookCwd: '/home',
        log: silentLog,
    });
    const correspondent = new CorrespondentJob({
        runs,
        workforce: {redrafted: () => ({error: 'unused'})},
        openNotes: () => [],
        workingHours: () => DEFAULT_WORKING_HOURS,
        huddles: huddlesWith().huddles,
        clock: {now: () => NOW},
        log: silentLog,
    });

    /* When */
    const looked = await correspondent.look();

    /* Then */
    assert.equal(looked.kind, 'found');
    assert.deepEqual(looks[0].connectors, ['Slack', 'Gmail']);
    assert.deepEqual(looks[0].tools, CORRESPONDENT_READ_TOOLS);
    assert.deepEqual(
        notes.map((n) => [n.worker, n.kind, n.title]),
        [['correspondent', 'needs-you', 'Reconnect Gmail at claude.ai']],
    );
});
