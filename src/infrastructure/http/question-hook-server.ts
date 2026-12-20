/**
 * The HTTP server Claude's question hook posts to.
 *
 * Each local Claude session is launched with a PreToolUse `http` hook pointed
 * at `POST /ask/<launchId>` here. The CLI holds that request open until we
 * reply, which is what lets the renderer show the questions and the user
 * answer them in Switchboard; if the request closes first (the hook's own
 * timeout, the session stopped, the CLI interrupted) the CLI asks in its
 * terminal instead and the pending set is withdrawn.
 *
 * Three more routes take notices, answered at once. `POST /stop/<launchId>`
 * comes at the end of each turn: the server reads the turn's text blocks off
 * the end of the transcript the Stop names (falling back to the Stop's last
 * message) and hands them on, for the grilling card to look for a round in.
 * `POST /prompt/<launchId>` brings each prompt that goes in, and
 * `POST /subagent/<launchId>` each subagent that starts or stops. The end of a
 * turn is also when a session that asked to be archived is archived. The
 * parsing is all in `domain/grill/hook-input.ts`; this server only does I/O.
 *
 * `POST /bash/<launchId>` takes every Bash call as it starts and ends, and
 * lets it go at once: the Touch ID panel only reads what each session has
 * running, to say why it asks 1Password for Touch ID.
 *
 * And `POST /mcp/<launchId>` serves the session Switchboard's own MCP server,
 * with `archive_session` and, where they are given, `show_page` and `land`;
 * to a fix errand (#437), `finish_errand` as well, to a bug's triage
 * errand, `finish_triage`, and to a worker's work errand (#569), `finish_work`.
 *
 * Loopback only, on a random port, behind a per-run secret: any local process
 * can reach 127.0.0.1, and without the token one could answer a session's
 * questions for it.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import type {AddressInfo} from 'node:net';

import {
    endedTurn,
    parsePromptHook,
    parseStopHook,
    parseSubagentHook,
    TRANSCRIPT_TAIL_BYTES,
} from '../../domain/grill/hook-input';
import {parseBashHook, type BashHookEvent} from '../../domain/onepassword/bash-calls';
import {archiveToolReply, type ArchiveToolOutcome, type McpTool} from '../../domain/session/archive-tool';
import {pageTool, type PageInput} from '../../domain/session/page-tool';
import {finishErrandTool} from '../../domain/merge-manager/errands';
import {finishTriageTool} from '../../domain/inbox/triage';
import {finishWorkTool} from '../../domain/workforce/finish-work';
import {landTool, type LandInput} from '../../domain/merge-manager/land-tool';
import {parseQuestionHookInput, QUESTION_HOOK_TOKEN_HEADER} from '../../domain/questions/question';
import type {Logger} from '../../application/ports/logger';
import type {HookReceiver, QuestionHookEndpoint} from '../../application/ports/question-hook';
import type {TranscriptTail} from '../../application/ports/transcript-tail';

/** Far more than any question set; a body this big is not from the CLI. */
const MAX_BODY_BYTES = 1024 * 1024;

const HOOK_PATH = /^\/(ask|stop|prompt|subagent|mcp|bash|onepassword)\/([^/?#]+)$/;

/** `onepassword` is the Bash route's old name, which sessions started before it was renamed still post to. */
type Route = 'ask' | 'stop' | 'prompt' | 'subagent' | 'mcp' | 'bash' | 'onepassword';

export interface QuestionHookServerDeps {
    /**
     * Where valid requests go. Only these, so the composition root can build
     * the server before the service that reads its address.
     */
    receiver: HookReceiver;
    /**
     * Where the transcript a Stop names is read from, for the turn's text
     * blocks. Without one, a turn is the Stop's last message alone.
     */
    transcripts?: TranscriptTail;
    /**
     * Where the archive tool's calls, and the ends of turns, go. On the Mac,
     * ArchiveToolService answers at once; on the agent the call is forwarded to
     * the Mac and answered later, so a promise is allowed too.
     */
    archiveTool?: {
        request(launchId: string): ArchiveToolOutcome | Promise<ArchiveToolOutcome>;
        turnEnded(launchId: string): void;
    };
    /**
     * Where `show_page` calls go, with a valid page. Without one (the agent on a
     * VM) the tool is not offered.
     */
    pageTool?: {show(launchId: string, page: PageInput): ArchiveToolOutcome};
    /**
     * Where `land` calls go, with a valid pull request: the Merge manager.
     * Without one (the agent on a VM) the tool is not offered.
     */
    landTool?: {land(launchId: string, input: LandInput): Promise<ArchiveToolOutcome>};
    /**
     * Fix errands (#437): `finish_errand` is offered to a session only while
     * it is one. Without it (the agent on a VM) the tool is not offered.
     */
    errandTool?: {isErrand(launchId: string): boolean; finish(launchId: string, args: unknown): ArchiveToolOutcome};
    /**
     * The Bug manager's triage errands: `finish_triage` is offered to a
     * session only while it is one. Without it (the agent on a VM) the tool
     * is not offered.
     */
    triageTool?: {isTriage(launchId: string): boolean; finish(launchId: string, args: unknown): ArchiveToolOutcome};
    /**
     * Workers' work errands (#569): `finish_work` is offered to a session only
     * while it is one. Without it (the agent on a VM) the tool is not offered.
     */
    workTool?: {isWork(launchId: string): boolean; finish(launchId: string, args: unknown): ArchiveToolOutcome};
    /**
     * Where each session's Bash calls, prompts, turn ends and subagent stops
     * go, for the Touch ID panel's "why". Without one (the agent on a VM)
     * Bash hooks are let go and forgotten.
     */
    bashCalls?: {
        hear(launchId: string, event: BashHookEvent): void;
        turnMoved(launchId: string): void;
        agentStopped(launchId: string, agent: string): void;
    };
    log: Logger;
}

export class QuestionHookServer implements QuestionHookEndpoint {
    public readonly token = crypto.randomBytes(32).toString('hex');
    private readonly tokenBuffer = Buffer.from(this.token);
    private server: http.Server | null = null;
    private listeningUrl: string | null = null;

    constructor(private readonly deps: QuestionHookServerDeps) {}

    public get url(): string | null {
        return this.listeningUrl;
    }

    public start(): Promise<void> {
        if (this.server) return Promise.resolve();
        const server = http.createServer((req, res) => this.handle(req, res));
        // A held request is the normal case: the CLI's hook timeout (ten minutes)
        // governs how long one may wait, not ours. Node's defaults would cut it at
        // five minutes (requestTimeout); headers still have to arrive promptly.
        server.requestTimeout = 0;
        server.timeout = 0;
        this.server = server;

        return new Promise((resolve, reject) => {
            const onError = (err: Error): void => {
                this.server = null;
                reject(err);
            };
            server.once('error', onError);
            server.listen(0, '127.0.0.1', () => {
                server.off('error', onError);
                server.on('error', (err) => this.deps.log.error('[questions] hook server error:', err.message));
                const {port} = server.address() as AddressInfo;
                this.listeningUrl = `http://127.0.0.1:${port}`;
                this.deps.log.info(`[questions] hook server listening on ${this.listeningUrl}`);
                resolve();
            });
        });
    }

    /**
     * Stop listening and drop every held request. Each drop withdraws its
     * pending set, and the CLI falls back to its own prompt.
     */
    public stop(): void {
        const server = this.server;
        if (!server) return;
        this.server = null;
        this.listeningUrl = null;
        server.close();
        server.closeAllConnections();
    }

    private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
        const match = req.method === 'POST' ? HOOK_PATH.exec(req.url ?? '') : null;
        if (!match) return this.end(res, 404);
        if (!this.authorised(req.headers[QUESTION_HOOK_TOKEN_HEADER.toLowerCase()])) return this.end(res, 401);

        const route = match[1] as Route;
        let launchId: string;
        try {
            launchId = decodeURIComponent(match[2]);
        } catch {
            return this.end(res, 404);
        }

        const chunks: Buffer[] = [];
        let size = 0;
        let tooLarge = false;
        req.on('data', (chunk: Buffer) => {
            if (tooLarge) return;
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                tooLarge = true;
                res.setHeader('Connection', 'close');
                this.end(res, 413);
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (tooLarge) return;
            this.dispatch(route, launchId, Buffer.concat(chunks).toString('utf8'), res);
        });
    }

    private dispatch(route: Route, launchId: string, raw: string, res: http.ServerResponse): void {
        let body: unknown;
        try {
            body = JSON.parse(raw);
        } catch {
            body = null;
        }
        if (route === 'stop') return this.stopped(launchId, body, res);
        if (route === 'mcp') return this.mcp(launchId, body, res);
        if (route === 'bash' || route === 'onepassword') {
            this.json(res, {});
            const event = parseBashHook(body);
            if (event) this.deps.bashCalls?.hear(launchId, event);
            return;
        }
        if (route === 'prompt') {
            this.json(res, {});
            const prompt = parsePromptHook(body);
            if (prompt !== null) {
                this.deps.bashCalls?.turnMoved(launchId);
                this.deps.receiver.promptSubmitted(launchId, prompt);
            }
            return;
        }
        if (route === 'subagent') {
            this.json(res, {});
            const change = parseSubagentHook(body);
            if (change) {
                if (change.event === 'stop') this.deps.bashCalls?.agentStopped(launchId, change.agentId);
                this.deps.receiver.subagentChanged(launchId, change.event, change.agentId);
            }
            return;
        }

        const asked = parseQuestionHookInput(body);
        // Not something we can show: no decision, so the CLI carries on as usual.
        if (!asked) return this.json(res, {});

        this.hold(res, (reply) => this.deps.receiver.receive(launchId, asked, reply));
    }

    /**
     * Hold a request until `receive`'s reply is called, and withdraw it when
     * the connection goes away first.
     */
    private hold(
        res: http.ServerResponse,
        receive: (reply: (json: Record<string, unknown>) => void) => {withdraw(): void},
    ): void {
        let replied = false;
        const handle = receive((json) => {
            if (replied) return;
            replied = true;
            this.json(res, json);
        });
        // 'close' on the response fires when the connection goes away as well as
        // after a normal finish; only the former withdraws.
        res.on('close', () => {
            if (!replied) {
                replied = true;
                handle.withdraw();
            }
        });
    }

    /** The turn is over either way: let the CLI go, then hand on what the turn wrote. */
    private stopped(launchId: string, body: unknown, res: http.ServerResponse): void {
        this.json(res, {});
        this.deps.bashCalls?.turnMoved(launchId);
        const stop = parseStopHook(body);
        if (stop) {
            const tail =
                stop.transcriptPath && this.deps.transcripts
                    ? this.deps.transcripts.read(stop.transcriptPath, TRANSCRIPT_TAIL_BYTES)
                    : null;
            const turn = endedTurn(tail === null ? null : tail.split('\n'), stop.lastMessage, textHash);
            this.deps.receiver.turnEnded(launchId, turn, stop.backgroundAgents);
        }
        this.deps.archiveTool?.turnEnded(launchId);
    }

    private mcp(launchId: string, body: unknown, res: http.ServerResponse): void {
        const {archiveTool} = this.deps;
        if (!archiveTool) return this.end(res, 404);
        // archiveToolReply is synchronous and pure. When a tool's outcome is
        // only a promise (an archive forwarded to the Mac, a land), the call is
        // made once here, and the reply is built again around the settled
        // outcome; a synchronous outcome replies at once, exactly as before.
        const page = this.deps.pageTool;
        const errands = this.deps.errandTool;
        const land = this.deps.landTool;
        const triage = this.deps.triageTool;
        const work = this.deps.workTool;
        const extra: McpTool<ArchiveToolOutcome | Promise<ArchiveToolOutcome>>[] = [
            ...(page ? [pageTool((input) => page.show(launchId, input))] : []),
            ...(land ? [landTool((input) => land.land(launchId, input))] : []),
            ...(errands?.isErrand(launchId) ? [finishErrandTool((args) => errands.finish(launchId, args))] : []),
            ...(triage?.isTriage(launchId) ? [finishTriageTool((args) => triage.finish(launchId, args))] : []),
            ...(work?.isWork(launchId) ? [finishWorkTool((args) => work.finish(launchId, args))] : []),
        ];
        const call: {pending?: Promise<ArchiveToolOutcome>; failure?: string} = {};
        const hold = (outcome: ArchiveToolOutcome | Promise<ArchiveToolOutcome>, failure: string) => {
            if (!(outcome instanceof Promise)) return outcome;
            call.pending = outcome;
            call.failure = failure;
            return {ok: false, message: ''};
        };
        const reply = archiveToolReply(
            body,
            () => hold(archiveTool.request(launchId), 'Switchboard could not archive this session.'),
            extra.map((tool) => ({
                ...tool,
                call: (args: unknown) => hold(tool.call(args), `Switchboard could not finish ${tool.definition.name}.`),
            })),
        );
        if (call.pending) {
            void call.pending
                .catch((err: unknown): ArchiveToolOutcome => {
                    this.deps.log.error('[mcp] tool call failed:', err);
                    return {ok: false, message: call.failure ?? 'Switchboard could not finish this call.'};
                })
                .then((outcome) => {
                    // The tool is not called again: every tool answers with the settled outcome.
                    const settled = archiveToolReply(
                        body,
                        () => outcome,
                        extra.map((tool) => ({...tool, call: () => outcome})),
                    );
                    if (settled) this.json(res, settled);
                });
            return;
        }
        if (reply) this.json(res, reply);
        else this.end(res, 202);
    }

    private authorised(header: string | string[] | undefined): boolean {
        if (typeof header !== 'string') return false;
        const given = Buffer.from(header);
        return given.length === this.tokenBuffer.length && crypto.timingSafeEqual(given, this.tokenBuffer);
    }

    private json(res: http.ServerResponse, json: Record<string, unknown>): void {
        if (res.headersSent || res.destroyed) return;
        const payload = JSON.stringify(json);
        res.writeHead(200, {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload)});
        res.end(payload);
    }

    private end(res: http.ServerResponse, status: number): void {
        if (res.headersSent || res.destroyed) return;
        res.writeHead(status);
        res.end();
    }
}

/** A short, stable digest of a text: the id of a turn read from the Stop's last message alone. */
function textHash(text: string): string {
    return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
}
