/**
 * A name tag in the office (#572): a name over a short line, centred on the
 * point it hangs from. Its tone says what kind of thing it is: a worker with
 * a note up, one working, the board with notes for the user, a free desk, or
 * the break.
 */
import type {CSSProperties, JSX} from 'react';

export type TagTone = 'idle' | 'note' | 'working' | 'you' | 'off' | 'break';

export interface OfficeTagProps {
    name: string;
    line: string;
    tone: TagTone;
    style?: CSSProperties;
}

export function OfficeTag({name, line, tone, style}: OfficeTagProps): JSX.Element {
    return (
        <span className={`office-tag is-${tone}`} style={style}>
            <span className="office-tag-name">{name}</span>
            {line && <span className="office-tag-line">{line}</span>}
        </span>
    );
}
