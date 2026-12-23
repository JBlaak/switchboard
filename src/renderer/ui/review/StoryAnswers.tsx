/**
 * The story's answers, in order. Each is one sentence with its details behind
 * a click. Why shows the ask in the asker's own words, How does it fit the
 * module diagram, Is it right every behaviour with what proves it, and Before
 * and after the pictures.
 */
import {useEffect, useId, useState} from 'react';
import {InlineMarkdown, BlockMarkdown} from '../grill/Markdown';
import {PROOF_WORDS, QUESTION_WORDS} from '../../../domain/workforce/review-view';
import {CodeRefs} from './CodeRefs';
import {ModuleDiagramView} from './ModuleDiagramView';
import {reviewApi} from './review-api';
import type {JSX, ReactNode} from 'react';
import type {
    BeforeAfter,
    Behaviour,
    Proof,
    ReviewStory,
    StoryDetail,
    StoryNote,
} from '../../../domain/workforce/review-story';
import type {CodeOpener} from './CodeRefs';

export function StoryAnswers({
    noteId,
    note,
    story,
    code,
}: {
    noteId: string;
    note: StoryNote;
    story: ReviewStory;
    code: CodeOpener;
}): JSX.Element {
    const told = (question: string): boolean => story.answers.some((answer) => answer.question === question);
    const diagram = story.diagram && (
        <ModuleDiagramView
            diagram={story.diagram}
            current={code.current?.path ?? null}
            onOpen={(box) => code.open({path: box.anchor.path, anchor: box.anchor})}
        />
    );
    const behaviours = story.behaviours.length > 0 && <Behaviours behaviours={story.behaviours} />;
    const pictures = note.screenshots.length > 0 && <Pictures noteId={noteId} screenshots={note.screenshots} />;
    return (
        <>
            {story.answers.map((answer) => (
                <Section key={answer.question} title={QUESTION_WORDS[answer.question]}>
                    <p className="rs-answer">
                        <InlineMarkdown text={answer.answer} />
                    </p>
                    {answer.question === 'why' && answer.quote && (
                        <blockquote className="rs-quote" aria-label="The ask">
                            <BlockMarkdown className="rs-prose" text={answer.quote} />
                        </blockquote>
                    )}
                    {answer.question === 'fit' && diagram}
                    {answer.question === 'right' && behaviours}
                    {answer.question === 'before-after' && pictures}
                    <Details details={answer.details} code={code} />
                </Section>
            ))}
            {/* A quick story may leave its answers out; what it has is still shown. */}
            {!told('fit') && diagram && <Section title={QUESTION_WORDS.fit}>{diagram}</Section>}
            {!told('right') && behaviours && <Section title={QUESTION_WORDS.right}>{behaviours}</Section>}
            {!told('before-after') && pictures && <Section title={QUESTION_WORDS['before-after']}>{pictures}</Section>}
        </>
    );
}

export function Section({title, children}: {title: string; children: ReactNode}): JSX.Element {
    const id = useId();
    return (
        <section className="rs-section" aria-labelledby={id}>
            <h2 id={id}>{title}</h2>
            {children}
        </section>
    );
}

function Details({details, code}: {details: readonly StoryDetail[]; code: CodeOpener}): JSX.Element | null {
    const [open, setOpen] = useState(false);
    const id = useId();
    if (details.length === 0) return null;
    return (
        <div className="rs-details">
            <button
                type="button"
                className="rs-more"
                aria-expanded={open}
                aria-controls={id}
                onClick={() => setOpen(!open)}>
                <Chevron />
                {details.length === 1 ? '1 detail' : `${details.length} details`}
            </button>
            {open && (
                <ul id={id}>
                    {details.map((detail, i) => (
                        <li key={i}>
                            <BlockMarkdown className="rs-prose" text={detail.text} />
                            <CodeRefs anchors={detail.anchors} code={code} />
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

export function Chevron(): JSX.Element {
    return (
        <svg className="rs-chevron" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M3 1.5 L7 5 L3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
    );
}

function Behaviours({behaviours}: {behaviours: readonly Behaviour[]}): JSX.Element {
    return (
        <ul className="rs-behaviours" aria-label="Behaviours">
            {behaviours.map((behaviour, i) => (
                <li key={i} className={`is-${behaviour.proof}`}>
                    <ProofMark proof={behaviour.proof} />
                    <div>
                        <InlineMarkdown text={behaviour.text} />
                        <span className="rs-proof">
                            {PROOF_WORDS[behaviour.proof]}
                            {behaviour.test && <code>{behaviour.test}</code>}
                        </span>
                    </div>
                </li>
            ))}
        </ul>
    );
}

/** A tick, half a disc or an empty ring: told apart without their colour. */
function ProofMark({proof}: {proof: Proof}): JSX.Element {
    return (
        <svg className="rs-proof-mark" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            {proof === 'tested' && (
                <path
                    d="M5 8.2 L7.2 10.4 L11 6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                />
            )}
            {proof === 'partly' && <path d="M8 1.5 A6.5 6.5 0 0 0 8 14.5 Z" fill="currentColor" />}
        </svg>
    );
}

function Pictures({noteId, screenshots}: {noteId: string; screenshots: readonly BeforeAfter[]}): JSX.Element {
    return (
        <div className="rs-pictures">
            {screenshots.map((pair) => (
                <figure key={pair.name}>
                    <figcaption>{pair.name}</figcaption>
                    <div className="rs-pair">
                        <Picture noteId={noteId} name={pair.name} side="Before" file={pair.before} />
                        <Picture noteId={noteId} name={pair.name} side="After" file={pair.after} />
                    </div>
                </figure>
            ))}
        </div>
    );
}

/** One side; a click draws it as wide as the column. */
function Picture({
    noteId,
    name,
    side,
    file,
}: {
    noteId: string;
    name: string;
    side: 'Before' | 'After';
    file: string | null;
}): JSX.Element {
    const [src, setSrc] = useState<string | null | undefined>(undefined);
    const [large, setLarge] = useState(false);
    useEffect(() => {
        if (!file) return;
        let gone = false;
        void reviewApi()
            .reviewScreenshot(noteId, file)
            .catch(() => null)
            .then((data) => {
                if (!gone) setSrc(data?.startsWith('data:image/') ? data : null);
            });
        return () => {
            gone = true;
        };
    }, [noteId, file]);
    return (
        <div className={'rs-picture' + (large ? ' is-large' : '')}>
            <span>{side}</span>
            {file && src ? (
                <button
                    type="button"
                    aria-label={`${name}, ${side.toLowerCase()}: ${large ? 'smaller' : 'larger'}`}
                    onClick={() => setLarge(!large)}>
                    <img src={src} alt={`${name}, ${side.toLowerCase()}`} />
                </button>
            ) : (
                <div className="rs-picture-none">
                    {!file ? 'Not there' : src === undefined ? 'Loading…' : 'The picture is gone'}
                </div>
            )}
        </div>
    );
}
