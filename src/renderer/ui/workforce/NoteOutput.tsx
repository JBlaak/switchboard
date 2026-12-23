/**
 * What a worker made for a note, in full: the board shows it before the yes
 * and, under Done today, after it, from the same stored draft. Under it what
 * it was made from (the thread, the event), what you asked to change, and
 * what the hires said to each other, folded.
 */
import {outputHeading} from '../../../domain/workforce/output';
import {jobSpec} from '../../../domain/workforce/catalogue';
import {asReplyDraft} from '../../../domain/workforce/correspondent';
import {huddleMembers, namesOf} from '../../../domain/workforce/huddle';
import {isReviewDraft} from '../../../domain/workforce/reviewer';
import {isRunnerProposal} from '../../../domain/workforce/runner';
import {isStoryNote, storyBrief} from '../../../domain/workforce/review-story';
import {secretaryDraft, whenLine} from '../../../domain/workforce/secretary';
import {InlineMarkdown} from '../grill/Markdown';
import {ReviewDraftPreview} from './ReviewDraftPreview';
import {SecretaryDraft} from './SecretaryDraft';
import type {JSX, ReactNode} from 'react';
import type {NewJob} from '../../../domain/workforce/catalogue';
import type {Note} from '../../../domain/workforce/notes';
import type {StoryNote} from '../../../domain/workforce/review-story';

export function NoteOutput({note}: {note: Note}): JSX.Element {
    const heading = outputHeading(note);
    return (
        <>
            {heading && (
                <Output what={heading.what} where={heading.where}>
                    <Draft note={note} />
                </Output>
            )}
            <MadeFrom note={note} />
            {note.changes.length > 0 && (
                <details className="wb-fold">
                    <summary>What you asked to change</summary>
                    <ul>
                        {note.changes.map((change) => (
                            <li key={change.at}>
                                <span>{change.instruction}</span>
                            </li>
                        ))}
                    </ul>
                </details>
            )}
            {note.huddle && <TalkedThrough note={note} />}
        </>
    );
}

/** The framed text itself, under what it is and where it goes. */
export function Output({
    what,
    where = null,
    children,
}: {
    what: string;
    where?: string | null;
    children: ReactNode;
}): JSX.Element {
    return (
        <section className="wb-output" aria-label={what}>
            <header>
                <h3>{what}</h3>
                {where && <span>{where}</span>}
            </header>
            <div className="wb-output-body">{children}</div>
        </section>
    );
}

function Draft({note}: {note: Note}): JSX.Element | null {
    const {draft} = note;
    if (isStoryNote(draft)) return <Story story={draft} />;
    if (isReviewDraft(draft)) return <ReviewDraftPreview draft={draft} />;
    if (note.worker === 'secretary') return <SecretaryDraft draft={draft} />;
    if (isRunnerProposal(draft)) {
        return (
            <ol className="wb-note-plan" aria-label="The plan">
                {draft.plan.map((step, i) => (
                    <li key={i}>{step}</li>
                ))}
            </ol>
        );
    }
    const reply = asReplyDraft(draft);
    // Word for word as Yes sends it (#576).
    return reply ? (
        <blockquote className="wb-note-reply" aria-label="Reply">
            {reply.text}
        </blockquote>
    ) : null;
}

/** A story in short: what the PR does, what only you can decide, and what may be wrong; its page has the rest. */
function Story({story}: {story: StoryNote}): JSX.Element {
    const decisions = story.story?.decisions ?? [];
    const findings = story.story?.findings ?? [];
    return (
        <>
            <p>
                <InlineMarkdown text={storyBrief(story)} />
            </p>
            {decisions.length > 0 && (
                <>
                    <h4>For you to decide</h4>
                    <ul>
                        {decisions.map((decision) => (
                            <li key={decision.id}>
                                <InlineMarkdown text={decision.question} />
                            </li>
                        ))}
                    </ul>
                </>
            )}
            {findings.length > 0 && (
                <>
                    <h4>Possible bugs</h4>
                    <ul>
                        {findings.map((finding) => (
                            <li key={finding.id}>
                                <InlineMarkdown text={finding.claim} />
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </>
    );
}

/** What the draft was made from, when the note keeps it: the thread a reply answers, the event. */
function MadeFrom({note}: {note: Note}): JSX.Element | null {
    const reply = note.worker === 'correspondent' ? asReplyDraft(note.draft) : null;
    if (reply && reply.messages.length > 0) {
        const count = reply.messages.length;
        return (
            <details className="wb-fold" open={note.state === 'for-you'}>
                <summary>The thread, {count === 1 ? '1 message' : `${count} messages`}</summary>
                <ol>
                    {reply.messages.map((message, i) => (
                        <li key={i}>
                            <b>{[message.from, sentAt(message.at)].filter(Boolean).join(', ')}</b>
                            <span>{message.text}</span>
                        </li>
                    ))}
                </ol>
            </details>
        );
    }
    const event = note.worker === 'secretary' ? secretaryDraft(note.draft)?.event : null;
    if (!event) return null;
    return (
        <details className="wb-fold" open={note.state === 'for-you'}>
            <summary>The event</summary>
            <ul>
                <li>
                    <b>{event.title}</b>
                    <span>{whenLine(event)}</span>
                    {event.organizer && <span>From {event.organizer}</span>}
                    {event.conflicts.map((conflict, i) => (
                        <span key={i}>Overlaps {conflict.title}</span>
                    ))}
                </li>
            </ul>
        </details>
    );
}

/** A message's time as her look gave it: "Tue 09:12"; nothing when it cannot be read. */
function sentAt(at: string): string | null {
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleString('en-GB', {weekday: 'short', hour: '2-digit', minute: '2-digit'});
}

/** The talk between hires that led to the note: who was in it, and on a click what they said. */
function TalkedThrough({note}: {note: Note}): JSX.Element {
    const lines = note.huddle ?? [];
    const others = huddleMembers({lead: note.worker as NewJob, lines}).filter((job) => job !== note.worker);
    return (
        <details className="wb-fold wb-note-talk">
            <summary>Talked it through with {namesOf(others)}</summary>
            <ol>
                {lines.map((line, i) => (
                    <li key={i}>
                        <b>
                            {jobSpec(line.from).name} to {jobSpec(line.to).name}
                        </b>
                        <span>{line.text}</span>
                    </li>
                ))}
            </ol>
        </details>
    );
}
