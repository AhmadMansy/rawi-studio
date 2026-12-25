import crypto from 'node:crypto';
import fs from 'node:fs';
import { HISTORY_COLUMNS, openDb } from './db.ts';
import { getLine, getLines, getProject, listTakes, spokenText } from './engine.ts';
import { asRevision, currentHistory } from './history-context.ts';
import type { Line, Project, Source } from './types.ts';

/*
 * Version history. Every edit of a project's lines, settings and pronunciations is in the `history`
 * table (written by the triggers in db.ts) with the state before and after. From that:
 *  - a revision is what one action changed; it can be undone, and undone again (redo);
 *  - a line has versions, and any of them can be restored;
 *  - a checkpoint is a named point; the project can be compared with it or put back to it.
 * Going back is itself a new revision, so nothing is ever lost by restoring. Audio is not versioned:
 * takes are kept anyway, and a deleted line comes back with its takes.
 */

type Row = Record<string, unknown>;
type Param = string | number | null;
type Entity = keyof typeof HISTORY_COLUMNS;
type State = Record<string, unknown> | null;
const db = () => openDb();

/** Kept in step with other columns, or only for ordering: not worth showing as a change. */
const HIDDEN = new Set(['id', 'tashkeel_doc', 'sort', 'created_at', 'takes']);

export interface Revision {
  rev: string;
  /** The project was in this state after history row `id`. */
  id: number;
  at: number;
  source: Source;
  action: string;
  label: string | null;
  added: number;
  edited: number;
  removed: number;
  /** Project settings and pronunciation entries changed. */
  settings: number;
  lexicon: number;
  /** Some of the lines touched. */
  keys: string[];
  undone: boolean;
}

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface Change {
  entity: Entity;
  id: string;
  key: string;
  op: 'add' | 'edit' | 'remove';
  fields: FieldChange[];
}

export interface Checkpoint {
  id: string;
  projectId: string;
  name: string;
  historyId: number;
  source: Source;
  at: number;
  /** Things that differ between the checkpoint and now (edits that were taken back do not count). */
  changedSince: number;
}

export interface RestoreResult {
  changed: number;
  /** Left alone because they were edited again after the version being undone. */
  conflicts: { key: string; reason: string }[];
}

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
const parse = (s: unknown): State => (s ? (JSON.parse(s as string) as Record<string, unknown>) : null);

function transaction<T>(fn: () => T): T {
  const d = db();
  d.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    d.exec('COMMIT');
    return r;
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
}

/* ------------------------------------------------------------------- reading */

interface Net {
  entity: Entity;
  id: string;
  key: string;
  before: State;
  after: State;
}

/** First "before" and last "after" of each thing in some history rows, dropping what ended up unchanged. */
function net(rows: Row[]): Net[] {
  const out = new Map<string, Net>();
  for (const r of rows) {
    const k = `${r.entity}:${r.entity_id}`;
    const cur = out.get(k);
    if (cur) {
      cur.after = parse(r.after);
      cur.key = r.key as string;
    } else
      out.set(k, {
        entity: r.entity as Entity,
        id: r.entity_id as string,
        key: r.key as string,
        before: parse(r.before),
        after: parse(r.after),
      });
  }
  return [...out.values()].filter((n) => fieldsOf(n.entity, n.before, n.after).length || !n.before !== !n.after);
}

const fieldsOf = (entity: Entity, before: State, after: State): FieldChange[] =>
  HISTORY_COLUMNS[entity]
    .filter((c) => !same(before?.[c], after?.[c]))
    .map((field) => ({ field, before: before?.[field] ?? null, after: after?.[field] ?? null }));

/** Changed settings one by one (voicing.voice, export.format…), not one large JSON. */
function settingFields(before: unknown, after: unknown): FieldChange[] {
  const flat = (v: unknown, at = '', out: Record<string, unknown> = {}) => {
    if (v && typeof v === 'object' && !Array.isArray(v))
      for (const [k, x] of Object.entries(v)) flat(x, at ? `${at}.${k}` : k, out);
    else out[at] = Array.isArray(v) ? JSON.stringify(v) : v;
    return out;
  };
  const a = flat(before ? JSON.parse(before as string) : {});
  const b = flat(after ? JSON.parse(after as string) : {});
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => !same(a[k], b[k]))
    .map((field) => ({ field, before: a[field] ?? null, after: b[field] ?? null }));
}

const toChange = (n: Net): Change => ({
  entity: n.entity,
  id: n.id,
  key: n.key,
  op: !n.before ? 'add' : !n.after ? 'remove' : 'edit',
  fields: fieldsOf(n.entity, n.before, n.after)
    .filter((f) => !HIDDEN.has(f.field) && !(f.before === null && f.after === null))
    .flatMap((f) => (f.field === 'settings' ? settingFields(f.before, f.after) : [f])),
});

const rowsOfRev = (projectId: string, rev: string) =>
  db().prepare('SELECT * FROM history WHERE project_id = ? AND rev = ? ORDER BY id').all(projectId, rev) as Row[];
const rowsAfter = (projectId: string, id: number) =>
  db().prepare('SELECT * FROM history WHERE project_id = ? AND id > ? ORDER BY id').all(projectId, id) as Row[];

/** Newest history row of a project (0 when nothing was recorded yet). */
export function historyHead(projectId: string): number {
  return (
    db().prepare('SELECT coalesce(max(id), 0) AS m FROM history WHERE project_id = ?').get(projectId) as { m: number }
  ).m;
}

/**
 * Which revisions can be undone and redone, like an editor's stack: a new edit clears what could be
 * redone. Replayed from the log, so it is the same in the app, the CLI and for agents.
 */
function stacks(projectId: string): { done: string[]; undone: string[] } {
  const rows = db()
    .prepare('SELECT rev, action, label FROM history WHERE project_id = ? GROUP BY rev, action, label ORDER BY max(id)')
    .all(projectId) as { rev: string; action: string; label: string | null }[];
  const done: string[] = [];
  let undone: string[] = [];
  for (const r of rows) {
    if (r.action === 'undo' && r.label) {
      const i = done.lastIndexOf(r.label);
      if (i >= 0) undone.push(...done.splice(i, 1));
    } else if (r.action === 'redo' && r.label) {
      undone = undone.filter((x) => x !== r.label);
      done.push(r.label);
    } else {
      done.push(r.rev);
      undone = [];
    }
  }
  return { done, undone };
}

export function listRevisions(
  projectId: string,
  o: { limit?: number; before?: number; key?: string } = {},
): Revision[] {
  const p = getProject(projectId);
  const args: Param[] = [p.id];
  let where = 'project_id = ?';
  if (o.key) {
    where += " AND rev IN (SELECT rev FROM history WHERE project_id = ? AND entity = 'line' AND key = ?)";
    args.push(p.id, o.key);
  }
  const lines = (test: string) => `count(DISTINCT CASE WHEN entity = 'line' AND ${test} THEN entity_id END)`;
  const rows = db()
    .prepare(
      `SELECT rev, max(id) AS id, max(at) AS at, min(source) AS source, min(action) AS action, min(label) AS label,
              ${lines('before IS NULL')} AS added, ${lines('after IS NULL')} AS removed,
              ${lines('before IS NOT NULL AND after IS NOT NULL')} AS edited,
              sum(entity = 'project') AS settings, sum(entity = 'lexicon') AS lexicon
       FROM history WHERE ${where} GROUP BY rev ${o.before ? 'HAVING max(id) < ?' : ''} ORDER BY id DESC LIMIT ?`,
    )
    .all(...args, ...(o.before ? [o.before] : []), Math.min(o.limit ?? 50, 500)) as Row[];
  const gone = new Set(stacks(p.id).undone);
  const keys = db().prepare(
    "SELECT DISTINCT key FROM history WHERE rev = ? AND project_id = ? AND entity = 'line' ORDER BY id LIMIT 4",
  );
  return rows.map((r) => ({
    rev: r.rev as string,
    id: r.id as number,
    at: r.at as number,
    source: r.source as Source,
    action: r.action as string,
    label: (r.label as string | null) ?? null,
    added: r.added as number,
    edited: r.edited as number,
    removed: r.removed as number,
    settings: r.settings as number,
    lexicon: r.lexicon as number,
    keys: (keys.all(r.rev as string, p.id) as { key: string }[]).map((k) => k.key),
    undone: gone.has(r.rev as string),
  }));
}

/** What one revision changed, field by field. */
export function revisionChanges(projectId: string, rev: string, limit = 500): Change[] {
  const rows = rowsOfRev(getProject(projectId).id, rev);
  if (!rows.length) throw new Error(`No revision ${rev} in this project.`);
  return net(rows).slice(0, limit).map(toChange);
}

export interface LineVersion {
  /** History row: pass it to restoreLine. */
  id: number;
  at: number;
  source: Source;
  action: string;
  text: string;
  tashkeel: string | null;
  fields: FieldChange[];
  /** The line as it is now. */
  current: boolean;
}

/** Versions of a line, newest first. */
export function lineVersions(lineId: string): LineVersion[] {
  const line = getLine(lineId);
  const rows = db()
    .prepare("SELECT * FROM history WHERE entity = 'line' AND entity_id = ? AND project_id = ? ORDER BY id")
    .all(line.id, line.projectId) as Row[];
  const now = snapshot('line', line.id);
  const versions: LineVersion[] = [];
  const push = (r: Row, state: State, fields: FieldChange[], id: number) => {
    if (state)
      versions.push({
        id,
        at: r.at as number,
        source: r.source as Source,
        action: r.action as string,
        text: String(state.text ?? ''),
        tashkeel: (state.tashkeel as string | null) ?? null,
        fields: fields.filter((f) => !HIDDEN.has(f.field)),
        current: false,
      });
  };
  // Lines older than the history start with the state before their first recorded edit.
  const first = rows[0];
  if (first?.before) push({ ...first, action: 'original' }, parse(first.before), [], -(first.id as number));
  for (const r of rows) {
    const [before, after] = [parse(r.before), parse(r.after)];
    const fields = fieldsOf('line', before, after);
    if (before && !fields.some((f) => !HIDDEN.has(f.field))) continue;
    push(r, after, before ? fields : [], r.id as number);
  }
  const last = versions.at(-1);
  if (last && now && same(now.text, last.text) && same(now.tashkeel, last.tashkeel)) last.current = true;
  return versions.reverse();
}

/* ------------------------------------------------------------------- writing */

function snapshot(entity: Entity, id: string): State {
  const table = { line: 'lines', project: 'projects', lexicon: 'lexicon' }[entity];
  const r = db()
    .prepare(`SELECT ${HISTORY_COLUMNS[entity].join(', ')} FROM ${table} WHERE id = ?`)
    .get(id) as Row | undefined;
  return r ? { ...r } : null;
}

const val = (v: unknown): Param => (v === undefined || v === null ? null : (v as Param));
const takeExists = (id: unknown, lineId: string) =>
  Boolean(id && db().prepare('SELECT 1 FROM takes WHERE id = ? AND line_id = ?').get(val(id), lineId));

/** The status that fits a restored line: its approval, a take of the words it has now, or none. */
function fixStatus(p: Project, id: string, spokenChanged: boolean) {
  const line = getLine(id);
  let status = line.status;
  if (line.approvedTakeId) status = 'approved';
  else if (spokenChanged || status === 'approved') {
    const text = spokenText(p, line);
    status = listTakes(id).some((t) => t.textUsed === text) ? 'generated' : 'draft';
  }
  db().prepare('UPDATE lines SET status = ?, updated_at = ? WHERE id = ?').run(status, Date.now(), id);
}

function writeLine(
  p: Project,
  id: string,
  key: string,
  fields: Record<string, unknown>,
  exists: boolean,
): string | null {
  const d = db();
  const cols = HISTORY_COLUMNS.line.filter((c) => c !== 'id' && c in fields);
  if (exists) {
    const spoken = ['text', 'tashkeel', 'kind'].some((c) => c in fields);
    const f = { ...fields };
    if (f.approved_take_id && !takeExists(f.approved_take_id, id)) f.approved_take_id = null;
    d.prepare(`UPDATE lines SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(
      ...cols.map((c) => val(f[c])),
      id,
    );
    if ('text' in fields) d.prepare('DELETE FROM tashkeel_candidates WHERE line_id = ?').run(id);
    fixStatus(p, id, spoken);
    return null;
  }
  if (d.prepare('SELECT 1 FROM lines WHERE project_id = ? AND key = ?').get(p.id, key)) return 'the key is in use';
  d.prepare(
    `INSERT INTO lines(id, project_id, updated_at, ${cols.join(', ')}) VALUES (?, ?, ?${', ?'.repeat(cols.length)})`,
  ).run(id, p.id, Date.now(), ...cols.map((c) => (c === 'approved_take_id' ? null : val(fields[c]))));
  // Its takes as they were when it was last deleted, when their audio is still on disk.
  const deleted = d
    .prepare("SELECT before FROM history WHERE entity = 'line' AND entity_id = ? AND after IS NULL ORDER BY id DESC")
    .get(id) as Row | undefined;
  for (const t of (parse(deleted?.before)?.takes as Row[] | undefined) ?? []) {
    if (!fs.existsSync(String(t.file))) continue;
    const tc = Object.keys(t);
    d.prepare(`INSERT OR IGNORE INTO takes(line_id, ${tc.join(', ')}) VALUES (?${', ?'.repeat(tc.length)})`).run(
      id,
      ...tc.map((c) => val(t[c])),
    );
  }
  if (takeExists(fields.approved_take_id, id))
    d.prepare('UPDATE lines SET approved_take_id = ? WHERE id = ?').run(val(fields.approved_take_id), id);
  fixStatus(p, id, true);
  return null;
}

/** Put one thing into a state (null = gone). An edit may name only the columns that should change. */
function write(p: Project, n: { entity: Entity; id: string; key: string }, target: State): string | null {
  const d = db();
  const cur = snapshot(n.entity, n.id);
  if (!target) {
    if (n.entity === 'line') d.prepare('DELETE FROM lines WHERE id = ?').run(n.id);
    if (n.entity === 'lexicon') d.prepare('DELETE FROM lexicon WHERE id = ?').run(n.id);
    return null;
  }
  if (n.entity === 'line') return writeLine(p, n.id, String(target.key ?? n.key), target, Boolean(cur));
  if (n.entity === 'lexicon') {
    d.prepare(
      `INSERT OR IGNORE INTO lexicon(project_id, ${HISTORY_COLUMNS.lexicon.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(p.id, ...HISTORY_COLUMNS.lexicon.map((c) => val(target[c])));
    return null;
  }
  const next = { ...cur, ...target };
  // A name another project took in the meantime stays theirs.
  if (d.prepare('SELECT 1 FROM projects WHERE lower(name) = lower(?) AND id <> ?').get(val(next.name), p.id))
    next.name = cur?.name;
  d.prepare('UPDATE projects SET name = ?, language = ?, settings = ? WHERE id = ?').run(
    val(next.name),
    val(next.language),
    val(next.settings),
    p.id,
  );
  return null;
}

const touch = (id: string) => db().prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(Date.now(), id);

/** Take back (or, reversed, apply again) what a revision changed, leaving later edits alone unless forced. */
function apply(p: Project, changes: Net[], reverse: boolean, force: boolean): RestoreResult {
  const conflicts: RestoreResult['conflicts'] = [];
  let changed = 0;
  // Removals first: a restored line may need the key of one that goes away.
  const target = (n: Net) => (reverse ? n.after : n.before);
  for (const n of [...changes].sort((a, b) => Number(Boolean(target(a))) - Number(Boolean(target(b))))) {
    const from = reverse ? n.before : n.after;
    const to = target(n);
    const cur = snapshot(n.entity, n.id);
    let goal: State = to;
    if (from && to) {
      if (!cur) {
        conflicts.push({ key: n.key, reason: 'it was deleted later' });
        continue;
      }
      const fields = fieldsOf(n.entity, from, to);
      if (!force && fields.some((f) => !same(cur[f.field], f.before))) {
        conflicts.push({ key: n.key, reason: 'it was edited again later' });
        continue;
      }
      goal = Object.fromEntries(fields.map((f) => [f.field, f.after]));
    } else if (!to) {
      if (!cur) continue;
      if (!force && fieldsOf(n.entity, from, cur).some((f) => f.field !== 'sort')) {
        conflicts.push({ key: n.key, reason: 'it was edited again later' });
        continue;
      }
    } else if (cur) continue;
    const why = write(p, n, goal);
    if (why) conflicts.push({ key: n.key, reason: why });
    else changed++;
  }
  touch(p.id);
  return { changed, conflicts };
}

/** Undo one revision, wherever it is in the history. Lines edited again since are left and reported. */
export function undoRevision(projectId: string, rev: string, force = false): RestoreResult {
  const p = getProject(projectId);
  const changes = net(rowsOfRev(p.id, rev));
  if (!changes.length) throw new Error('This revision has nothing to undo.');
  return asRevision({ action: 'undo', label: rev }, () => transaction(() => apply(p, changes, false, force)));
}

function step(projectId: string, dir: 'undo' | 'redo'): (RestoreResult & { rev: string }) | null {
  const p = getProject(projectId);
  const s = stacks(p.id);
  for (const rev of (dir === 'undo' ? s.done : s.undone).reverse()) {
    const changes = net(rowsOfRev(p.id, rev));
    if (!changes.length) continue;
    const r = asRevision({ action: dir, label: rev }, () => transaction(() => apply(p, changes, dir === 'redo', true)));
    if (r.changed) return { ...r, rev };
  }
  return null;
}

/** Undo the last revision that is still in effect; null when there is none. */
export const undoLast = (projectId: string) => step(projectId, 'undo');
/** Apply the last undone revision again; null when there is none. */
export const redoLast = (projectId: string) => step(projectId, 'redo');

export function undoState(projectId: string): { canUndo: boolean; canRedo: boolean } {
  const s = stacks(getProject(projectId).id);
  return { canUndo: s.done.length > 0, canRedo: s.undone.length > 0 };
}

/** Put the whole project back to how it was after history row `historyId`. */
export function restoreTo(projectId: string, historyId: number, label?: string): RestoreResult {
  const p = getProject(projectId);
  const changes = net(rowsAfter(p.id, historyId));
  if (!changes.length) return { changed: 0, conflicts: [] };
  return asRevision({ action: 'restore', label }, () => transaction(() => apply(p, changes, false, true)));
}

/** Put one line back to one of its versions (lineVersions). */
export function restoreLine(lineId: string, versionId: number): Line {
  const line = getLine(lineId);
  const r = db()
    .prepare("SELECT * FROM history WHERE id = ? AND entity = 'line' AND entity_id = ?")
    .get(Math.abs(versionId), lineId) as Row | undefined;
  const state = parse(versionId < 0 ? r?.before : r?.after);
  if (!state) throw new Error('No such version of this line.');
  const p = getProject(line.projectId);
  const goal = Object.fromEntries(
    fieldsOf('line', snapshot('line', lineId), state)
      .filter((f) => f.field !== 'sort')
      .map((f) => [f.field, f.after]),
  );
  if (Object.keys(goal).length)
    asRevision({ action: 'restoreLine', label: line.key }, () =>
      transaction(() => {
        write(p, { entity: 'line', id: line.id, key: line.key }, goal);
        touch(p.id);
      }),
    );
  return getLine(lineId);
}

/* --------------------------------------------------------------- checkpoints */

const toCheckpoint = (r: Row): Checkpoint => ({
  id: r.id as string,
  projectId: r.project_id as string,
  name: r.name as string,
  historyId: r.history_id as number,
  source: r.source as Source,
  at: r.at as number,
  changedSince: net(rowsAfter(r.project_id as string, r.history_id as number)).length,
});

export function listCheckpoints(projectId: string): Checkpoint[] {
  return (
    db()
      .prepare('SELECT * FROM checkpoints WHERE project_id = ? ORDER BY at DESC')
      .all(getProject(projectId).id) as Row[]
  ).map(toCheckpoint);
}

/** Name the state the project is in now ("v1.0 sent to the client"). */
export function createCheckpoint(projectId: string, name: string): Checkpoint {
  const p = getProject(projectId);
  const n = name.trim();
  if (!n) throw new Error('Name the checkpoint.');
  const id = crypto.randomUUID();
  db()
    .prepare('INSERT INTO checkpoints(id, project_id, name, history_id, source, at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, p.id, n, historyHead(p.id), currentHistory.source(), Date.now());
  return getCheckpoint(p.id, id);
}

/** By id, or by name (the newest with that name). */
export function getCheckpoint(projectId: string, idOrName: string): Checkpoint {
  const r = db()
    .prepare('SELECT * FROM checkpoints WHERE project_id = ? AND (id = ? OR lower(name) = lower(?)) ORDER BY at DESC')
    .get(getProject(projectId).id, idOrName, idOrName) as Row | undefined;
  if (!r) throw new Error(`No checkpoint "${idOrName}".`);
  return toCheckpoint(r);
}

export function deleteCheckpoint(projectId: string, idOrName: string): void {
  db().prepare('DELETE FROM checkpoints WHERE id = ?').run(getCheckpoint(projectId, idOrName).id);
}

/** Everything that differs between a point in the history and now. */
export function changesSince(projectId: string, historyId: number, limit = 1000): Change[] {
  return net(rowsAfter(getProject(projectId).id, historyId))
    .slice(0, limit)
    .map(toChange);
}

/** Keys of lines that are new or say something else than at a checkpoint: what to generate or export again. */
export function changedKeysSince(projectId: string, historyId: number): string[] {
  const keys = new Set(
    changesSince(projectId, historyId, Number.POSITIVE_INFINITY)
      .filter((c) => c.entity === 'line' && c.op !== 'remove')
      .map((c) => c.key),
  );
  return getLines(projectId)
    .map((l) => l.key)
    .filter((k) => keys.has(k));
}

export const restoreCheckpoint = (projectId: string, idOrName: string): RestoreResult => {
  const c = getCheckpoint(projectId, idOrName);
  return restoreTo(projectId, c.historyId, c.name);
};
