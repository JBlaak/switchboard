/** Done today: what each worker finished, joined from the notes, the work errands, the merges and the runs. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {doneGroups, doneLinks, nothingFrom} from '../src/domain/workforce/done';
import {outputHeading} from '../src/domain/workforce/output';
import {workforceView} from '../src/domain/workforce/view';
import {NO_BREAK} from '../src/domain/workforce/break';
import {EMPTY_MERGE_MANAGER_STATE} from '../src/domain/merge-manager/model';
import type {JobId} from '../src/domain/workforce/catalogue';
import type {WorkErrand} from '../src/domain/workforce/finish-work';
import type {Note} from '../src/domain/workforce/notes';
import type {MergeManagerState} from '../src/domain/merge-manager/model';
import type {ScheduleManagerFacts} from '../src/domain/schedule/manager';

/** 20 December 2026, 10:00 local time. */
const NOW = new Date(2026, 11, 20, 10, 0).getTime();
const HOUR = 3_600_000;
const YESTERDAY = NOW - 12 * HOUR;

const REPLY = {
    service: 'slack',
    channel: 'C1',
    threadTs: null,
    threadId: null,
    replyTo: null,
    from: 'Ben',
    where: '#release',
    text: 'It is up.',
    messages: [],
};

function done(id: string, extra: Partial<Note> = {}): Note {
    return {
        id,
        worker: 'correspondent',
        kind: 'prepared',
        title: `Note ${id}`,
        detail: 'Why it is here',
        draft: REPLY,
        source: null,
        sessionId: null,
        createdAt: NOW - 3 * HOUR,
        answeredAt: NOW - HOUR,
        state: 'done',
        outcome: 'sent',
        sentLink: null,
        reason: null,
        changes: [],
        redrafting: false,
        memoryDiff: null,
        ...extra,
    };
}

function errand(extra: Partial<WorkErrand> = {}): WorkErrand {
    return {
        id: 'e1',
        worker: 'runner',
        sessionId: 'work-session',
        currentId: 'work-session',
        worktree: '/w',
        noteId: 'chore',
        title: 'Update the image library',
        startedAt: NOW - 2 * HOUR,
        finished: null,
        stoppedAt: null,
        stoppedWhy: null,
        ...extra,
    };
}

function groups(
    hired: readonly JobId[],
    notes: readonly Note[],
    {
        errands = [] as readonly WorkErrand[],
        merge = EMPTY_MERGE_MANAGER_STATE as MergeManagerState,
        schedule = null as ScheduleManagerFacts | null,
    } = {},
) {
    const view = workforceView(hired, notes, [], NOW, NO_BREAK, undefined, [], null, errands);
    return doneGroups({view, merge, schedule, now: NOW});
}

test('work is grouped by worker, newest first, with what was put away last', () => {
    /* Given */
    const notes = [
        done('dismissed', {outcome: 'dismissed', answeredAt: NOW}),
        done('early', {answeredAt: NOW - 2 * HOUR}),
        done('late'),
        done('invite', {worker: 'secretary', draft: null}),
    ];

    /* When */
    const result = groups(['correspondent', 'secretary'], notes);

    /* Then */
    assert.deepEqual(
        result.map((group) => [group.name, group.summary, group.items.map((item) => item.id)]),
        [
            ['Pattie', '2 finished, 1 put away', ['late', 'early', 'dismissed']],
            ['Patsy', '1 finished', ['invite']],
        ],
    );
});

test('each outcome reads in its worker’s own terms, and a No gives your reason', () => {
    /* Given */
    const event = {id: 'e', title: 'Sync', start: NOW, end: NOW + HOUR, allDay: false, conflicts: []};
    const notes = [
        done('1', {answeredAt: NOW - 1}),
        done('2', {answeredAt: NOW - 2, draft: {action: 'archive', threadId: 't', latest: 'm'}}),
        done('3', {answeredAt: NOW - 3, outcome: 'dropped', reason: 'Not this year'}),
        done('4', {
            worker: 'secretary',
            answeredAt: NOW - 4,
            draft: {kind: 'invite', event, response: 'declined', note: ''},
        }),
        done('5', {worker: 'secretary', answeredAt: NOW - 5, draft: {kind: 'prep', event, prep: 'Bring notes'}}),
        done('6', {worker: 'reviewer', answeredAt: NOW - 6, draft: {}}),
        done('7', {worker: 'reviewer', answeredAt: NOW - 7, draft: {}, outcome: 'stale'}),
        done('8', {
            worker: 'reviewer',
            answeredAt: NOW - 8,
            source: {key: 'memory:reviewer/general.md', version: null},
        }),
    ];

    /* When */
    const items = groups(['correspondent', 'secretary', 'reviewer'], notes).flatMap((group) => group.items);
    const outcome = Object.fromEntries(items.map((item) => [item.id, item.outcome]));

    /* Then */
    assert.deepEqual(outcome, {
        1: 'Reply sent',
        2: 'Archived',
        3: 'Dropped',
        4: 'Declined',
        5: 'Read',
        6: 'Review posted',
        7: 'No longer needed',
        8: 'Remembered',
    });
    assert.equal(items.find((item) => item.id === '3')!.line, 'Your reason: Not this year');
});

test('a yes to Paz shows his work: working, then his closing note and pull request', () => {
    /* Given */
    const chore = done('chore', {worker: 'runner', draft: null});
    const finished = {
        outcome: 'done' as const,
        note: 'Updated it; all tests pass.',
        link: 'https://github.com/acme/api/pull/214',
        at: NOW - 1000,
    };

    /* When */
    const [working] = groups(['runner'], [chore], {errands: [errand()]})[0]!.items;
    const [ended] = groups(['runner'], [chore], {errands: [errand({finished})]})[0]!.items;
    const [stopped] = groups(['runner'], [chore], {
        errands: [errand({stoppedAt: NOW - 1, stoppedWhy: 'it is waiting for you'})],
    })[0]!.items;

    /* Then */
    assert.deepEqual([working!.outcome, working!.tone], ['Working', 'working']);
    assert.deepEqual([ended!.outcome, ended!.line, ended!.at], ['Done', finished.note, finished.at]);
    assert.deepEqual(doneLinks(ended!), [
        {kind: 'url', label: 'Open the pull request', url: finished.link},
        {kind: 'session', label: 'Open the session', sessionId: 'work-session'},
    ]);
    assert.deepEqual([stopped!.outcome, stopped!.line], ['Stopped', 'it is waiting for you']);
});

test('work that ended today shows without its note of yesterday; older work does not', () => {
    /* Given */
    const finish = (at: number) => ({outcome: 'done' as const, note: 'Done.', link: null, at});
    const errands = [
        errand({id: 'overnight', noteId: 'old', startedAt: YESTERDAY, finished: finish(NOW - HOUR)}),
        errand({id: 'older', noteId: 'older', startedAt: YESTERDAY - HOUR, finished: finish(YESTERDAY)}),
    ];

    /* When */
    const result = groups(['runner'], [], {errands});

    /* Then */
    assert.deepEqual(
        result.flatMap((group) => group.items.map((item) => item.id)),
        ['work:overnight'],
    );
});

test("Pax's merges and Pa's runs of today are theirs, after the hires", () => {
    /* Given */
    const pr = (number: number, at: number) => ({
        key: `acme/web#${number}`,
        repository: 'acme/web',
        number,
        title: 'New prices',
        url: `https://github.com/acme/web/pull/${number}`,
        landedAt: at - 38 * 60_000,
        stage: {kind: 'merged', at},
    });
    const merge = {
        lanes: [{repository: 'acme/web', pullRequests: [pr(205, NOW - HOUR), pr(190, YESTERDAY)]}],
        needsYou: 0,
    } as unknown as MergeManagerState;
    const run = (id: string, status: string, endedAt: number | null) => ({
        id,
        scheduleKey: 'sweep',
        sessionId: null,
        status,
        dueAt: null,
        startedAt: NOW - 7 * HOUR,
        endedAt,
        reason: null,
        report: '## Two updates\nMore',
    });
    const schedule = {
        schedules: [{key: 'sweep', settings: {name: 'Dependency sweep'}}],
        recentRuns: [
            run('ok', 'done', NOW - 6 * HOUR),
            run('bad', 'failed', NOW - 5 * HOUR),
            run('going', 'running', null),
            run('before', 'done', YESTERDAY),
        ],
    } as unknown as ScheduleManagerFacts;

    /* When */
    const result = groups(['merge', 'schedule', 'correspondent', 'bug'], [done('reply')], {merge, schedule});

    /* Then */
    assert.deepEqual(
        result.map((group) => [group.name, group.summary]),
        [
            ['Pattie', '1 finished'],
            ['Pax', '1 finished'],
            ['Pa', '1 finished, 1 went wrong'],
        ],
    );
    assert.equal(result[1]!.items[0]!.line, 'web, 38 min from landed to merged');
    assert.deepEqual(
        result[2]!.items.map((item) => [item.title, item.outcome, item.line]),
        [
            ['Dependency sweep', 'Failed', 'Two updates'],
            ['Dependency sweep', 'Done', 'Two updates'],
        ],
    );
    const workers = workforceView(['merge', 'schedule', 'correspondent', 'bug'], [], [], NOW).workers;
    assert.equal(nothingFrom(workers, result), 'Nothing recorded today from Patrick.');
    assert.equal(nothingFrom(workers, []), null);
});

test('without the Merge manager on, its merges are nobody’s', () => {
    /* When */
    const result = groups(['correspondent'], []);

    /* Then */
    assert.deepEqual(result, []);
});

test('the heading says whether the draft went out', () => {
    /* When */
    const headings = [
        done('1', {state: 'for-you', outcome: null}),
        done('2'),
        done('3', {outcome: 'dropped'}),
        done('4', {draft: null}),
    ].map(outputHeading);

    /* Then */
    assert.deepEqual(headings, [
        {what: 'Reply', where: 'Slack, #release'},
        {what: 'Reply as sent', where: 'Slack, #release'},
        {what: 'Reply, not sent', where: 'Slack, #release'},
        null,
    ]);
});
