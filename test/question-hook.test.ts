import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    NOTICE_HOOK_TIMEOUT_SECONDS,
    parseQuestionHookInput,
    questionHookResponse,
    questionHookSettings,
    QUESTION_HOOK_STATUS,
    QUESTION_HOOK_TIMEOUT_SECONDS,
    QUESTION_HOOK_TOKEN_HEADER,
    splitQuestion,
} from '../src/domain/questions/question';

function body(over: Record<string, unknown> = {}, input: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        hook_event_name: 'PreToolUse',
        tool_name: 'AskUserQuestion',
        tool_use_id: 'toolu_1',
        tool_input: {
            questions: [
                {
                    question: 'Which timeout?',
                    header: 'Timeout',
                    options: [
                        {label: 'Short', description: '30s'},
                        {label: 'Long (Recommended)', description: '5m'},
                    ],
                    multiSelect: false,
                },
            ],
            ...input,
        },
        ...over,
    };
}

test('a well-formed AskUserQuestion call parses, keeping the tool input as received', () => {
    /* Given */
    const raw = body();

    /* When */
    const parsed = parseQuestionHookInput(raw);

    /* Then */
    assert.ok(parsed);
    assert.equal(parsed.toolUseId, 'toolu_1');
    assert.equal(parsed.toolInput, raw.tool_input);
    assert.deepEqual(parsed.questions, [
        {
            question: 'Which timeout?',
            header: 'Timeout',
            options: [
                {label: 'Short', description: '30s'},
                {label: 'Long (Recommended)', description: '5m'},
            ],
            multiSelect: false,
        },
    ]);
});

test('missing header, description and multiSelect get defaults; a preview is kept', () => {
    /* Given */
    const raw = body(
        {},
        {
            questions: [{question: 'Q?', options: [{label: 'A', preview: '<b>A</b>'}, {label: 'B'}]}],
        },
    );

    /* When */
    const parsed = parseQuestionHookInput(raw);

    /* Then */
    assert.ok(parsed);
    assert.deepEqual(parsed.questions[0], {
        question: 'Q?',
        header: '',
        options: [
            {label: 'A', description: '', preview: '<b>A</b>'},
            {label: 'B', description: ''},
        ],
        multiSelect: false,
    });
});

test('only a literal true makes a question multiple-choice', () => {
    /* Given */
    const parse = (multiSelect: unknown) =>
        parseQuestionHookInput(
            body(
                {},
                {
                    questions: [{question: 'Q?', options: [{label: 'A'}, {label: 'B'}], multiSelect}],
                },
            ),
        )?.questions[0].multiSelect;
    const cases: Array<[unknown, boolean]> = [
        [true, true],
        ['true', false],
        [1, false],
    ];

    for (const [multiSelect, expected] of cases) {
        /* When */
        const parsed = parse(multiSelect);

        /* Then */
        assert.equal(parsed, expected);
    }
});

test('a missing tool_use_id becomes empty rather than rejecting the call', () => {
    /* When */
    const parsed = parseQuestionHookInput(body({tool_use_id: undefined}));

    /* Then */
    assert.equal(parsed?.toolUseId, '');
});

test('anything that is not an object is rejected', () => {
    /* Given */
    const raws: unknown[] = [null, 'x', [], 42];

    for (const raw of raws) {
        /* When */
        const parsed = parseQuestionHookInput(raw);

        /* Then */
        assert.equal(parsed, null);
    }
});

test('anything other than an AskUserQuestion PreToolUse call is rejected', () => {
    /* Given */
    const raws = [
        body({hook_event_name: 'PostToolUse'}),
        body({tool_name: 'Bash'}),
        body({tool_input: 'nope'}),
        body({tool_input: {}}),
    ];

    for (const raw of raws) {
        /* When */
        const parsed = parseQuestionHookInput(raw);

        /* Then */
        assert.equal(parsed, null);
    }
});

test('a set with no questions, or any malformed question, is rejected', () => {
    /* Given */
    const withQuestions = (questions: unknown) => parseQuestionHookInput(body({}, {questions}));
    const ok = {question: 'Q?', options: [{label: 'A'}, {label: 'B'}]};
    const cases: Array<[unknown, string]> = [
        [[], 'no questions'],
        [[ok, {...ok, question: '  '}], 'a blank question'],
        [[{...ok, question: 7}], 'a non-string question'],
        [[{...ok, options: 'A,B'}], 'options not a list'],
        [[{...ok, options: [{label: 'A'}]}], 'fewer than two options'],
        [[{...ok, options: [{label: 'A'}, {label: ' '}]}], 'a blank option label'],
        [[{...ok, options: [{label: 'A'}, 'B']}], 'an option that is not an object'],
        [['Q?'], 'a question that is not an object'],
    ];

    for (const [questions, message] of cases) {
        /* When */
        const parsed = withQuestions(questions);

        /* Then */
        assert.equal(parsed, null, message);
    }
});

test('the response allows the call and echoes the tool input with the answers added', () => {
    /* Given */
    const toolInput = {questions: [{question: 'Q?'}], extra: 1};

    /* When */
    const response = questionHookResponse(toolInput, {'Q?': 'A'});

    /* Then */
    assert.deepEqual(response, {
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'allow',
            permissionDecisionReason: 'Answered in Switchboard',
            updatedInput: {questions: [{question: 'Q?'}], extra: 1, answers: {'Q?': 'A'}},
        },
    });
});

test('the response does not mutate the tool input', () => {
    /* Given */
    const toolInput = {questions: [{question: 'Q?'}], extra: 1};

    /* When */
    questionHookResponse(toolInput, {'Q?': 'A'});

    /* Then */
    assert.deepEqual(toolInput, {questions: [{question: 'Q?'}], extra: 1}, 'the input is not mutated');
});

test('a question with a blank line splits into the question and its detail', () => {
    /* Given */
    const raw = body(
        {},
        {
            questions: [
                {
                    question: 'Which timeout?\n\nThe hook waits 600 s.\nThe CLI asks in the terminal after.',
                    header: 'Timeout',
                    options: [{label: 'Short'}, {label: 'Long'}],
                },
            ],
        },
    );

    /* When */
    const asked = parseQuestionHookInput(raw);

    /* Then */
    assert.equal(asked?.questions[0].question, 'Which timeout?');
    assert.equal(asked?.questions[0].detail, 'The hook waits 600 s.\nThe CLI asks in the terminal after.');
});

test('a question without a blank line has no detail', () => {
    /* When */
    const asked = parseQuestionHookInput(body());

    /* Then */
    assert.equal(asked?.questions[0].question, 'Which timeout?');
    assert.equal('detail' in (asked?.questions[0] ?? {}), false);
});

test('a question stays whole when one side of the blank line is empty', () => {
    /* When */
    const leading = splitQuestion('\n\nWhich timeout?');
    const trailing = splitQuestion('Which timeout?\n \n');

    /* Then */
    assert.deepEqual(leading, {question: '\n\nWhich timeout?'});
    assert.deepEqual(trailing, {question: 'Which timeout?\n \n'});
});

test('the split is at the first blank line; later ones stay in the detail', () => {
    /* When */
    const split = splitQuestion('Which one?\n\nFirst part.\n\nSecond part.');

    /* Then */
    assert.deepEqual(split, {question: 'Which one?', detail: 'First part.\n\nSecond part.'});
});

test('an answer to a split question goes back under the full text the CLI asked', () => {
    /* Given */
    const full = 'Which timeout?\n\nThe hook waits 600 s.';
    const toolInput = {
        questions: [
            {question: full, header: 'T', options: []},
            {question: 'Plain?', options: []},
        ],
    };

    /* When */
    const response = questionHookResponse(toolInput, {'Which timeout?': 'Short', 'Plain?': 'Yes', Other: 'x'});

    /* Then */
    const {updatedInput} = (response as {hookSpecificOutput: {updatedInput: {answers: Record<string, string>}}})
        .hookSpecificOutput;
    assert.deepEqual(updatedInput.answers, {[full]: 'Short', 'Plain?': 'Yes', Other: 'x'});
});

test('the settings install the held AskUserQuestion hook and the quick notices', () => {
    /* When */
    const settings = JSON.parse(
        questionHookSettings(
            {
                ask: 'http://127.0.0.1:4321/ask/s1',
                stop: 'http://127.0.0.1:4321/stop/s1',
                prompt: 'http://127.0.0.1:4321/prompt/s1',
                subagent: 'http://127.0.0.1:4321/subagent/s1',
            },
            's3cret',
        ),
    );

    /* Then */
    const headers = {[QUESTION_HOOK_TOKEN_HEADER]: 's3cret'};
    assert.deepEqual(settings, {
        hooks: {
            PreToolUse: [
                {
                    matcher: 'AskUserQuestion',
                    hooks: [
                        {
                            type: 'http',
                            url: 'http://127.0.0.1:4321/ask/s1',
                            headers,
                            statusMessage: QUESTION_HOOK_STATUS,
                            timeout: QUESTION_HOOK_TIMEOUT_SECONDS,
                        },
                    ],
                },
            ],
            Stop: [
                {
                    hooks: [
                        {
                            type: 'http',
                            url: 'http://127.0.0.1:4321/stop/s1',
                            headers,
                            timeout: NOTICE_HOOK_TIMEOUT_SECONDS,
                        },
                    ],
                },
            ],
            UserPromptSubmit: [
                {
                    hooks: [
                        {
                            type: 'http',
                            url: 'http://127.0.0.1:4321/prompt/s1',
                            headers,
                            timeout: NOTICE_HOOK_TIMEOUT_SECONDS,
                        },
                    ],
                },
            ],
            SubagentStart: [
                {
                    hooks: [
                        {
                            type: 'http',
                            url: 'http://127.0.0.1:4321/subagent/s1',
                            headers,
                            timeout: NOTICE_HOOK_TIMEOUT_SECONDS,
                        },
                    ],
                },
            ],
            SubagentStop: [
                {
                    hooks: [
                        {
                            type: 'http',
                            url: 'http://127.0.0.1:4321/subagent/s1',
                            headers,
                            timeout: NOTICE_HOOK_TIMEOUT_SECONDS,
                        },
                    ],
                },
            ],
        },
    });
});
