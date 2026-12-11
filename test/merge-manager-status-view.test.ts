/**
 * What the Merge manager's page by status says in words (`status-view`): a
 * parked flag's cloth, a lane's facts beside its track, the counts, the time
 * pins under the blocks, Coming up's footer, a Moving row's reason, a row's
 * conflict flag and the folded section the selection unfolds.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mergeManagerState} from '../src/domain/merge-manager/landed';
import {pageLanes} from '../src/domain/merge-manager/page';
import {statusGroups} from '../src/domain/merge-manager/status';
import type {LaneTimes, Timeline, TimelineFlag} from '../src/domain/merge-manager/times';
import type {OpenPullRequest} from '../src/domain/merge-manager/not-landed';
import {
    clock,
    comingUpFooter,
    conflictText,
    countText,
    expectedClock,
    flagText,
    foldedGroupOf,
    laneFacts,
    needsYouReason,
    reasonParts,
    timePins,
} from '../src/renderer/ui/merge-manager/status-view';
import {HEAD, MIN, NOW, REPO, landedPr} from './support/merge-manager-fixtures';

function flag(over: Partial<TimelineFlag>): TimelineFlag {
    return {at: 0.5, keys: ['a#1'], numbers: [498], tone: 'needsYou', title: '', ...over};
}

function times(rows: [string, number, boolean][], over: Partial<LaneTimes> = {}): LaneTimes {
    return {
        runMs: 11 * MIN,
        rows: new Map(rows.map(([key, at, rough]) => [key, {from: NOW, at, minutes: 0, rough}])),
        clearsAt: rows.length > 0 ? Math.max(...rows.map(([, at]) => at)) : null,
        ...over,
    };
}

function draft(number: number): OpenPullRequest {
    return {
        repository: REPO,
        number,
        title: 'Draft',
        url: '',
        isDraft: true,
        createdAt: NOW,
        headRef: 'b',
        reviewDecision: null,
        mergeable: 'MERGEABLE',
        checks: null,
        reviewRequested: [],
        changesRequestedBy: [],
        approvedBy: [],
    };
}

test('a flag says its sign and the PR for one, its sign and how many for several', () => {
    /* Given */
    const one = flag({tone: 'needsYou', numbers: [498]});
    const fixing = flag({tone: 'fixing', numbers: [503]});
    const several = flag({tone: 'held', numbers: [511, 512, 513], keys: ['a', 'b', 'c']});
    const untimed = flag({tone: 'untimed', numbers: [520]});

    /* When */
    const texts = [one, fixing, several, untimed].map(flagText);

    /* Then */
    assert.deepEqual(texts, ['! #498', '↻ #503', '‖ 3', '? #520']);
});

test("a lane's facts: its kind, one CI run and when it is clear, and the approval warning apart", () => {
    /* Given */
    const lane = {...pageLanes(mergeManagerState([landedPr(1, 10, 'switchboard', HEAD)], new Map()))[0]!};
    const warned = {...lane, approvalLostOnPush: true};
    const lt = times([['k', NOW + 14 * MIN, false]]);

    /* When */
    const facts = laneFacts(warned, lt);

    /* Then */
    assert.equal(facts.line, `Switchboard lane · CI ~11 min · clear by ~${clock(NOW + 14 * MIN)}`);
    assert.equal(facts.warning, 'updating the head loses its approval');
    assert.match(facts.title, /dismisses its approval/);
    assert.equal(laneFacts(lane, times([], {runMs: null})).line, 'Switchboard lane');
    assert.equal(laneFacts(undefined, undefined).line, 'nothing landed yet');
});

test('a count reads lower-case', () => {
    /* Given */
    const count = {id: 'ready' as const, name: 'Ready to land', count: 2};

    /* When */
    const text = countText(count);

    /* Then */
    assert.equal(text, '2 ready to land');
});

test('one draft reads singular', () => {
    /* Given */
    const drafts = {id: 'drafts' as const, name: 'Drafts', count: 1};
    const line = {id: 'line' as const, name: 'In line', count: 1};

    /* When */
    const texts = [countText(drafts), countText({...drafts, count: 2}), countText(line)];

    /* Then */
    assert.deepEqual(texts, ['1 draft', '2 drafts', '1 in line']);
});

test('pins stand at their blocks’ ends, rough ones with ≈, and one too close to the last is left out', () => {
    /* Given */
    const lt = times([
        ['a', NOW + 10 * MIN, false],
        ['b', NOW + 12 * MIN, false],
        ['c', NOW + 40 * MIN, true],
    ]);
    const blocks = [
        {key: 'c', end: 0.66},
        {key: 'a', end: 0.16},
        {key: 'b', end: 0.2},
    ];

    /* When */
    const pins = timePins(blocks, lt);

    /* Then */
    assert.deepEqual(
        pins.map((pin) => [pin.key, pin.text]),
        [
            ['a', '~' + clock(NOW + 10 * MIN)],
            ['c', '≈' + clock(NOW + 40 * MIN)],
        ],
    );
    assert.equal(expectedClock({at: NOW, rough: true}), '≈' + clock(NOW));
});

test("Coming up's footer: how many landed with the next and the last merge, how many parked or without a time, and the not landed", () => {
    /* Given */
    const lt = times([
        ['a', NOW + 10 * MIN, false],
        ['b', NOW + 30 * MIN, false],
    ]);
    const line: Timeline = {
        from: NOW,
        to: NOW + 60 * MIN,
        ticks: [],
        tracks: [
            {
                repository: REPO,
                blocks: [],
                flags: [flag({keys: ['x', 'y']}), flag({keys: ['z']}), flag({keys: ['u'], tone: 'untimed'})],
            },
        ],
    };

    /* When */
    const footer = comingUpFooter(line, new Map([[REPO, lt]]), 4);

    /* Then */
    assert.equal(footer.landed, `2 landed: next ~${clock(NOW + 10 * MIN)}, all by ~${clock(NOW + 30 * MIN)}`);
    assert.equal(footer.parked, '3 parked');
    assert.equal(footer.untimed, '1 without a time');
    assert.equal(footer.notLanded, '+ 4 not landed');
    assert.deepEqual(comingUpFooter({...line, tracks: []}, new Map(), 0), {
        landed: null,
        parked: null,
        untimed: null,
        notLanded: null,
    });
});

test("a Moving row's reason names its status first, and does not say it twice", () => {
    /* Given */
    const apart = ['Merging', 'Being updated on the trunk at the head'] as const;
    const leading = ['Checks running', 'Checks running · approved by ann'] as const;

    /* When */
    const parts = [reasonParts(...apart), reasonParts(...leading)];

    /* Then */
    assert.deepEqual(parts, [
        {lead: 'Merging', rest: ' · Being updated on the trunk at the head'},
        {lead: 'Checks running', rest: ' · approved by ann'},
    ]);
});

test('a conflict flag says it conflicts now or will, with what comes of it; none says nothing', () => {
    /* Given */
    const flags = ['now', 'will', null] as const;

    /* When */
    const texts = flags.map(conflictText);

    /* Then */
    assert.equal(texts[0]!.text, 'conflicts');
    assert.match(texts[0]!.title, /^Conflicts with its base\. Once landed, a fix errand solves it/);
    assert.equal(texts[1]!.text, 'will conflict');
    assert.match(texts[1]!.title, /^A test rebase found it will conflict with the trunk\./);
    assert.equal(texts[2], null);
});

test('the selection on a draft unfolds Drafts; elsewhere or none unfolds nothing', () => {
    /* Given */
    const lanes = pageLanes(mergeManagerState([landedPr(1, 30, 'switchboard', HEAD)], new Map()));
    const groups = statusGroups(lanes, [draft(9)]);

    /* When */
    const onDraft = foldedGroupOf(groups, `${REPO}#9`);

    /* Then */
    assert.equal(onDraft, 'drafts');
    assert.equal(foldedGroupOf(groups, lanes[0]!.rows[0]!.key), null);
    assert.equal(foldedGroupOf(groups, null), null);
});

test('a Needs you reason leaves out the "Needs you:" the section already says', () => {
    /* Given */
    const said = 'Needs you: the fix errand asked "Keep it?"';
    const plain = 'Changes asked by @bo';

    /* When */
    const reasons = [needsYouReason(said), needsYouReason(plain)];

    /* Then */
    assert.deepEqual(reasons, ['The fix errand asked "Keep it?"', 'Changes asked by @bo']);
});
