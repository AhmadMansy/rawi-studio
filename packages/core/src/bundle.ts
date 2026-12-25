import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HISTORY_COLUMNS, openDb } from './db.ts';
import { createProject, getProject, listLexicon } from './engine.ts';
import { takesDir } from './paths.ts';
import type { Project, ProjectSettings } from './types.ts';
import { readZip, writeZip, zipData } from './zip.ts';

/*
 * A project as one file (.rawi), to back it up, move it to another computer or hand it to someone. It is a
 * zip: project.json (settings, lines, pronunciations, takes) and audio/<take>.<ext>. API keys are never in
 * it, and neither are folders of this computer. Opening one always makes a new project.
 */

type Row = Record<string, unknown>;
type Param = string | number | null;
const FORMAT = 'rawi-project';
const VERSION = 1;
const AUDIO = new Set(['mp3', 'wav', 'ogg', 'opus', 'm4a', 'flac', 'aac']);
const LINE_COLUMNS = [...HISTORY_COLUMNS.line, 'status'];
const TAKE_COLUMNS = [
  'id',
  'line_id',
  'provider',
  'model',
  'voice',
  'settings',
  'text_used',
  'hash',
  'mime',
  'duration_ms',
  'chars',
  'timings',
  'source',
  'created_at',
  'qa',
];

export interface BundleOptions {
  /** approved (default): only the approved takes, or the newest of a line without one. all: every take. none: text only. */
  takes?: 'all' | 'approved' | 'none';
}

export interface BundleResult {
  file: string;
  bytes: number;
  lines: number;
  takes: number;
}

/** Settings without the folders and files of this computer. */
function portable(s: ProjectSettings): Partial<ProjectSettings> {
  const { translatedFrom: _t, ...rest } = structuredClone(s);
  delete rest.export.dir;
  delete rest.export.manifestPath;
  if (rest.assemble) {
    delete rest.assemble.out;
    delete rest.assemble.bedFile;
  }
  return rest;
}

export function exportBundle(projectId: string, file: string, o: BundleOptions = {}): BundleResult {
  const p = getProject(projectId);
  const d = openDb();
  const which = o.takes ?? 'approved';
  const lines = d
    .prepare(`SELECT ${LINE_COLUMNS.join(', ')} FROM lines WHERE project_id = ? ORDER BY sort, key`)
    .all(p.id) as Row[];
  const all =
    which === 'none'
      ? []
      : (d
          .prepare(
            `SELECT t.file, ${TAKE_COLUMNS.map((c) => `t.${c}`).join(', ')} FROM takes t JOIN lines l ON l.id = t.line_id
             WHERE l.project_id = ? ORDER BY t.created_at DESC`,
          )
          .all(p.id) as Row[]);
  const approved = new Map(lines.map((l) => [l.id, l.approved_take_id]));
  const newest = new Set<unknown>();
  const takes = all.filter((t) => {
    if (!fs.existsSync(t.file as string)) return false;
    if (which === 'all') return true;
    const a = approved.get(t.line_id);
    if (a) return a === t.id;
    if (newest.has(t.line_id)) return false;
    newest.add(t.line_id);
    return true;
  });
  const audio = (t: Row) => `audio/${t.id}${path.extname(t.file as string).toLowerCase()}`;
  const doc = {
    format: FORMAT,
    version: VERSION,
    project: { name: p.name, language: p.language, settings: portable(p.settings) },
    // Global pronunciations travel as the project's own, so it sounds the same elsewhere.
    lexicon: listLexicon(p.id).map(({ word, replacement, phoneme, note }) => ({ word, replacement, phoneme, note })),
    lines,
    takes: takes.map(({ file: _f, ...t }) => ({
      ...t,
      // An imported clip remembers the path it came from.
      settings: JSON.stringify({ ...JSON.parse(t.settings as string), from: undefined }),
      audio: audio({ ...t, file: _f }),
    })),
  };
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const bytes = writeZip(file, [
    { name: 'project.json', data: () => Buffer.from(JSON.stringify(doc, null, 1)), deflate: true },
    ...takes.map((t) => ({ name: audio(t), data: () => fs.readFileSync(t.file as string) })),
  ]);
  return { file, bytes, lines: lines.length, takes: takes.length };
}

function freeName(name: string): string {
  const taken = new Set(
    (openDb().prepare('SELECT lower(name) AS n FROM projects').all() as { n: string }[]).map((r) => r.n),
  );
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} (${i})`.toLowerCase())) return `${name} (${i})`;
}

const cell = (v: unknown): Param =>
  v === undefined || v === null ? null : typeof v === 'string' || typeof v === 'number' ? v : JSON.stringify(v);

/** Open a bundle as a new project; its name gets a number when it is taken. */
export function importBundle(
  file: string,
  o: { name?: string } = {},
): { project: Project; lines: number; takes: number } {
  const buf = fs.readFileSync(file);
  const bad = new Error('This is not a Rawi project file.');
  let zip: ReturnType<typeof readZip>;
  let doc: {
    format?: string;
    version?: number;
    project: { name: string; language: string; settings: ProjectSettings };
    lexicon?: { word: string; replacement: string; phoneme: string | null; note: string | null }[];
    lines: Row[];
    takes?: Row[];
  };
  try {
    zip = readZip(buf);
    const e = zip.get('project.json');
    if (!e) throw bad;
    doc = JSON.parse(zipData(buf, e, 256 * 1024 * 1024).toString('utf8'));
  } catch {
    throw bad;
  }
  if (doc.format !== FORMAT || !doc.project?.name || !Array.isArray(doc.lines)) throw bad;
  if ((doc.version ?? 0) > VERSION)
    throw new Error('This file was made by a newer Rawi Studio. Update the app to open it.');

  const project = createProject({
    name: freeName(o.name?.trim() || String(doc.project.name)),
    language: String(doc.project.language ?? 'ar'),
    settings: doc.project.settings
      ? portable({ ...doc.project.settings, export: { ...doc.project.settings.export } })
      : undefined,
  });
  const d = openDb();
  const dir = takesDir(project.id);
  const lineIds = new Map<unknown, string>();
  const takeIds = new Map<unknown, string>();
  const now = Date.now();
  let takes = 0;
  d.exec('BEGIN');
  try {
    const cols = LINE_COLUMNS.filter((c) => c !== 'id' && c !== 'approved_take_id');
    const addLine = d.prepare(
      `INSERT INTO lines(id, project_id, updated_at, ${cols.join(', ')}) VALUES (?, ?, ?${', ?'.repeat(cols.length)})`,
    );
    const defaults: Row = { text: '', status: 'draft', kind: 'speech', sort: 0 };
    for (const l of doc.lines) {
      const id = crypto.randomUUID();
      lineIds.set(l.id, id);
      addLine.run(id, project.id, now, ...cols.map((c) => cell(l[c] ?? defaults[c])));
    }
    const addTake = d.prepare(
      `INSERT INTO takes(file, ${TAKE_COLUMNS.join(', ')}) VALUES (?${', ?'.repeat(TAKE_COLUMNS.length)})`,
    );
    for (const t of doc.takes ?? []) {
      const line = lineIds.get(t.line_id);
      const entry = zip.get(String(t.audio));
      const ext = path.extname(String(t.audio)).slice(1).toLowerCase();
      // Names inside the file are only used to find the entry; what is written here is named by Rawi.
      if (!line || !entry || !AUDIO.has(ext)) continue;
      const id = crypto.randomUUID();
      const out = path.join(dir, `${id}.${ext}`);
      fs.writeFileSync(out, zipData(buf, entry));
      takeIds.set(t.id, id);
      addTake.run(out, ...TAKE_COLUMNS.map((c) => (c === 'id' ? id : c === 'line_id' ? line : cell(t[c]))));
      takes++;
    }
    const approve = d.prepare('UPDATE lines SET approved_take_id = ?, status = ? WHERE id = ?');
    const has = d.prepare('SELECT 1 FROM takes WHERE line_id = ?');
    for (const l of doc.lines) {
      const id = lineIds.get(l.id) as string;
      const take = takeIds.get(l.approved_take_id) ?? null;
      const status = take
        ? 'approved'
        : !has.get(id)
          ? 'draft'
          : l.status === 'approved'
            ? 'generated'
            : cell(l.status);
      approve.run(take, status ?? 'draft', id);
    }
    const addWord = d.prepare(
      'INSERT INTO lexicon(id, project_id, word, replacement, phoneme, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    for (const w of doc.lexicon ?? [])
      if (w.word)
        addWord.run(
          crypto.randomUUID(),
          project.id,
          cell(w.word),
          cell(w.replacement) ?? '',
          cell(w.phoneme),
          cell(w.note),
          now,
        );
    // The file's contents are where this project starts: undo must not empty it.
    d.prepare('DELETE FROM history WHERE project_id = ?').run(project.id);
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    d.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return { project: getProject(project.id), lines: lineIds.size, takes };
}
