import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { currentHistory } from './history-context.ts';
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
  /*
   * v8: version history (history.ts; rows are written by the triggers below) with named checkpoints, and what
   * a request really cost: requests, lines per request, tokens, service tier and price at that time.
   * No foreign keys on history: rows are written while a project's lines cascade away.
   */
  `
  CREATE TABLE history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rev TEXT NOT NULL,
    project_id TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    key TEXT NOT NULL,
    before TEXT,
    after TEXT,
    source TEXT NOT NULL,
    action TEXT NOT NULL,
    label TEXT,
    at INTEGER NOT NULL
  );
  CREATE INDEX history_project ON history(project_id, id);
  CREATE INDEX history_rev ON history(rev);
  CREATE INDEX history_entity ON history(entity_id, id);
  CREATE TABLE checkpoints (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    history_id INTEGER NOT NULL,
    source TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  ALTER TABLE usage ADD COLUMN requests INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE usage ADD COLUMN lines INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE usage ADD COLUMN input_tokens INTEGER;
  ALTER TABLE usage ADD COLUMN output_tokens INTEGER;
  ALTER TABLE usage ADD COLUMN tier TEXT;
  ALTER TABLE usage ADD COLUMN cost REAL;
  CREATE INDEX usage_at ON usage(at);
  `,
  /*
   * v9: what the local models work out once and use again: meanings of texts and sounds as vectors (search),
   * and English versions of sound prompts.
   */
  `
  CREATE TABLE embeddings (
    model TEXT NOT NULL,
    ref TEXT NOT NULL,
    stamp TEXT NOT NULL,
    vector BLOB NOT NULL,
    PRIMARY KEY (model, ref)
  );
  CREATE TABLE sound_prompts (
    text TEXT PRIMARY KEY,
    english TEXT NOT NULL,
    engine TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  `,
];

/* ------------------------------------------------------------------- history */

/** What a version of each thing holds. Status, timestamps and the agent switch are not versioned. */
export const HISTORY_COLUMNS = {
  line: [
    'id',
    'key',
    'text',
    'tashkeel',
    'tashkeel_doc',
    'character',
    'style',
    'notes',
    'voice',
    'kind',
    'start_ms',
    'end_ms',
    'section',
    'sort',
    'approved_take_id',
  ],
  project: ['name', 'language', 'settings'],
  lexicon: ['id', 'word', 'replacement', 'phoneme', 'note', 'created_at'],
} as const;

const TAKE_COLUMNS = [
  'id',
  'provider',
  'model',
  'voice',
  'settings',
  'text_used',
  'hash',
  'file',
  'mime',
  'duration_ms',
  'chars',
  'timings',
  'source',
  'created_at',
  'qa',
];

const json = (ref: string, cols: readonly string[]) =>
  `json_object(${cols.map((c) => `'${c}', ${ref}${ref ? '.' : ''}${c}`).join(', ')})`;
const changed = (cols: readonly string[]) => cols.map((c) => `OLD.${c} IS NOT NEW.${c}`).join(' OR ');
const insert = (project: string, entity: string, id: string, key: string, before: string, after: string) =>
  `INSERT INTO main.history(rev, project_id, entity, entity_id, key, before, after, source, action, label, at)
   VALUES (rawi_rev(${project}), ${project}, '${entity}', ${id}, ${key}, ${before}, ${after},
           rawi_source(), rawi_action(), rawi_label(), CAST(unixepoch('subsec') * 1000 AS INTEGER));`;

/*
 * TEMP triggers belong to this connection, not to the file: they can call back into this process for the
 * current revision, and an older Rawi that opens the same database is not affected. A deleted line keeps its
 * takes in the snapshot, so restoring it brings its audio back. While a project is being deleted its row is
 * already gone when its lines cascade, so nothing is recorded.
 */
function recordHistory(d: DatabaseSync) {
  d.function('rawi_rev', (p) => currentHistory.rev(String(p)));
  d.function('rawi_source', () => currentHistory.source());
  d.function('rawi_action', () => currentHistory.action());
  d.function('rawi_label', () => currentHistory.label());
  const { line, project, lexicon } = HISTORY_COLUMNS;
  const gone = json('OLD', line).replace(
    /\)$/,
    `, 'takes', json((SELECT json_group_array(${json('t', TAKE_COLUMNS)}) FROM main.takes t WHERE t.line_id = OLD.id)))`,
  );
  d.exec(`
    CREATE TEMP TRIGGER history_line_add AFTER INSERT ON main.lines BEGIN
      ${insert('NEW.project_id', 'line', 'NEW.id', 'NEW.key', 'NULL', json('NEW', line))}
    END;
    CREATE TEMP TRIGGER history_line_edit AFTER UPDATE ON main.lines WHEN ${changed(line)} BEGIN
      ${insert('NEW.project_id', 'line', 'NEW.id', 'NEW.key', json('OLD', line), json('NEW', line))}
    END;
    CREATE TEMP TRIGGER history_line_remove BEFORE DELETE ON main.lines
    WHEN EXISTS (SELECT 1 FROM main.projects WHERE id = OLD.project_id) BEGIN
      ${insert('OLD.project_id', 'line', 'OLD.id', 'OLD.key', gone, 'NULL')}
    END;
    CREATE TEMP TRIGGER history_project_edit AFTER UPDATE ON main.projects WHEN ${changed(project)} BEGIN
      ${insert('NEW.id', 'project', 'NEW.id', 'NEW.name', json('OLD', project), json('NEW', project))}
    END;
    CREATE TEMP TRIGGER history_lexicon_add AFTER INSERT ON main.lexicon WHEN NEW.project_id IS NOT NULL BEGIN
      ${insert('NEW.project_id', 'lexicon', 'NEW.id', 'NEW.word', 'NULL', json('NEW', lexicon))}
    END;
    CREATE TEMP TRIGGER history_lexicon_remove BEFORE DELETE ON main.lexicon
    WHEN OLD.project_id IS NOT NULL AND EXISTS (SELECT 1 FROM main.projects WHERE id = OLD.project_id) BEGIN
      ${insert('OLD.project_id', 'lexicon', 'OLD.id', 'OLD.word', json('OLD', lexicon), 'NULL')}
    END;
  `);
}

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
  recordHistory(d);
  db = d;
  return d;
}

export function closeDb(): void {
  db?.close();
  db = null;
}
