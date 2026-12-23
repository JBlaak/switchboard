/**
 * The database's shape, and how an existing one is brought up to it.
 *
 * Two mechanisms, deliberately. Numbered migrations handle changes that need to
 * happen once and in order. *Schema reconciliation* handles required columns by
 * inspecting the actual schema, because numbered migrations cannot be trusted
 * to add one: a database already migrated to a HIGHER version by a build from a
 * parallel branch skips this branch's migrations entirely, and every prepare()
 * against the missing column then crashes the app at startup.
 */
import type Database from 'better-sqlite3';

export interface SchemaResult {
    /**
     * True when the full-text table was dropped and recreated, so it holds
     * nothing and a re-index is owed regardless of what the cache says.
     */
    searchFtsRecreated: boolean;
}

const TABLES = [
    `CREATE TABLE IF NOT EXISTS session_meta (
    sessionId TEXT PRIMARY KEY,
    name TEXT,
    starred INTEGER DEFAULT 0,
    archived INTEGER DEFAULT 0
  )`,
    `CREATE TABLE IF NOT EXISTS session_cache (
    sessionId TEXT PRIMARY KEY,
    folder TEXT NOT NULL,
    projectPath TEXT,
    summary TEXT,
    firstPrompt TEXT,
    created TEXT,
    modified TEXT,
    messageCount INTEGER DEFAULT 0,
    slug TEXT,
    aiTitle TEXT,
    fileMtime TEXT,
    pullRequests TEXT
  )`,
    `CREATE TABLE IF NOT EXISTS cache_meta (
    folder TEXT PRIMARY KEY,
    projectPath TEXT,
    indexMtimeMs REAL
  )`,
    `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  )`,
    // Trigram tokenizer: matches substrings, which is what makes a search for
    // "spec.md" or a fragment of a path find anything at all.
    `CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
    title, body, tokenize='trigram case_sensitive 0'
  )`,
    // The FTS table cannot hold non-indexed columns, so the identity of each row
    // lives beside it, joined on rowid.
    `CREATE TABLE IF NOT EXISTS search_map (
    rowid INTEGER PRIMARY KEY,
    id TEXT NOT NULL,
    type TEXT NOT NULL,
    folder TEXT
  )`,
    // The phones enrolled for Phone access (#194), one row per paired device.
    // The fingerprint is what a phone is recognised by during the TLS handshake,
    // so no two rows may share one. Times are epoch ms.
    `CREATE TABLE IF NOT EXISTS phone_devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    fingerprint TEXT NOT NULL UNIQUE,
    paired_at INTEGER NOT NULL,
    last_seen_at INTEGER
  )`,
    // Which session works on which BlaakTasks task, and in which repo (#245). A
    // row without a session is a task's repo set by hand. Times are epoch ms.
    `CREATE TABLE IF NOT EXISTS task_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    project_path TEXT NOT NULL,
    session_id TEXT,
    source TEXT NOT NULL,
    linked_at INTEGER NOT NULL
  )`,
    // The plans pinned to the top of the session list: a plan is the sessions
    // sharing a slug within one project, so the pin is keyed on both and holds
    // for sessions started from the plan later.
    `CREATE TABLE IF NOT EXISTS pinned_plans (
    project_path TEXT NOT NULL,
    slug TEXT NOT NULL,
    PRIMARY KEY (project_path, slug)
  )`,
    // The GitHub plans pinned to the top of the session list, from the plan's
    // own page. Keyed on the project the page was in and the plan's issue; the
    // title is kept as it was when pinned, so the row needs no GitHub call.
    // Epoch ms for pinned_at.
    `CREATE TABLE IF NOT EXISTS pinned_issue_plans (
    project_path TEXT NOT NULL,
    repository TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    pinned_at INTEGER NOT NULL,
    PRIMARY KEY (project_path, repository, number)
  )`,
    // The projects pinned to the top of the session list, above the pinned
    // plans, from the project's page. Epoch ms for pinned_at.
    `CREATE TABLE IF NOT EXISTS pinned_projects (
    project_path TEXT PRIMARY KEY,
    pinned_at INTEGER NOT NULL
  )`,
    // When a session was unlinked from its task by hand, so detection does not
    // relink it from a tool call made before (#245). Epoch ms.
    `CREATE TABLE IF NOT EXISTS task_unlinks (
    session_id TEXT PRIMARY KEY,
    unlinked_at INTEGER NOT NULL
  )`,
    // What the Mac last heard of each VM session's transcript (#276 stage 3), so
    // a VM row keeps its title across a restart and while its host is off. The
    // parsed transcript is JSON, read and written whole; mtime_ms is epoch ms
    // on the VM.
    `CREATE TABLE IF NOT EXISTS vm_transcripts (
    session_id TEXT PRIMARY KEY,
    host_key TEXT NOT NULL,
    cwd TEXT NOT NULL,
    mtime_ms REAL NOT NULL,
    transcript TEXT NOT NULL
  )`,
    // The merge queue's errands (#315): sessions started by Nudge or Fix in
    // session, and the PR each is about. A nudge's row stands until its review
    // request changes (settled_at), so a reviewer is not nudged twice about one.
    // session_id is NULL until the renderer has started the session. Epoch ms.
    `CREATE TABLE IF NOT EXISTS queue_errands (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    repository TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    reviewer TEXT,
    message TEXT,
    session_id TEXT,
    created_at INTEGER NOT NULL,
    settled_at INTEGER
  )`,
    // The managers' inbox (#413): one row per bug or issue, its state, notes
    // and last-read facts as JSON, read and written whole. The key is
    // `bug:<project>:<error>` or `issue:<owner/repo>#<n>`. Epoch ms.
    `CREATE TABLE IF NOT EXISTS inbox_items (
    key TEXT PRIMARY KEY,
    manager TEXT NOT NULL,
    item TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
    // When each inbox source (a Bugsnag project, an `owner/repo`) was first
    // synced, so a bug first seen after it counts as new. Epoch ms.
    `CREATE TABLE IF NOT EXISTS inbox_sources (
    source TEXT PRIMARY KEY,
    watching_since INTEGER NOT NULL
  )`,
    // The Merge manager's landed PRs (#434): one row per PR, its lane, landed
    // time, stage, set-aside and errand as JSON, read and written whole. The
    // key is `owner/repo#n`, lower case. Epoch ms.
    `CREATE TABLE IF NOT EXISTS landed_pull_requests (
    key TEXT PRIMARY KEY,
    repository TEXT NOT NULL,
    pull_request TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
    // The Merge manager's fix errands (#437): one row per errand, the PR it
    // works on (`owner/repo#n`, lower case), its session, the commit it failed
    // out on and how it finished, as JSON, read and written whole. Epoch ms.
    `CREATE TABLE IF NOT EXISTS fix_errands (
    id TEXT PRIMARY KEY,
    landed_key TEXT NOT NULL,
    errand TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
    // What the Switchboard lane runner did not spend CI on (#435): one row per
    // count, by repository and kind, summed for the "CI runs saved" estimate.
    // Epoch ms.
    `CREATE TABLE IF NOT EXISTS lane_savings (
    repository TEXT NOT NULL,
    kind TEXT NOT NULL,
    count INTEGER NOT NULL,
    at INTEGER NOT NULL
  )`,
    // The Schedule manager's runs: one row per run of a schedule, started,
    // skipped or missed. schedule_key is the schedule file's absolute path;
    // the times are epoch ms, the week columns percent, seen 0 or 1.
    `CREATE TABLE IF NOT EXISTS schedule_runs (
    id TEXT PRIMARY KEY,
    schedule_key TEXT NOT NULL,
    session_id TEXT,
    trigger TEXT NOT NULL,
    due_at INTEGER,
    started_at INTEGER,
    ended_at INTEGER,
    status TEXT NOT NULL,
    reason TEXT,
    prompt_version INTEGER NOT NULL,
    report TEXT,
    week_before REAL,
    week_after REAL,
    worktree TEXT,
    seen INTEGER NOT NULL DEFAULT 0
  )`,
    // Every version of a schedule's prompt, numbered from 1 per schedule.
    // Epoch ms for saved_at.
    `CREATE TABLE IF NOT EXISTS schedule_prompt_versions (
    schedule_key TEXT NOT NULL,
    version INTEGER NOT NULL,
    text TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    note TEXT,
    PRIMARY KEY (schedule_key, version)
  )`,
    // The workforce's notes (#568): one row per note, kept as JSON and read and
    // written whole, never deleted (Done today clears by time; the desks read
    // the history). state is `for-you` or `done`; answered_at is NULL while it
    // is for you. Epoch ms.
    `CREATE TABLE IF NOT EXISTS worker_notes (
    id TEXT PRIMARY KEY,
    worker TEXT NOT NULL,
    state TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    answered_at INTEGER,
    updated_at INTEGER NOT NULL
  )`,
    // The sessions a worker runs (#568), kept out of the session list until
    // taken over, which drops the row. Epoch ms.
    `CREATE TABLE IF NOT EXISTS worker_sessions (
    session_id TEXT PRIMARY KEY,
    worker TEXT NOT NULL,
    tagged_at INTEGER NOT NULL
  )`,
    // The workforce's ledger (#569): one row per step a worker ran, with its
    // list-price cost in dollars. Times epoch ms; the week columns are the
    // all-models week in percent before and after, quiet 0 or 1.
    `CREATE TABLE IF NOT EXISTS worker_ledger (
    id TEXT PRIMARY KEY,
    worker TEXT NOT NULL,
    step TEXT NOT NULL,
    model TEXT,
    cost_usd REAL NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    session_id TEXT,
    week_before REAL,
    week_after REAL,
    quiet INTEGER NOT NULL DEFAULT 0
  )`,
    // The workforce's work errands (#569): kept as JSON, whole, like a fix
    // errand, so finish_work still finds its errand after a restart.
    `CREATE TABLE IF NOT EXISTS worker_errands (
    id TEXT PRIMARY KEY,
    worker TEXT NOT NULL,
    errand TEXT NOT NULL,
    started_at INTEGER NOT NULL
  )`,
    // What the user did with a PR on the review page: agreed, raised, posted.
    // One row per PR (repository lower-cased) until it closes, kept as JSON
    // and read and written whole. Epoch ms.
    `CREATE TABLE IF NOT EXISTS pull_request_reviews (
    repository TEXT NOT NULL,
    number INTEGER NOT NULL,
    review TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (repository, number)
  )`,
];

/** What a worker's note is about, from its JSON; a damaged row has none. Written as the index has it, or it goes unused. */
export const NOTE_SOURCE_KEY = "CASE WHEN json_valid(note) THEN json_extract(note, '$.source.key') END";

const INDEXES = [
    'CREATE INDEX IF NOT EXISTS idx_lane_savings_at ON lane_savings(at)',
    'CREATE INDEX IF NOT EXISTS idx_schedule_runs_key ON schedule_runs(schedule_key)',
    'CREATE INDEX IF NOT EXISTS idx_schedule_runs_status ON schedule_runs(status)',
    'CREATE INDEX IF NOT EXISTS idx_worker_notes_state ON worker_notes(state, answered_at)',
    'CREATE INDEX IF NOT EXISTS idx_worker_notes_worker ON worker_notes(worker, created_at)',
    `CREATE INDEX IF NOT EXISTS idx_worker_notes_source ON worker_notes(worker, ${NOTE_SOURCE_KEY}, created_at)`,
    'CREATE INDEX IF NOT EXISTS idx_worker_ledger_ended ON worker_ledger(ended_at)',
    'CREATE INDEX IF NOT EXISTS idx_session_cache_folder ON session_cache(folder)',
    'CREATE INDEX IF NOT EXISTS idx_session_cache_slug ON session_cache(slug)',
    'CREATE INDEX IF NOT EXISTS idx_search_map_type_id ON search_map(type, id)',
    'CREATE INDEX IF NOT EXISTS idx_task_links_task ON task_links(task_id)',
    // A session works on at most one task.
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_task_links_session ON task_links(session_id) WHERE session_id IS NOT NULL',
];

type Migration = (db: Database.Database, result: SchemaResult) => void;

/** Each migration runs once, in order. Add new ones to the end. */
const MIGRATIONS: Migration[] = [
    // v1: superseded by v2.
    () => {},
    // v2: clear the session cache to re-index with corrected worktree paths.
    (db, result) => {
        try {
            db.exec('DELETE FROM session_cache');
        } catch {
            // Nothing to clear.
        }
        try {
            db.exec('DELETE FROM cache_meta');
        } catch {
            // Nothing to clear.
        }
        try {
            db.exec('DELETE FROM search_map');
        } catch {
            // Nothing to clear.
        }
        try {
            db.exec('DROP TABLE IF EXISTS search_fts');
        } catch {
            // Nothing to clear.
        }
        result.searchFtsRecreated = true;
    },
    // v3: add aiTitle, and clear the cache so a re-index populates it.
    //
    // v0.0.29 wrote AI titles into the user-name column, clobbering manual
    // renames. There is no way to tell afterwards which names came from an AI
    // title and which the user typed, so that pollution is left alone rather
    // than guessed at: only future indexes are clean.
    (db) => {
        try {
            db.exec('ALTER TABLE session_cache ADD COLUMN aiTitle TEXT');
        } catch {
            // The column is already there.
        }
        try {
            db.exec('DELETE FROM session_cache');
        } catch {
            // Nothing to clear.
        }
        try {
            db.exec('DELETE FROM cache_meta');
        } catch {
            // Nothing to clear.
        }
    },
    // v4: superseded — fileMtime is added by the reconciliation below, keyed on
    // column presence rather than a version number.
    () => {},
    // v5: clear the cache so sessions a tool ran with `claude -p` drop out of it.
    // They are no longer listed, but a cached one whose transcript never changes
    // again would otherwise stay. Only a cache: a database a parallel branch
    // already took past v5 keeps a few stale rows, nothing worse.
    (db) => {
        try {
            db.exec('DELETE FROM session_cache');
        } catch {
            // Nothing to clear.
        }
        try {
            db.exec('DELETE FROM cache_meta');
        } catch {
            // Nothing to clear.
        }
    },
];

function readVersion(db: Database.Database): number {
    try {
        const row = db.prepare<[], {value: string}>("SELECT value FROM settings WHERE key = 'db_version'").get();
        return row ? (JSON.parse(row.value) as number) : 0;
    } catch {
        return 0;
    }
}

/**
 * Ensure the columns the queries below depend on exist.
 *
 * Errors here are deliberately NOT swallowed: a transient failure (SQLITE_BUSY,
 * say) must not be recorded as migrated — the next launch simply retries.
 */
function reconcileColumns(db: Database.Database): void {
    const columns = new Set(
        db
            .prepare<[], {name: string}>('PRAGMA table_info(session_cache)')
            .all()
            .map((c) => c.name),
    );

    if (!columns.has('aiTitle')) db.exec('ALTER TABLE session_cache ADD COLUMN aiTitle TEXT');

    if (!columns.has('fileMtime')) {
        db.exec('ALTER TABLE session_cache ADD COLUMN fileMtime TEXT');
        // fileMtime's introduction changed what `modified` means (file mtime →
        // last-message timestamp), so cached values written by pre-fileMtime code
        // are stale. Clear the cache to force a full re-index; without this,
        // dormant folders would keep mtime-based times indefinitely, because the
        // folder-level index gate never re-reads them.
        db.exec('DELETE FROM session_cache');
        db.exec('DELETE FROM cache_meta');
    }

    if (!columns.has('pullRequests')) {
        // A JSON array of { number, url, repository }. Rows cached before it
        // existed would otherwise read as "no PRs" for as long as their transcript
        // stays untouched — the per-file mtime gate never re-reads them — so clear
        // the cache and let the cold-start rebuild fill it in for every session.
        db.exec('ALTER TABLE session_cache ADD COLUMN pullRequests TEXT');
        db.exec('DELETE FROM session_cache');
        db.exec('DELETE FROM cache_meta');
    }

    // When a snoozed session's row comes back, as an ISO time; NULL when awake.
    const metaColumns = new Set(
        db
            .prepare<[], {name: string}>('PRAGMA table_info(session_meta)')
            .all()
            .map((c) => c.name),
    );
    if (!metaColumns.has('snoozedUntil')) db.exec('ALTER TABLE session_meta ADD COLUMN snoozedUntil TEXT');
}

/** Create what is missing, migrate what is old, and reconcile what is odd. */
export function applySchema(db: Database.Database): SchemaResult {
    const result: SchemaResult = {searchFtsRecreated: false};

    // The settings table has to exist before the version can be read out of it,
    // and the migrations run against tables the DDL above creates.
    for (const ddl of TABLES) db.exec(ddl);
    for (const ddl of INDEXES) db.exec(ddl);

    const version = readVersion(db);
    for (let i = version; i < MIGRATIONS.length; i++) MIGRATIONS[i](db, result);
    if (MIGRATIONS.length > version) {
        db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('db_version', ?)").run(
            JSON.stringify(MIGRATIONS.length),
        );
    }

    // A migration may have dropped the FTS table; recreate it before anything
    // prepares a statement against it.
    for (const ddl of TABLES) db.exec(ddl);

    reconcileColumns(db);

    return result;
}
