import {test} from 'node:test';
import assert from 'node:assert/strict';

import {HostSessionPromptService} from '../src/application/services/host-session-prompt-service';
import type {HostSessionPromptDeps} from '../src/application/services/host-session-prompt-service';
import type {AgentConnection} from '../src/application/services/agent-client/agent-connection';
import type {HostSettings} from '../src/domain/agent/protocol';
import {silentLog} from './support/fakes';

/** The copy of the session prompt each VM host keeps for what it starts by itself. */

function harness(initial: string) {
    let prompt = initial;
    let connected: (connection: AgentConnection) => void = () => {};
    let disconnected: (connection: AgentConnection) => void = () => {};
    const service = new HostSessionPromptService({
        agents: {
            onConnected: (listener) => (connected = listener),
            onDisconnected: (listener) => (disconnected = listener),
        },
        sessionPrompt: () => prompt,
        log: silentLog,
    } as HostSessionPromptDeps);

    /** A host with this prompt stored; its settings stay as they were, as before an answer. */
    const host = (stored?: string) => {
        const sent: (string | undefined)[] = [];
        const state = {fails: false};
        const connection = {
            settings: {sessionPrompt: stored},
            setHostSettings: async (change: Partial<HostSettings>) => {
                sent.push(change.sessionPrompt);
                if (state.fails) throw new Error('link down');
            },
        } as unknown as AgentConnection;
        return {sent, state, connection};
    };

    const save = async (next: string): Promise<void> => {
        prompt = next;
        service.settingsChanged();
        await new Promise((resolve) => setImmediate(resolve));
    };
    return {
        host,
        save,
        connect: (c: AgentConnection) => connected(c),
        disconnect: (c: AgentConnection) => disconnected(c),
    };
}

test('a host that connects is sent the session prompt, unless it has it already', () => {
    /* Given */
    const h = harness('Be brief.');
    const without = h.host();
    const current = h.host('Be brief.');

    /* When */
    h.connect(without.connection);
    h.connect(current.connection);

    /* Then */
    assert.deepEqual(without.sent, ['Be brief.']);
    assert.deepEqual(current.sent, []);
});

test('a saved prompt goes to connected hosts only, and a cleared one is cleared there', async () => {
    /* Given */
    const h = harness('Be brief.');
    const here = h.host('Be brief.');
    const away = h.host('Be brief.');
    h.connect(here.connection);
    h.connect(away.connection);
    h.disconnect(away.connection);

    /* When */
    await h.save('');

    /* Then */
    assert.deepEqual(here.sent, ['']);
    assert.deepEqual(away.sent, []);
});

test('changing the prompt and back at once leaves the host with the first one', async () => {
    /* Given */
    const h = harness('One.');
    const host = h.host('One.');
    h.connect(host.connection);

    /* When */
    await Promise.all([h.save('Two.'), h.save('One.')]);

    /* Then */
    assert.equal(host.sent.at(-1), 'One.');
});

test('a prompt that did not arrive is sent again on the next save', async () => {
    /* Given */
    const h = harness('');
    const host = h.host();
    h.connect(host.connection);
    host.state.fails = true;
    await h.save('Be brief.');
    host.state.fails = false;

    /* When */
    await h.save('Be brief.');

    /* Then */
    assert.deepEqual(host.sent, ['Be brief.', 'Be brief.']);
});
