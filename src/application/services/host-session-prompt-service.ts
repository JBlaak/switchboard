/**
 * Keeping the user's session prompt (Settings → Sessions) on each VM host.
 *
 * A session the Mac opens on a VM carries the prompt in its options. What the
 * VM starts by itself — a scheduled run, a fix errand while it is the Merging
 * host — has no Mac to ask, so the agent keeps a copy in its host settings.
 * It is sent on every connect and whenever the setting is saved, and only when
 * it differs from what the host has. A host that is away gets it when it
 * connects again.
 */
import type {AgentClient} from './agent-client/agent-client';
import type {AgentConnection} from './agent-client/agent-connection';
import type {Logger} from '../ports/logger';

/** The part of a host's link this needs. */
type PromptConnection = Pick<AgentConnection, 'settings' | 'setHostSettings'>;

export interface HostSessionPromptDeps {
    agents: Pick<AgentClient, 'onConnected' | 'onDisconnected'>;
    /** The prompt now; '' for none. */
    sessionPrompt(): string;
    log: Logger;
}

export class HostSessionPromptService {
    /**
     * The connected hosts, each with the prompt it has or was last sent. Not
     * read back from the connection: its settings lag behind a save still on
     * its way, and a quick change back would be taken for no change.
     */
    private readonly hosts = new Map<PromptConnection, string>();

    constructor(private readonly deps: HostSessionPromptDeps) {
        deps.agents.onConnected((connection) => {
            this.hosts.set(connection, connection.settings?.sessionPrompt ?? '');
            void this.send(connection);
        });
        deps.agents.onDisconnected((connection) => this.hosts.delete(connection));
    }

    /** The global settings were saved: bring every connected host up to date. */
    public settingsChanged(): void {
        for (const connection of this.hosts.keys()) void this.send(connection);
    }

    private async send(connection: PromptConnection): Promise<void> {
        const prompt = this.deps.sessionPrompt();
        const before = this.hosts.get(connection) ?? '';
        if (prompt === before) return;
        this.hosts.set(connection, prompt);
        try {
            await connection.setHostSettings({sessionPrompt: prompt});
        } catch (err) {
            // Still the old one there, so the next save tries again; a reconnect does too.
            if (this.hosts.get(connection) === prompt) this.hosts.set(connection, before);
            this.deps.log.warn(`[host-prompt] could not send the session prompt: ${(err as Error).message}`);
        }
    }
}
