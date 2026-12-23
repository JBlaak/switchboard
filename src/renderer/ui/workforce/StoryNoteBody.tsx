/**
 * A review story's note on the board: what it asks ("Land it?", "Approve?"),
 * of which PR, one sentence of it and its counts. Open goes to its page; the
 * user's own PR can be landed from here, after one question when decisions
 * are still open. A PR she did not prepare offers Prepare it.
 */
import {storyAsk, storyBrief, storyCounts, storyWhere} from '../../../domain/workforce/review-story';
import {openDecisions} from '../../../domain/workforce/review-page';
import {canPrepare} from '../../../domain/workforce/review-view';
import {actFor} from '../../state/review-slice';
import {useStore} from '../use-store';
import {InlineMarkdown} from '../grill/Markdown';
import {Question} from '../review/ReviewBar';
import type {JSX} from 'react';
import type {Note} from '../../../domain/workforce/notes';
import type {StoryNote} from '../../../domain/workforce/review-story';

export interface StoryNoteActions {
    openReview(noteId: string): void;
    /** Land it; asks first (`landQuestion`) unless the user already said yes to that. */
    land(noteId: string, sure: boolean): void;
    keepOff(noteId: string): void;
    prepare(noteId: string): void;
    dismiss(noteId: string): void;
}

export function StoryNoteBody({
    note,
    story,
    question,
    busy,
    actions,
}: {
    note: Note;
    story: StoryNote;
    /** "2 decisions still open. Land anyway?" */
    question: string | null;
    busy: boolean;
    actions: StoryNoteActions;
}): JSX.Element {
    const pending = useStore((state) => actFor(state.review, note.id));
    const read = useStore((state) => state.review.views[note.id]);
    const state = read?.note.headSha === story.headSha ? read.state : null;
    const counts = storyCounts(story, state ? openDecisions(story, state).length : undefined);
    const off = busy || pending !== null;
    const act = (run: () => void) => () => {
        if (!off) run();
    };
    const mayPrepare = canPrepare(story);
    return (
        <>
            <button type="button" className="wb-note-title is-link" onClick={() => actions.openReview(note.id)}>
                {storyAsk(story)}
            </button>
            <p className="wb-story-where">{storyWhere(story)}</p>
            <p className="wb-note-detail">
                <InlineMarkdown text={storyBrief(story)} />
            </p>
            {counts && <p className="wb-story-counts">{counts}</p>}
            {pending ? (
                <p className="wb-story-counts" role="status">
                    {pending.text}…
                </p>
            ) : question ? (
                <Question
                    text={question}
                    yes="Land anyway"
                    onYes={act(() => actions.land(note.id, true))}
                    onNo={() => actions.keepOff(note.id)}
                />
            ) : (
                <div className="wb-actions">
                    <button type="button" className="sw-btn is-primary" onClick={() => actions.openReview(note.id)}>
                        Open
                    </button>
                    {story.owner === 'own' && (
                        <button
                            type="button"
                            className="sw-btn"
                            aria-disabled={off}
                            onClick={act(() => actions.land(note.id, false))}>
                            Land it
                        </button>
                    )}
                    {mayPrepare && (
                        <button
                            type="button"
                            className="sw-btn"
                            aria-disabled={off || note.redrafting}
                            onClick={act(() => !note.redrafting && actions.prepare(note.id))}>
                            Prepare it
                        </button>
                    )}
                    <button
                        type="button"
                        className="sw-btn is-ghost"
                        aria-disabled={off}
                        onClick={act(() => actions.dismiss(note.id))}>
                        Dismiss
                    </button>
                </div>
            )}
        </>
    );
}
