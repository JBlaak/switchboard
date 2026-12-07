/**
 * The Bash calls each local session has running, from its Bash hooks, for the
 * Touch ID panel's "why" (`domain/onepassword/bash-calls.ts`). The hooks are
 * answered at once: nothing waits on this.
 */
import {
    BashCalls,
    lastSentenceInTranscript,
    type BashCall,
    type BashHookEvent,
} from '../../domain/onepassword/bash-calls';
import type {SessionRegistry} from '../model/session-registry';
import type {TranscriptTail} from '../ports/transcript-tail';

/** Enough of a transcript's end for the text Claude wrote before the call. */
const SENTENCE_TAIL_BYTES = 128 * 1024;

export interface BashCallLogDeps {
    registry: Pick<SessionRegistry, 'find'>;
    /** Where Claude's last sentence is read from, for a call without a description. */
    transcripts?: TranscriptTail;
}

export class BashCallLog {
    private readonly bySession = new Map<string, BashCalls>();

    constructor(private readonly deps: BashCallLogDeps) {}

    /** A Bash hook from the session launched as `launchId`. */
    public hear(launchId: string, event: BashHookEvent): void {
        const calls = this.callsOf(launchId);
        if (!calls) return;
        if (event.event !== 'PreToolUse') {
            calls.ended(event);
            return;
        }
        const sentence =
            event.description === undefined &&
            event.agent === undefined &&
            event.transcriptPath &&
            this.deps.transcripts
                ? this.sentence(event.transcriptPath)
                : undefined;
        calls.started(event, sentence);
    }

    /** A prompt went in or a turn ended: the session's foreground calls are over. */
    public turnMoved(launchId: string): void {
        this.callsOf(launchId)?.turnMoved();
    }

    public agentStopped(launchId: string, agent: string): void {
        this.callsOf(launchId)?.agentStopped(agent);
    }

    /** The call the session (by its registry key) has running that probably runs `processCommand`. */
    public running(sessionKey: string, processCommand: string): BashCall | undefined {
        return this.bySession.get(sessionKey)?.running(processCommand);
    }

    private callsOf(launchId: string): BashCalls | null {
        const found = this.deps.registry.find(launchId);
        if (!found) return null;
        let calls = this.bySession.get(found.key);
        if (!calls) {
            this.prune();
            calls = new BashCalls();
            this.bySession.set(found.key, calls);
        }
        return calls;
    }

    /** Sessions that have gone take their calls with them. */
    private prune(): void {
        for (const key of [...this.bySession.keys()]) {
            if (!this.deps.registry.find(key)) this.bySession.delete(key);
        }
    }

    private sentence(transcriptPath: string): string | undefined {
        const tail = this.deps.transcripts?.read(transcriptPath, SENTENCE_TAIL_BYTES);
        return tail ? lastSentenceInTranscript(tail.split('\n')) : undefined;
    }
}
