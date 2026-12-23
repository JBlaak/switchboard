/** A made-up review story for the review page's tests: an order sync in a Laravel app. */
import {EMPTY_REVIEW_STATE} from '../../src/domain/workforce/review-page';
import {EMPTY_WORKFORCE_VIEW} from '../../src/domain/workforce/view';
import {FIXTURE_NOW} from '../../e2e/support/fixture-home';
import type {Note} from '../../src/domain/workforce/notes';
import type {ReviewFile, ReviewPageView} from '../../src/domain/workforce/review-page';
import type {ReviewStory, StoryNote} from '../../src/domain/workforce/review-story';
import type {WorkforceView} from '../../src/domain/workforce/view';

const SYNC = 'app/Services/OrderSync.php';
const HOOK = 'app/Http/Controllers/ShopWebhookController.php';
const JOB = 'app/Jobs/SyncOrder.php';

export const SYNC_TEXT = `<?php

namespace App\\Services;

use App\\Models\\Order;
use App\\Support\\ShopClient;

final class OrderSync
{
    public function __construct(private ShopClient $shop) {}

    /** Bring one order in line with the shop. */
    public function sync(string $reference): Order
    {
        $remote = $this->shop->order($reference);

        return Order::query()->updateOrCreate(
            ['reference' => $reference],
            [
                'status' => $remote->status,
                'total' => $remote->total,
                'paid_at' => $remote->paidAt,
            ],
        );
    }
}
`;

export const STORY: ReviewStory = {
    headline: 'Orders from the web shop now arrive within a minute instead of once a night.',
    quick: null,
    answers: [
        {
            question: 'why',
            answer: 'Support kept telling customers their order did not exist yet.',
            quote: 'Customers call us an hour after ordering and we see nothing. Can orders just show up when they are placed?',
            details: [],
        },
        {
            question: 'what',
            answer: 'The shop calls a webhook on every order change, and a queued job copies that one order.',
            quote: null,
            details: [
                {
                    text: 'The webhook checks the `X-Shop-Signature` header and answers `202` before any work is done.',
                    anchors: [{path: HOOK, startLine: 14, endLine: 22}],
                },
                {
                    text: 'An order is found by its shop reference, so the same call twice changes nothing.',
                    anchors: [{path: SYNC, startLine: 17, endLine: 24}],
                },
            ],
        },
        {
            question: 'fit',
            answer: 'It adds a second way in to the sync that already existed; the nightly command stays as a safety net.',
            quote: null,
            details: [],
        },
        {
            question: 'risk',
            answer: 'A burst of webhooks could fill the queue and delay the emails that share it.',
            quote: null,
            details: [{text: 'Both use the `default` queue.', anchors: [{path: JOB, startLine: 11, endLine: 16}]}],
        },
        {question: 'right', answer: 'Three of the four behaviours have a test.', quote: null, details: []},
    ],
    behaviours: [
        {text: 'A signed call queues one sync', proof: 'tested', test: 'ShopWebhookTest::it_queues_a_sync'},
        {
            text: 'A call with a wrong signature is refused',
            proof: 'tested',
            test: 'ShopWebhookTest::it_refuses_a_wrong_signature',
        },
        {
            text: 'An order that changed twice ends up as the last change',
            proof: 'partly',
            test: 'OrderSyncTest::it_updates_an_order',
        },
        {text: 'A shop that does not answer is tried again', proof: 'not-tested', test: null},
    ],
    decisions: [
        {
            id: 'd1',
            question: 'Should the nightly sync stay?',
            why: 'It now repeats work, but it is the only thing that catches a webhook the shop never sent.',
            anchors: [{path: 'routes/console.php', startLine: 8, endLine: 8}],
        },
        {
            id: 'd2',
            question: 'Is one shared queue good enough for now?',
            why: 'A queue of its own needs a worker on the server, which is your call.',
            anchors: [{path: JOB, startLine: 11, endLine: 16}],
        },
    ],
    findings: [
        {
            id: 'f1',
            severity: 'bug',
            claim: 'Two calls for a new order at the same moment can both try to create it.',
            fix: 'Add a unique index on `orders.reference`, or lock on the reference.',
            checked: 'The migration folder has no unique index on this column, and `updateOrCreate` does not lock.',
            anchor: {path: SYNC, startLine: 17, endLine: 24},
        },
    ],
    diagram: {
        caption: 'An arrow goes to what is called.',
        boxes: [
            {
                id: 'shop',
                label: 'Web shop',
                sub: 'webhook',
                change: 'outside',
                anchor: {path: HOOK, startLine: 1, endLine: 5},
            },
            {
                id: 'nightly',
                label: 'SyncOrders',
                sub: 'command',
                change: 'same',
                anchor: {path: 'app/Console/SyncOrders.php', startLine: 1, endLine: 20},
            },
            {
                id: 'hook',
                label: 'ShopWebhookController',
                sub: null,
                change: 'new',
                anchor: {path: HOOK, startLine: 9, endLine: 24},
            },
            {id: 'job', label: 'SyncOrder', sub: 'job', change: 'new', anchor: {path: JOB, startLine: 1, endLine: 20}},
            {
                id: 'sync',
                label: 'OrderSync',
                sub: 'service',
                change: 'changed',
                anchor: {path: SYNC, startLine: 8, endLine: 26},
            },
            {
                id: 'client',
                label: 'ShopClient',
                sub: null,
                change: 'same',
                anchor: {path: 'app/Support/ShopClient.php', startLine: 1, endLine: 30},
            },
            {
                id: 'order',
                label: 'Order',
                sub: 'model',
                change: 'changed',
                anchor: {path: 'app/Models/Order.php', startLine: 1, endLine: 30},
            },
        ],
        edges: [
            {from: 'shop', to: 'hook', label: 'on every change'},
            {from: 'hook', to: 'job', label: 'queues'},
            {from: 'job', to: 'sync', label: null},
            {from: 'nightly', to: 'sync', label: 'every night'},
            {from: 'sync', to: 'client', label: 'reads'},
            {from: 'sync', to: 'order', label: 'saves'},
        ],
    },
};

export const OWN: StoryNote = {
    kind: 'story',
    owner: 'own',
    repository: 'acme/planner',
    number: 191,
    prTitle: 'Sync web shop orders by webhook',
    url: 'https://github.com/acme/planner/pull/191',
    author: 'me',
    headSha: 'a1b2c3d4e5f6',
    baseSha: '000111222333',
    checks: 'success',
    above: 2,
    worktree: null,
    story: STORY,
    notPrepared: null,
    screenshots: [],
};

export const COLLEAGUE: StoryNote = {
    ...OWN,
    owner: 'colleague',
    repository: 'acme/shop',
    number: 42,
    prTitle: 'Show the delivery date in the cart',
    url: 'https://github.com/acme/shop/pull/42',
    author: 'jane',
    headSha: 'b2c3d4e5f6a1',
    above: 0,
    story: {...STORY, headline: 'The cart says when an order arrives.', decisions: [], diagram: null},
};

export const UNPREPARED: StoryNote = {
    ...COLLEAGUE,
    repository: 'acme/planner',
    number: 188,
    prTitle: 'Upgrade the PDF library',
    author: 'sam',
    headSha: 'c3d4e5f6a1b2',
    checks: 'pending',
    story: null,
    notPrepared: {why: 'out-of-share', detail: null},
};

export const EXTERNAL: StoryNote = {
    ...UNPREPARED,
    number: 180,
    prTitle: 'Fix a typo',
    author: 'stranger',
    notPrepared: {why: 'external', detail: null},
};

export function storyNote(id: string, draft: StoryNote): Note {
    return {
        id,
        worker: 'reviewer',
        kind: 'prepared',
        title: `${draft.repository}#${draft.number}`,
        detail: '',
        draft,
        source: {key: `pr:${draft.repository}#${draft.number}`, version: draft.headSha},
        sessionId: null,
        createdAt: FIXTURE_NOW - 3_600_000,
        answeredAt: null,
        state: 'for-you',
        outcome: null,
        sentLink: null,
        reason: null,
        changes: [],
        redrafting: false,
        memoryDiff: null,
    };
}

export const FILES: readonly ReviewFile[] = [
    {
        path: HOOK,
        previousPath: null,
        status: 'added',
        additions: 26,
        deletions: 0,
        patch: null,
        changedSinceSeen: [],
    },
    {
        path: SYNC,
        previousPath: null,
        status: 'modified',
        additions: 8,
        deletions: 3,
        patch: [
            '@@ -13,9 +13,14 @@ final class OrderSync',
            '     public function sync(string $reference): Order',
            '     {',
            '         $remote = $this->shop->order($reference);',
            ' ',
            "-        $order = Order::firstWhere('reference', $reference) ?? new Order();",
            "-        $order->fill(['status' => $remote->status])->save();",
            '-        return $order;',
            '+        return Order::query()->updateOrCreate(',
            "+            ['reference' => $reference],",
            '+            [',
            "+                'status' => $remote->status,",
            "+                'total' => $remote->total,",
            "+                'paid_at' => $remote->paidAt,",
            '+            ],',
            '+        );',
            '     }',
            ' }',
        ].join('\n'),
        changedSinceSeen: [13],
    },
];

export function pageView(noteId: string, note: StoryNote, extra: Partial<ReviewPageView> = {}): ReviewPageView {
    return {noteId, note, state: EMPTY_REVIEW_STATE, files: FILES, newerHead: null, issues: [], ...extra};
}

export const NOTES = [
    storyNote('own', OWN),
    storyNote('colleague', COLLEAGUE),
    storyNote('unprepared', UNPREPARED),
    storyNote('external', EXTERNAL),
];

export const REVIEW_WORKFORCE: WorkforceView = {
    ...EMPTY_WORKFORCE_VIEW,
    workers: [
        {
            job: 'reviewer',
            name: 'Patricia',
            title: 'Reviewer',
            manager: false,
            status: '4 notes for you',
            share: {kind: 'percent', percent: 5},
            used: {kind: 'percent', percent: 2},
            outOfShare: null,
            outOfShareUntil: null,
        },
    ],
    forYou: NOTES,
    officeShown: true,
    notesCount: NOTES.length,
    reviewHeld: 'Not ready yet: 2 CI running · 1 draft',
};
