/**
 * The wire protocol between Switchboard and the Android app (Phone access, #194).
 *
 * One WebSocket per phone, over a TLS 1.3 listener on the Mac's LAN interfaces.
 * Both ends present a self-signed certificate and each pins the other's
 * SHA-256 fingerprint: the phone learned the Mac's from the pairing QR code,
 * the Mac learned the phone's from the TLS connection the pairing ran over.
 * Nothing in this file is about trust; by the time a message is read, the
 * listener has already decided who is on the other end.
 *
 * Text frames carry one JSON object each, with a `type`. Binary frames carry
 * terminal output only (see `encodeTerminalFrame`). This file is the source of
 * truth for both sides: the Kotlin models in `android/` mirror these shapes
 * field for field, so change them together and bump PROTOCOL_VERSION when an
 * old app could misread a new message.
 */
import type {GrillAnswer, GrillView} from '../grill/model';
import type {Answers, PendingQuestions, QuestionsOutcome} from '../questions/question';
import type {ChatMessage} from '../session/chat';
import type {NodeState, WayfinderTicketType} from '../plan/model';

export type {ChatMessage} from '../session/chat';

/**
 * Bumped whenever a message changes shape in a way an older peer would misread.
 * Adding an optional field or a new message type the other side may ignore
 * does not need a bump.
 */
export const PROTOCOL_VERSION = 1;

/**
 * What this Mac can do beyond PROTOCOL_VERSION, named in `welcome`. A phone
 * only sends a feature's messages to a Mac that named it, since an older Mac
 * closes the connection on a message it doesn't know.
 */
export const FEATURES = {
    /** `chat-subscribe` and `chat-unsubscribe`, answered with `chat` and `chat-append`. */
    chat: 'chat',
    /** `land-check`, `land` and `unland`, answered with a session's `land` and `land-result`. */
    land: 'land',
    /** `snooze`, answered with the next `sessions`, whose rows carry `snoozedUntil`. */
    snooze: 'snooze',
    /** `plans-list`, `plan-get` and `plan-start`, answered with `plans`, `plan`, `plan-error`, `plan-started` and `plan-start-failed`. */
    plans: 'plans',
} as const;

/** The Bonjour service type the Mac advertises. */
export const BONJOUR_SERVICE_TYPE = '_switchboard._tcp';

/** WebSocket close codes the app turns into a screen of its own. */
export const CLOSE = {
    /** A malformed or unexpected message. */
    protocolError: 4000,
    /** The versions differ; the app shows "Update the app". */
    updateRequired: 4001,
    /** The device is not (or no longer) enrolled; the app shows "No longer paired". */
    notPaired: 4003,
    /** Phone access was turned off on the Mac. */
    turnedOff: 4004,
    /** A pairing attempt ended (accepted, declined, expired); the app reconnects as paired or not. */
    pairingOver: 4005,
} as const;

// ── Shared shapes ──

/**
 * Who a session's terminal is sized for (#194: one active device per session).
 * The phone compares `deviceId` with its own to tell "here" from "another phone".
 */
export type TerminalOwner = {kind: 'mac'} | {kind: 'device'; deviceId: string; name: string};

/** A running session as the phone lists it, in the sidebar's order. */
export interface PhoneSession {
    /** The session's current id; follows re-keys (see `session-rekeyed`). */
    id: string;
    /** The name the sidebar shows. */
    name: string;
    /** The project's folder name, e.g. "switchboard". */
    project: string;
    projectPath: string;
    /** "user@host" for an SSH or VM session, else null. */
    remote: string | null;
    /** busy: a turn is running; needs-you: blocked on the user; idle: waiting for a prompt. */
    state: 'busy' | 'idle' | 'needs-you';
    /** Why it needs you, when it does: questions the app can answer, or something in the terminal. */
    waiting: 'questions' | 'terminal' | null;
    owner: TerminalOwner;
    /** Epoch ms of the last state change, for the row's "2m". */
    changedAt: number;
    /**
     * Set when Switchboard started the session itself for a pull request (an
     * errand); left out for the user's own sessions. An older app ignores it
     * and lists the errand as any other session.
     */
    errand?: PhoneErrand;
    /**
     * What Land it shows for the session's pull request, as the Mac's session
     * header does (#436): left out when there is nothing to show (no PR, or a
     * teammate's that is not landed). Only from a Mac that names FEATURES.land.
     */
    land?: PhoneLand;
    /**
     * Epoch ms the session is snoozed until, as the Mac's sidebar keeps it out
     * of the list until then; left out when it isn't snoozed, or the time has
     * passed. The phone hides it by its own clock and lists it under Snoozed.
     * Only from a Mac that names FEATURES.snooze.
     */
    snoozedUntil?: number;
}

/**
 * A session's pull request as Land it offers it: `land` on your own open PR,
 * `draft` (disabled, `label` is why) on a draft, `landed` once it is in its
 * lane (`label` is its stage: "Landed · 2nd in switchboard", "Merged").
 * Until a `land-check` has read the PR from GitHub, the session's newest PR
 * from its transcript is offered, and the Mac judges it when it is pressed.
 */
export interface PhoneLand {
    /** `owner/repo`. */
    repository: string;
    number: number;
    offer: 'land' | 'draft' | 'landed';
    /** "Land it", the draft's hint, or the landed stage. */
    label: string;
    /**
     * How the PR is doing, as the sidebar's `#1309` chip shows it: its checks
     * (green, amber, red) or merged. Left out until GitHub has said.
     */
    dot?: 'merged' | 'green' | 'amber' | 'red';
}

/**
 * What an errand session is doing for which pull request: the Merge manager's
 * fix errands and the merge queue's Nudge and Fix (`domain/session/errand-shelf`).
 * The phone keeps these out of its own sections and lists them under an
 * "N errands" chip; a stuck one also stays in Needs you, marked as an errand.
 */
export interface PhoneErrand {
    /** fix: a wrench; nudge: a paper plane. */
    kind: 'fix' | 'nudge';
    /** The pull request's number. */
    number: number;
    /** `owner/repo`. */
    repository: string;
    /** In a few words: "fixing checks", "rebasing", "nudging the reviewer", "stopped: asks". */
    doing: string;
    /** Stuck: it stopped without finishing, and only the user can move it on. */
    needsYou: boolean;
}

/** A local project Ask Patch may start a session in. */
export interface PhoneProject {
    path: string;
    /** The folder name it is listed under. */
    folder: string;
    /** Sessions running in it right now. */
    running: number;
}

/** What came of an Ask Patch request, as the phone needs it. */
export type PhoneAskResult =
    | {kind: 'confident'; sessionId: string; project: string}
    /** Up to three, best first, each with its most recent session title. */
    | {kind: 'unsure'; candidates: {path: string; folder: string; recentTitle: string | null}[]; prompt: string}
    /** Patch's one line; the phone shows the project list next. */
    | {kind: 'noMatch'; reason: string}
    | {kind: 'failed'; reason: string}
    | {kind: 'cancelled'};

/**
 * Whether the Mac can turn speech into text right now. Whisper (whisper.cpp's
 * `whisper-cli`, from Homebrew) runs on the Mac; its model is downloaded on
 * first use.
 */
export type VoiceStatus =
    | {kind: 'ready'}
    /** `whisper-cli` isn't installed; the phone says `brew install whisper-cpp`. */
    | {kind: 'no-whisper'}
    /** The model is downloading; `progress` is 0–1, null while the size is unknown. */
    | {kind: 'preparing'; progress: number | null}
    /** The download failed; the next `voice-start` tries again. */
    | {kind: 'prepare-failed'; reason: string};

/** What came of one recording. */
export type VoiceResult =
    /** Whisper's transcript after Haiku's cleanup, or the raw transcript if the cleanup failed. */
    | {kind: 'text'; text: string}
    /** Nothing was heard. */
    | {kind: 'empty'}
    /** Sent straight after `voice-start` when the Mac can't transcribe; the phone stops recording. */
    | {kind: 'unavailable'; status: Exclude<VoiceStatus, {kind: 'ready'}>}
    | {kind: 'failed'; reason: string};

/** The Mac's battery, as the phone shows it next to the Mac's name. */
export interface MacBattery {
    /** 0–100. */
    percent: number;
    /** Plugged in and filling up; false when full on the charger, or running on the battery. */
    charging: boolean;
}

/** Why a pairing attempt was turned away. */
export type PairRejection = 'expired' | 'wrong-code' | 'locked-out' | 'declined' | 'not-pairing';


// ── Plans (the phone's Plans tab) ──
//
// A plan is a GitHub issue with sub-issues (an epic), a standalone
// `ready-for-agent` issue, or a wayfinder map (`wayfinder:map`). The Mac does
// all the reading and laying out (`domain/plan/layout.ts`); the phone only
// draws what it is sent. Everything here is only for a Mac that names
// FEATURES.plans.

/** An issue, by `owner/repo` and number. */
export interface PhoneIssueRef {
    repository: string;
    number: number;
}

/** One plan as the Plans tab lists it. */
export interface PhonePlanSummary extends PhoneIssueRef {
    title: string;
    /** Labelled `wayfinder:map`: its tickets are decisions, worked with `/wayfinder`. */
    wayfinder: boolean;
    /** The local project it is read and started in; the phone sends it back in `plan-get` and `plan-start`. */
    projectPath: string;
    /** The 1-based level you are on; null once the plan is cleared, or before the Mac has laid it out. */
    current: number | null;
    levels: number;
    /** Closed issues, across every level. */
    done: number;
    total: number;
}

/**
 * A group of plans on the Plans tab: the plans you pinned on the Mac first
 * (`kind: 'pinned'`, `projectPath` null), then one per local project with a
 * running session, newest first, with its open plans not already pinned.
 */
export interface PhonePlanSection {
    kind: 'pinned' | 'project';
    /** "Pinned", or the project's folder name. */
    title: string;
    projectPath: string | null;
    plans: PhonePlanSummary[];
    /** This section could not be read (`gh` failed, rate limited); `plans` is empty then. */
    error?: string;
}

/** An issue another one is blocked by: in the plan, or outside it (drawn as a ghost on the Mac). */
export interface PhonePlanBlocker extends PhoneIssueRef {
    title: string;
    state: 'open' | 'closed';
    outside: boolean;
}

/** A PR that closes a plan issue. */
export interface PhonePlanPullRequest {
    number: number;
    state: 'open' | 'merged' | 'closed';
    draft: boolean;
    additions: number;
    deletions: number;
}

/** One issue of a plan, laid out. */
export interface PhonePlanIssue extends PhoneIssueRef {
    title: string;
    /** As the Mac's diagram colours it: merged, closed, done, not-planned, review, draft, claimed, ready, locked. */
    state: NodeState;
    /** The first lines of the issue body, as the Mac's issue detail shows them. */
    summary: string;
    acceptance: {text: string; done: boolean}[];
    pullRequests: PhonePlanPullRequest[];
    blockedBy: PhonePlanBlocker[];
    /** The plan issues this one unblocks, in level and row order. */
    unlocks: PhoneIssueRef[];
    /** On a wayfinder map: the ticket's kind, when labelled. */
    ticketType?: WayfinderTicketType | null;
    /** The running session that owns this issue (its branch or PR), when there is one; the phone opens it. */
    sessionId: string | null;
}

/** A plan, laid out in levels, as the phone draws it. */
export interface PhonePlan extends PhoneIssueRef {
    title: string;
    wayfinder: boolean;
    projectPath: string;
    /** The issue above this one, shown as a breadcrumb. */
    parent: (PhoneIssueRef & {title: string}) | null;
    /** The 1-based level you are on; null once the plan is cleared. */
    current: number | null;
    /** Level 1 first; each level's issues in the Mac's drawing order. */
    levels: {level: number; issues: PhoneIssueRef[]}[];
    /** Every plan issue once, keyed by nothing: look them up by repository and number. */
    issues: PhonePlanIssue[];
    /** Problems with the plan, in words: "No Blocked by links yet", "#12 was closed without a PR". */
    warnings: string[];
    /**
     * What Start level would start on the current level: its Ready issues.
     * Empty on a wayfinder map (it has launchers instead) and when nothing is ready.
     */
    levelStart: PhoneIssueRef[];
}

/** What a phone asks to start from a plan. */
export type PhonePlanStart =
    /**
     * A session on one issue, in a worktree on a branch named after it (or
     * `/wayfinder <map> <ticket>` on a wayfinder ticket). `existing` answers
     * an earlier `plan-start-failed` that named an existing branch.
     */
    | ({kind: 'issue'; existing?: 'replace' | 'reuse'} & PhoneIssueRef)
    /** Start level: one session coordinating an agent per Ready issue of the current level. */
    | {kind: 'level'}
    /** A wayfinder map's launcher: Next ticket (`/wayfinder`) or Reconcile (`/reconciling-the-map`). */
    | {kind: 'launcher'; launcher: 'next' | 'reconcile'};

/** The branch an issue's session would start on exists already. */
export interface PhoneExistingBranch {
    branch: string;
    /** Uncommitted changes in its worktree. */
    changedFiles: number;
    /** Commits on it the default branch lacks. */
    ahead: number;
    /** It is the main checkout's branch, which Replace may not delete. */
    main: boolean;
    /** The session that last worked on it, when it is still running; the phone offers to open it. */
    sessionId: string | null;
}

// ── Phone → Mac ──

export type ClientMessage =
    /** First message on every connection. */
    | {type: 'hello'; protocol: number; appVersion: string}
    /** Only on a pairing connection (an unenrolled certificate while a code is live). */
    | {type: 'pair'; code: string; deviceName: string}
    /** Start streaming a session: replay, then live output. Reports this device's size for it. */
    | {type: 'attach'; sessionId: string; cols: number; rows: number}
    | {type: 'detach'; sessionId: string}
    /** This device's terminal size for a session changed. Applied only while this device owns it. */
    | {type: 'size'; sessionId: string; cols: number; rows: number}
    /** Make this device the active one for the session (Use here). */
    | {type: 'use-here'; sessionId: string}
    /** Bytes for the PTY: prompt-box text or a key bar key. Dropped unless this device owns the session. */
    | {type: 'input'; sessionId: string; data: string}
    /** Answering also makes this device the active one. */
    | {type: 'answer'; sessionId: string; toolUseId: string; answers: Answers}
    /** Ask Patch: route `text` to a project. One request per device at a time. */
    | {
          type: 'ask';
          requestId: string;
          text: string;
          /** The phone's terminal size, so a session it starts opens at its size. Both or neither. */
          cols?: number;
          rows?: number;
      }
    | {type: 'ask-cancel'; requestId: string}
    /** Start the session in a project the user picked; `prompt` is Patch's (unsure) or the typed text (no match). */
    | {
          type: 'ask-start';
          requestId: string;
          projectPath: string;
          prompt: string;
          /** The phone's terminal size, so a session it starts opens at its size. Both or neither. */
          cols?: number;
          rows?: number;
      }
    | {type: 'list-projects'}
    /** Archive the session, as ⌘E does on the Mac: it is stopped first, and stays listed if that fails. */
    | {type: 'archive'; sessionId: string}
    /**
     * Snooze the session until `until` (epoch ms), or wake it with null, as the
     * sidebar's moon does: nothing is stopped. The next `sessions` says so.
     * Only to a Mac that named FEATURES.snooze.
     */
    | {type: 'snooze'; sessionId: string; until: number | null}
    /**
     * Voice input: a recording starts. `sessionId`, when the phone is in a
     * session, primes Whisper and the cleanup with that session's project. A
     * device has one recording at a time; a new start drops the previous one.
     */
    | {type: 'voice-start'; voiceId: string; sessionId?: string}
    /**
     * The next piece of audio: base64 of 16 kHz mono signed 16-bit
     * little-endian PCM. `seq` counts from 0 per recording, without gaps.
     */
    | {type: 'voice-chunk'; voiceId: string; seq: number; audio: string}
    /** The user let go: transcribe what arrived. One `voice-result` follows. */
    | {type: 'voice-end'; voiceId: string}
    /** The user slid off the mic: drop the recording. Nothing follows. */
    | {type: 'voice-cancel'; voiceId: string}
    // The grilling card. Each names the round and, where a place is given,
    // the revision the phone saw it in. A failure answers `grill-error`;
    // success shows in the next `grill`.
    /** Draft (or clear, for null) the answer to the question at `place`. */
    | {
          type: 'grill-answer';
          sessionId: string;
          roundId: string;
          revision: number;
          place: number;
          answer: GrillAnswer | null;
      }
    /** Ask about the question at `place`: `text`, or null for Wait, what?. */
    | {type: 'grill-ask'; sessionId: string; roundId: string; revision: number; place: number; text: string | null}
    /** Type the answers in now. */
    | {type: 'grill-send'; sessionId: string; roundId: string}
    /** Send when research is done. */
    | {type: 'grill-queue'; sessionId: string; roundId: string}
    | {type: 'grill-cancel-queue'; sessionId: string; roundId: string}
    /**
     * Show the session as a chat: `chat` with its messages so far, then
     * `chat-append` as its transcript grows, until `chat-unsubscribe` or the
     * connection ends. Only to a Mac whose `welcome` named FEATURES.chat.
     */
    | {type: 'chat-subscribe'; sessionId: string}
    | {type: 'chat-unsubscribe'; sessionId: string}
    /**
     * Read the session's pull requests from GitHub now, so its `land` says
     * whether the PR is a draft and yours; the next `sessions` carries it.
     * Sent when the session's screen opens. Only to a Mac that named FEATURES.land.
     */
    | {type: 'land-check'; sessionId: string}
    /** Land it: hand the session's PR, as its `land` names it, to the Merge manager. Answered with `land-result`. */
    | {type: 'land'; sessionId: string}
    /** Take the session's landed PR back out of its lane. Answered with `land-result`. */
    | {type: 'unland'; sessionId: string}
    /** The Plans tab: answered with `plans`. Only to a Mac that named FEATURES.plans. */
    | {type: 'plans-list'}
    /** One plan, laid out: answered with `plan`, or `plan-error`. Sent again to refresh. */
    | {type: 'plan-get'; repository: string; number: number; projectPath: string}
    /**
     * Start work from a plan in `projectPath`, owned by this phone from the
     * start like an Ask Patch session. Answered with `plan-started` or
     * `plan-start-failed`. `cols`/`rows` as on `ask`: both or neither.
     */
    | {
          type: 'plan-start';
          requestId: string;
          projectPath: string;
          plan: PhoneIssueRef;
          start: PhonePlanStart;
          cols?: number;
          rows?: number;
      };

// ── Mac → Phone ──

export type ServerMessage =
    /**
     * The answer to `hello` on an enrolled connection; the full state follows.
     * `addresses` are the hosts the Mac listens on (LAN and VPN, no link-local),
     * all on the port this connection came in on: what the phone dials when its
     * last address and Bonjour both fail, e.g. over a VPN Bonjour can't cross.
     */
    | {
          type: 'welcome';
          protocol: number;
          macName: string;
          deviceId: string;
          addresses: string[];
          /** What this Mac can do beyond the protocol version (FEATURES); an older Mac leaves it out. */
          features?: string[];
      }
    /**
     * The Mac's addresses changed while this phone was connected (a VPN came
     * up, a new Wi-Fi): the same list `welcome` would carry now. Older phones
     * ignore it.
     */
    | {type: 'addresses'; addresses: string[]}
    /** The answer to `hello` on a pairing connection. */
    | {type: 'pairing'; protocol: number; macName: string}
    /** The code was right; the Mac is showing the confirm dialog. */
    | {type: 'pair-pending'}
    /** Confirmed on the Mac; reconnect, and this certificate is now enrolled. Followed by close(pairingOver). */
    | {type: 'pair-accepted'; deviceId: string}
    | {type: 'pair-rejected'; reason: PairRejection}
    /** Sent instead of `welcome` before close(updateRequired). */
    | {type: 'update-required'; protocol: number; macVersion: string}
    /** The whole running list, sent on welcome and on every change. */
    | {type: 'sessions'; sessions: PhoneSession[]}
    /** A fork or plan-accept gave a session a new id; move the row and any open view. */
    | {type: 'session-rekeyed'; from: string; to: string}
    /** Sent before the replay frames of an attach. */
    | {type: 'attached'; sessionId: string; owner: TerminalOwner}
    | {type: 'owner'; sessionId: string; owner: TerminalOwner}
    /** The session's process ended. */
    | {type: 'exited'; sessionId: string; exitCode: number}
    /** Every pending question set, on welcome and on every change. */
    | {type: 'questions'; pending: PendingQuestions[]}
    | {
          type: 'questions-settled';
          sessionId: string;
          toolUseId: string;
          outcome: QuestionsOutcome;
          answeredOn: 'mac' | 'phone' | null;
      }
    | {type: 'answer-result'; sessionId: string; toolUseId: string; ok: boolean; error?: string}
    /** `error` is only there when `ok` is false. */
    | {type: 'archive-result'; sessionId: string; ok: boolean; error?: string}
    /** Archived on the Mac or from another phone: an open screen of it closes, as the Mac's view does. */
    | {type: 'archived'; sessionId: string}
    | {type: 'ask-result'; requestId: string; result: PhoneAskResult}
    | {type: 'ask-started'; requestId: string; sessionId: string}
    | {type: 'ask-error'; requestId: string; error: string}
    | {type: 'projects'; projects: PhoneProject[]}
    /** Sent on welcome and to every phone whenever it changes (download progress in whole percents). */
    | {type: 'voice-status'; status: VoiceStatus}
    /** Exactly one per `voice-start` that wasn't cancelled. */
    | {type: 'voice-result'; voiceId: string; result: VoiceResult}
    /** Sent on welcome and whenever the level or charging changes; null on a Mac without a battery. */
    | {type: 'mac-battery'; battery: MacBattery | null}
    /** Every open grilling round with its drafts, on welcome and after every change. Older phones ignore it. */
    | {type: 'grill'; views: GrillView[]}
    /** A `grill-*` call from this phone failed; `error` is in words for the card. */
    | {type: 'grill-error'; sessionId: string; roundId: string; error: string}
    /**
     * A subscribed session's chat, whole: on `chat-subscribe`, and again when
     * it starts over (a re-key moved it to a new transcript). The latest
     * messages, oldest first. `available` is false for a session without a
     * transcript on the Mac (a terminal, an SSH or VM session); `messages` is
     * empty then.
     */
    | {type: 'chat'; sessionId: string; available: boolean; messages: ChatMessage[]}
    /** Messages the transcript gained since the last `chat` or `chat-append`, to add at the end. */
    | {type: 'chat-append'; sessionId: string; messages: ChatMessage[]}
    /**
     * What came of this phone's `land` or `unland`, as the Mac's toast says
     * it: `text` on a land ("Landed #432 · 2nd in switchboard's lane"), none
     * on an unland; `error` when either failed ("Could not land #432: …").
     * The session's `land` follows in the next `sessions`.
     */
    | {
          type: 'land-result';
          sessionId: string;
          action: 'land' | 'unland';
          ok: boolean;
          text?: string;
          error?: string;
      }
    /** The answer to `plans-list`. `error` when nothing could be read at all; `sections` is empty then. */
    | {type: 'plans'; sections: PhonePlanSection[]; error?: string}
    /** The answer to `plan-get`. */
    | {type: 'plan'; plan: PhonePlan}
    | {type: 'plan-error'; repository: string; number: number; error: string}
    /** A `plan-start` started its session; `warning` when not quite as asked (no blocker PR to stack on). */
    | {type: 'plan-started'; requestId: string; sessionId: string; warning?: string}
    /** A `plan-start` did not start. `existing` when the issue's branch exists: ask Replace, Continue or Open. */
    | {type: 'plan-start-failed'; requestId: string; reason: string; existing?: PhoneExistingBranch}
    /** Sent before close(notPaired) when the device is revoked or the Mac's identity is reset. */
    | {type: 'revoked'};

// ── Terminal frames ──
//
// A binary frame is one chunk of a session's output:
//
//   [u16 big-endian: byte length of the session id][session id, UTF-8][output, UTF-8]
//
// The output is the same text the renderer's terminal is fed, so the phone's
// xterm.js writes it as is. Replay on attach is sent as one or more of these
// after `attached`, then live output follows in the same form.

// ── The pairing QR code ──
//
// Encoded as `switchboard://pair?v=<protocol>&fp=<fingerprint>&code=<code>&host=<host>&port=<port>`.

/** What the QR code on the Mac holds. */
export interface PairingInvite {
    protocol: number;
    /** The Mac's certificate fingerprint, lowercase hex SHA-256 without separators. */
    fingerprint: string;
    /** The one-time pairing code. */
    code: string;
    /** The Bonjour host name, e.g. "joris-mbp.local"; a hint, the fingerprint is what counts. */
    host: string;
    port: number;
    /**
     * The IP addresses the Mac listens on (LAN and VPN, no link-local), all on
     * `port`: what the phone dials when `host` doesn't resolve, as `.local`
     * names don't on networks that block multicast. Optional; older invites
     * have none.
     */
    addresses?: string[];
}
