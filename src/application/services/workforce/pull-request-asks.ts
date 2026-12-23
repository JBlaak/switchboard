/**
 * What the user asked of the sessions that wrote one of their PRs, for
 * Patricia's story: searched here in the whole transcript, so her run gets
 * the few messages the user typed and never the transcript itself.
 *
 * Only transcripts on this Mac are read; a VM's session answers nothing, and
 * the story then takes the need from the description.
 */
import {fitMessages, typedMessages} from '../../../domain/session/typed-messages';
import type {TranscriptStore} from '../../ports/transcript-store';

const CHUNK_BYTES = 2 * 1024 * 1024;
/** Longer transcripts are read up to here. */
const MOST_BYTES = 128 * 1024 * 1024;

export interface PullRequestAsksDeps {
    /** The user's own sessions that opened this PR, oldest first. */
    sessionsOf(repository: string, number: number): readonly {sessionId: string; folder: string}[];
    transcripts: Pick<TranscriptStore, 'readFrom'>;
}

export class PullRequestAsks {
    constructor(private readonly deps: PullRequestAsksDeps) {}

    /** The messages, oldest first, cut to what fits in a prompt; none when no session is known. */
    public async of(repository: string, number: number): Promise<string[]> {
        const found: string[] = [];
        for (const session of this.deps.sessionsOf(repository, number)) {
            found.push(...(await this.typedIn(session.folder, session.sessionId)));
        }
        return fitMessages(found);
    }

    private async typedIn(folder: string, sessionId: string): Promise<string[]> {
        const found: string[] = [];
        let at = 0;
        let limit = CHUNK_BYTES;
        while (at < MOST_BYTES) {
            const read = this.deps.transcripts.readFrom(folder, sessionId, at, limit);
            if (!read || !read.text) break;
            // Whole lines only: a cut one, or a character cut in two, is read again with the next chunk.
            const end = read.text.lastIndexOf('\n') + 1;
            const last = at + limit >= read.size;
            const text = last ? read.text : read.text.slice(0, end);
            if (!text) {
                limit *= 2;
                if (limit > MOST_BYTES) break;
                continue;
            }
            found.push(...typedMessages(text.split('\n')));
            if (last) break;
            at += Buffer.byteLength(text);
            limit = CHUNK_BYTES;
            // A long transcript must not hold up the window.
            await new Promise<void>((resolve) => setImmediate(resolve));
        }
        return found;
    }
}
