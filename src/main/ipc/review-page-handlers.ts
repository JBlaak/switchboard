/**
 * The review page (`ReviewPageApi`): one PR's story and what the user does
 * with it. `reviewPost` is the only way in that can approve a pull request.
 */
import {INVOKE} from '../../ipc/channels';
import {readAnchor, readRaise} from '../../domain/workforce/review-actions';
import type {Container} from '../composition-root';
import type {IpcRegistrar} from './support/registrar';
import type {Raise, ReviewVerdictChoice} from '../../domain/workforce/review-page';
import type {Anchor} from '../../domain/workforce/review-story';

export function registerReviewPageHandlers(ipc: IpcRegistrar, app: Pick<Container, 'reviewPages'>): void {
    const pages = app.reviewPages;
    ipc.handle(INVOKE.reviewPage, (noteId: unknown) => pages.reviewPage(asNote(noteId)));
    ipc.handle(INVOKE.reviewFileText, (noteId: unknown, path: unknown) =>
        pages.reviewFileText(asNote(noteId), asText(path, 'path')),
    );
    ipc.handle(INVOKE.reviewScreenshot, (noteId: unknown, name: unknown) =>
        pages.reviewScreenshot(asNote(noteId), asText(name, 'screenshot')),
    );
    ipc.handle(INVOKE.reviewAgree, (noteId: unknown, id: unknown, agreed: unknown) =>
        pages.reviewAgree(asNote(noteId), asText(id, 'question'), asFlag(agreed, 'agreed')),
    );
    ipc.handle(INVOKE.reviewRaise, (noteId: unknown, raise: unknown) =>
        pages.reviewRaise(asNote(noteId), asRaise(raise)),
    );
    ipc.handle(INVOKE.reviewUnraise, (noteId: unknown, raiseId: unknown) =>
        pages.reviewUnraise(asNote(noteId), asText(raiseId, 'raise')),
    );
    ipc.handle(INVOKE.reviewExplain, (noteId: unknown, question: unknown, anchor: unknown) =>
        pages.reviewExplain(asNote(noteId), typeof question === 'string' ? question : '', asAnchor(anchor)),
    );
    ipc.handle(INVOKE.reviewSendToSession, (noteId: unknown, headSha: unknown, extra: unknown) =>
        pages.reviewSendToSession(asNote(noteId), asText(headSha, 'head'), typeof extra === 'string' ? extra : ''),
    );
    ipc.handle(INVOKE.reviewFix, (noteId: unknown, headSha: unknown, instructions: unknown) =>
        pages.reviewFix(asNote(noteId), asText(headSha, 'head'), asText(instructions, 'set of instructions')),
    );
    ipc.handle(INVOKE.reviewLand, (noteId: unknown, headSha: unknown) =>
        pages.reviewLand(asNote(noteId), asText(headSha, 'head')),
    );
    ipc.handle(INVOKE.reviewPost, (noteId: unknown, headSha: unknown, verdict: unknown, body: unknown) =>
        pages.reviewPost(
            asNote(noteId),
            asText(headSha, 'head'),
            asVerdict(verdict),
            typeof body === 'string' ? body : '',
        ),
    );
    ipc.handle(INVOKE.reviewPostArrived, (noteId: unknown, arrived: unknown) =>
        pages.reviewPostArrived(asNote(noteId), asFlag(arrived, 'arrived')),
    );
    ipc.handle(INVOKE.reviewPrepare, (noteId: unknown, deep: unknown) =>
        pages.reviewPrepare(asNote(noteId), deep === true),
    );
    ipc.handle(INVOKE.reviewPrepareEnded, (noteId: unknown) => pages.reviewPrepareEnded(asNote(noteId)));
}

function asNote(value: unknown): string {
    return asText(value, 'note');
}

function asText(value: unknown, what: string): string {
    if (typeof value !== 'string' || !value) throw new Error(`a ${what} is a non-empty string`);
    return value;
}

/** Never guessed: a wrong `arrived` would post a review twice. */
function asFlag(value: unknown, what: string): boolean {
    if (typeof value !== 'boolean') throw new Error(`${what} is true or false`);
    return value;
}

/** Never defaulted: the user picks the verdict, Approve most of all. */
function asVerdict(value: unknown): ReviewVerdictChoice {
    if (value !== 'COMMENT' && value !== 'REQUEST_CHANGES' && value !== 'APPROVE') {
        throw new Error('a verdict is COMMENT, REQUEST_CHANGES or APPROVE');
    }
    return value;
}

function asRaise(value: unknown): Raise {
    const raise = readRaise(value);
    if (!raise) throw new Error('a raise has an id, a text, a commit and lines of a file or none');
    return raise;
}

function asAnchor(value: unknown): Anchor | null {
    if (value === null || value === undefined) return null;
    const anchor = readAnchor(value);
    if (!anchor) throw new Error('an anchor is lines of a file in the repository');
    return anchor;
}
