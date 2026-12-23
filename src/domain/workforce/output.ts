/**
 * What a worker made, as the board heads it: "Reply as sent · Slack,
 * #release". The draft on a note is exactly what Yes sends and stays on the
 * note afterwards, so the same words serve before the yes and after it.
 */
import {asReplyDraft} from './correspondent';
import {isStoryNote, storyWhere} from './review-story';
import {isReviewDraft} from './reviewer';
import {isRunnerProposal} from './runner';
import {secretaryDraft} from './secretary';
import type {Note} from './notes';

export interface OutputHeading {
    readonly what: string;
    readonly where: string | null;
}

/** The heading over a note's output; null when its detail line already says all there is. */
export function outputHeading(note: Note): OutputHeading | null {
    const {draft} = note;
    if (note.worker === 'correspondent') {
        const reply = asReplyDraft(draft);
        if (!reply) return null;
        return {what: ended('Reply', note), where: `${reply.service === 'slack' ? 'Slack' : 'Gmail'}, ${reply.where}`};
    }
    if (note.worker === 'secretary') {
        const parsed = secretaryDraft(draft);
        if (!parsed) return null;
        return parsed.kind === 'prep'
            ? {what: 'Prep note', where: 'Only for you'}
            : {what: ended('Answer', note), where: 'Google Calendar'};
    }
    if (note.worker === 'runner') {
        return isRunnerProposal(draft) && draft.plan.length > 0
            ? {what: 'The plan', where: lastPart(draft.projectPath)}
            : null;
    }
    if (isStoryNote(draft)) return draft.story ? {what: 'What it does', where: storyWhere(draft)} : null;
    if (note.worker === 'reviewer' && isReviewDraft(draft)) {
        return {what: ended('Review', note), where: `${draft.repository}#${draft.number}`};
    }
    return null;
}

/** "Reply" while it waits, "Reply as sent" after a yes, "Reply, not sent" when it was put away. */
function ended(what: string, note: Pick<Note, 'state' | 'outcome'>): string {
    if (note.state !== 'done') return what;
    return note.outcome === 'sent' ? `${what} as sent` : `${what}, not sent`;
}

function lastPart(path: string): string | null {
    return path.split('/').filter(Boolean).pop() ?? null;
}
