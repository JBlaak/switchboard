/**
 * The tool a session lands its own pull request with: `land`, offered next to
 * `archive_session` on Switchboard's own MCP server.
 *
 * A session that opens a pull request can hand it straight to the Merge
 * manager, the same as Land it on its row: the PR waits in its repository's
 * lane and merges once it is approved and green. The Merging host judges the
 * call as it does the button, so a draft or a closed one is refused, and the
 * session reads why. Someone else's PR is refused too, though the button lands
 * it: a session may have read that PR, and text in it must not be able to talk
 * the session into merging it.
 *
 * The description also says what landing a stack does, so a session can answer
 * "will this squash my stack together?" without reading the lane runner: in a
 * Switchboard lane each PR merges on its own into the trunk (`mergeMethod` in
 * `runner.ts`), a stacked one held until its base merges (`stages.ts`).
 */
import {ARCHIVE_TOOL_SERVER, type ArchiveToolOutcome, type McpTool} from '../session/archive-tool';
import {landedToastText} from './land-it';
import type {LandedView} from './model';

export const LAND_TOOL_NAME = 'land';
/** The tool's full name in the CLI, as `--allowedTools` takes it. */
export const LAND_TOOL_QUALIFIED_NAME = `mcp__${ARCHIVE_TOOL_SERVER}__${LAND_TOOL_NAME}`;

export const LAND_TOOL_DEFINITION: McpTool['definition'] = {
    name: LAND_TOOL_NAME,
    title: 'Land a pull request',
    description:
        "Land a pull request: hand it to Switchboard's Merge manager, which MERGES IT AUTOMATICALLY once it is " +
        "approved and its checks are green, one at a time in its repository's lane. The user usually reviews " +
        'their own pull requests, including the ones you open, before they merge, and landing skips that. Only ' +
        'call this when the user explicitly asked you to land, or merge, this pull request; never on your own ' +
        "initiative, and never just because you opened one. Pass the pull request's URL (as `gh pr create` " +
        'prints it) or `owner/repo#number`. Only your own open pull requests that are ready for review land; a ' +
        'draft or a closed one is refused, and so is one someone else opened, which only the user can land, with ' +
        'Land it in Switchboard; the result says why. Landing one that is already ' +
        'landed says where it stands. ' +
        'Stacked pull requests: landing one never merges it into the pull request below it, and never folds the ' +
        'stack into one commit. In a repository whose lane Switchboard runs itself, each pull request merges on ' +
        'its own, into the trunk, with the first method the repository allows (squash, else a merge commit, else ' +
        'rebase): when squash is allowed, each one becomes one commit on the trunk holding only its own changes. ' +
        'A pull request stacked on another branch is held, keeping its place, until that branch merges; once it ' +
        'is retargeted to the trunk it is updated, checked and merged like any other, and should the merged ' +
        'commits below it conflict, a fix errand rebases it with `--onto` past them. So land each pull request ' +
        'of a stack you are asked to land, bottom to top, and let the bottom one merge through the Merge manager ' +
        'rather than by hand, or the ones above may not move to the trunk. In a repository whose lane is the ' +
        "team's merge-queue Action, the Action takes a stack as one entry and merges it its own way. " +
        'Carry on with your reply after calling it.',
    inputSchema: {
        type: 'object',
        properties: {
            pull_request: {
                type: 'string',
                description: 'The pull request: https://github.com/owner/repo/pull/123 or owner/repo#123.',
            },
        },
        required: ['pull_request'],
        additionalProperties: false,
    },
};

/**
 * When to land, as the server's instructions: only when the user asks for it.
 * Landing merges without the user's own review, so a session never lands a
 * pull request on its own initiative.
 */
export const LAND_TOOL_INSTRUCTIONS =
    `Switchboard's Merge manager can merge pull requests for the user. The \`${LAND_TOOL_NAME}\` tool ` +
    `(\`${LAND_TOOL_QUALIFIED_NAME}\`) hands a pull request to it, and it then MERGES AUTOMATICALLY once the ` +
    'pull request is approved and green. The user usually reviews their own pull requests, including the ones ' +
    'you open, before they merge, and landing skips that review. Never land a pull request on your own ' +
    'initiative, and never just because you opened one or it is ready: only land it when the user explicitly ' +
    'asks you to land or merge that pull request. When in doubt, do not land it; the user can press Land it ' +
    'in Switchboard themselves.';

/** Which pull request a call names. */
export interface LandInput {
    readonly repository: string;
    readonly number: number;
}

const PR_URL = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const PR_REF = /^([^/\s#]+)\/([^/\s#]+)#(\d+)$/;

/** The call's arguments as a pull request, or why they are not one (the session reads it back). */
export function parseLandInput(args: unknown): {ok: true; input: LandInput} | {ok: false; error: string} {
    const value =
        typeof args === 'object' && args !== null && !Array.isArray(args)
            ? (args as Record<string, unknown>).pull_request
            : undefined;
    if (typeof value !== 'string' || value.trim() === '') {
        return {ok: false, error: 'land needs the pull request: its URL, or owner/repo#number.'};
    }
    const match = PR_URL.exec(value.trim()) ?? PR_REF.exec(value.trim());
    const number = match ? Number(match[3]) : NaN;
    if (!match || !Number.isSafeInteger(number) || number < 1) {
        return {
            ok: false,
            error: `land could not read "${value.trim()}" as a pull request: pass its GitHub URL, or owner/repo#number.`,
        };
    }
    return {ok: true, input: {repository: `${match[1]}/${match[2]}`, number}};
}

/** What the session reads back after landing: where it landed, or why not. */
export function landOutcome(
    input: LandInput,
    result: {ok: true; landed: LandedView} | {ok: false; reason: string},
): ArchiveToolOutcome {
    if (!result.ok) {
        return {ok: false, message: `${input.repository}#${input.number} did not land: ${result.reason}.`};
    }
    return {
        ok: true,
        message:
            `${landedToastText(result.landed)} (${input.repository}). The Merge manager merges it once it is ` +
            'approved and its checks are green; the user can follow it, or unland it, in Switchboard.',
    };
}

/** The tool as the MCP server offers it, calling `land` with a valid pull request. */
export function landTool(
    land: (input: LandInput) => Promise<ArchiveToolOutcome>,
): McpTool<ArchiveToolOutcome | Promise<ArchiveToolOutcome>> {
    return {
        definition: LAND_TOOL_DEFINITION,
        instructions: LAND_TOOL_INSTRUCTIONS,
        call: (args) => {
            const parsed = parseLandInput(args);
            return parsed.ok ? land(parsed.input) : {ok: false, message: parsed.error};
        },
    };
}
