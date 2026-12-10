import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dataDir } from './paths.ts';

/*
 * One SQLite file in WAL mode. The desktop app, the CLI and the MCP server can all
 * open it at the same time; SQLite serialises the writes.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'ar',
    settings TEXT NOT NULL DEFAULT '{}',
    mcp_enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE lines (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    tashkeel TEXT,
    character TEXT,
    style TEXT,
    notes TEXT,
    voice TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    approved_take_id TEXT,
    sort INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    UNIQUE (project_id, key)
  );
  CREATE TABLE takes (
    id TEXT PRIMARY KEY,
    line_id TEXT NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    model TEXT,
    voice TEXT,
    settings TEXT NOT NULL DEFAULT '{}',
    text_used TEXT NOT NULL,
    hash TEXT NOT NULL,
    file TEXT NOT NULL,
    mime TEXT NOT NULL,
    duration_ms INTEGER,
    chars INTEGER NOT NULL DEFAULT 0,
    timings TEXT,
    source TEXT NOT NULL DEFAULT 'ui',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX takes_line ON takes(line_id);
  CREATE INDEX takes_hash ON takes(hash);
  CREATE TABLE lexicon (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    word TEXT NOT NULL,
    replacement TEXT NOT NULL,
    note TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    model TEXT,
    chars INTEGER NOT NULL,
    source TEXT NOT NULL,
    project_id TEXT,
    at INTEGER NOT NULL
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  /* v2: several API keys per provider (secrets stay in the keychain), and which key is resting. */
  `
  CREATE TABLE api_keys (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    label TEXT NOT NULL,
    hint TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE key_health (
    provider TEXT NOT NULL,
    key_id TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    until INTEGER NOT NULL,
    error TEXT,
    at INTEGER NOT NULL,
    PRIMARY KEY (provider, key_id, model)
  );
  ALTER TABLE usage ADD COLUMN key_id TEXT;
  `,
  /* v3: tashkeel word by word (choices, locks, Quran spans) and each engine's last result. */
  `
  ALTER TABLE lines ADD COLUMN tashkeel_doc TEXT;
  CREATE TABLE tashkeel_candidates (
    id TEXT PRIMARY KEY,
    line_id TEXT NOT NULL REFERENCES lines(id) ON DELETE CASCADE,
    engine TEXT NOT NULL,
    model TEXT NOT NULL,
    words TEXT NOT NULL,
    rejected TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    UNIQUE (line_id, engine)
  );
  `,
  /* v4: voice library (saved voices, also used as presets) and IPA pronunciations in the lexicon. */
  `
  CREATE TABLE voice_presets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    voicing TEXT NOT NULL,
    notes TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  ALTER TABLE lexicon ADD COLUMN phoneme TEXT;
  `,
  /* v5: QA results per take (audio checks, transcript, flags), and seconds for speech-to-text usage. */
  `
  ALTER TABLE takes ADD COLUMN qa TEXT;
  ALTER TABLE usage ADD COLUMN seconds REAL;
  `,
  /* v6: crowd validation (crowd.ts): where a project is published, and the last results read back. */
  `
  CREATE TABLE crowd_links (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    server TEXT NOT NULL,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    source_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    source_lang TEXT,
    approvals INTEGER NOT NULL DEFAULT 3,
    open INTEGER NOT NULL DEFAULT 1,
    published_at INTEGER,
    pulled_at INTEGER,
    results TEXT
  );
  `,
  /*
   * v7: line kinds (speech, sound effect, music), cue times for dubbing and timelines, sections
   * (chapters, scenes); webhooks and their delivery log (the signing secret is in the keychain).
   */
  `
  ALTER TABLE lines ADD COLUMN kind TEXT NOT NULL DEFAULT 'speech';
  ALTER TABLE lines ADD COLUMN start_ms INTEGER;
  ALTER TABLE lines ADD COLUMN end_ms INTEGER;
  ALTER TABLE lines ADD COLUMN section TEXT;
  CREATE TABLE webhooks (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    events TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE webhook_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    status INTEGER,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    at INTEGER NOT NULL
  );
  CREATE INDEX webhook_deliveries_hook ON webhook_deliveries(webhook_id, at);
  `,
];

let db: DatabaseSync | null = null;

export function openDb(file = path.join(dataDir(), 'rawi.db')): DatabaseSync {
  if (db) return db;
  const d = new DatabaseSync(file);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const row = d.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    d.exec('BEGIN');
    try {
      d.exec(MIGRATIONS[v] as string);
      d.exec(`PRAGMA user_version = ${v + 1}`);
      d.exec('COMMIT');
    } catch (e) {
      d.exec('ROLLBACK');
      throw e;
    }
  }
  db = d;
  return d;
}

export function closeDb(): void {
  db?.close();
  db = null;
}
