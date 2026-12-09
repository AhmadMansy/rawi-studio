import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { durationMs, extOf, processAudio } from './audio.ts';
import { openDb } from './db.ts';
import { type FieldMapping, type ImportFormat, parseScript, type ScriptLine } from './importers.ts';
import { takesDir } from './paths.ts';
import { KEY_SERVICES, keyOwner, ProviderError, provider } from './providers/index.ts';
import { activeKeys, clearKeyHealth, keyHealth, keySecret, listKeys, markKey, restingUntil } from './secrets.ts';
import type { ExportProfile, Line, LineStatus, Project, ProjectSettings, Source, Take, Voicing } from './types.ts';

const now = () => Date.now();
const uid = () => crypto.randomUUID();
const db = () => openDb();
type Row = Record<string, unknown>;
type Param = string | number | null;

/* ------------------------------------------------------------------ settings */

export interface AppSettings {
  /** Guardrails for generation requested over MCP. */
  'mcp.maxCharsPerCall': number;
  'mcp.maxCharsPerDay': number;
  /** Optional price per 1,000 characters, per provider, to turn characters into money. */
  pricing: Record<string, number>;
  concurrency: number;
  uiLanguage: 'ar' | 'en';
  /** A transcript that matches less of the script than this (0–1) is flagged. */
  'qa.minScore': number;
  /** Speech-to-text over MCP: most seconds of audio per call. */
  'mcp.maxSttSecondsPerCall': number;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  'mcp.maxCharsPerCall': 6000,
  'mcp.maxCharsPerDay': 40000,
  pricing: {},
  concurrency: 3,
  uiLanguage: 'ar',
  'qa.minScore': 0.85,
  'mcp.maxSttSecondsPerCall': 600,
};

export function getAppSettings(): AppSettings {
  const rows = db().prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const out: Row = { ...DEFAULT_APP_SETTINGS };
  for (const r of rows) out[r.key] = JSON.parse(r.value);
  return out as unknown as AppSettings;
}

export function setAppSettings(patch: Partial<AppSettings>): AppSettings {
  const st = db().prepare(
    'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  for (const [k, v] of Object.entries(patch)) st.run(k, JSON.stringify(v));
  return getAppSettings();
}

/* ------------------------------------------------------------------ projects */

export function defaultProjectSettings(): ProjectSettings {
  return {
    voicing: { provider: 'gemini', model: 'gemini-3.8-flash-tts', voice: 'Leda', style: '' },
    cast: {},
    export: {
      pattern: '{key}.{ext}',
      format: 'mp3',
      bitrateKbps: 64,
      sampleRate: 24000,
      mono: true,
      trimSilence: true,
      loudnessLufs: -16,
      only: 'latest',
      manifest: 'json',
    },
  };
}

const toProject = (r: Row): Project => {
  const stored = JSON.parse(r.settings as string) as Partial<ProjectSettings>;
  const def = defaultProjectSettings();
  return {
    id: r.id as string,
    name: r.name as string,
    language: r.language as string,
    settings: {
      voicing: { ...def.voicing, ...(stored.voicing ?? {}) },
      cast: stored.cast ?? {},
      export: { ...def.export, ...(stored.export ?? {}) },
    },
    mcpEnabled: Boolean(r.mcp_enabled),
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number,
  };
};

export interface ProjectSummary extends Project {
  lineCount: number;
  approvedCount: number;
}

export function listProjects(): ProjectSummary[] {
  const rows = db()
    .prepare(
      `SELECT p.*, (SELECT count(*) FROM lines l WHERE l.project_id = p.id) AS line_count,
              (SELECT count(*) FROM lines l WHERE l.project_id = p.id AND l.status = 'approved') AS approved_count
       FROM projects p ORDER BY p.updated_at DESC`,
    )
    .all() as Row[];
  return rows.map((r) => ({
    ...toProject(r),
    lineCount: r.line_count as number,
    approvedCount: r.approved_count as number,
  }));
}

/** Find a project by id or (case-insensitive) name. */
export function getProject(idOrName: string): Project {
  const r = db().prepare('SELECT * FROM projects WHERE id = ? OR lower(name) = lower(?)').get(idOrName, idOrName) as
    | Row
    | undefined;
  if (!r) throw new Error(`No project "${idOrName}".`);
  return toProject(r);
}

export function createProject(input: {
  name: string;
  language?: string;
  settings?: Partial<ProjectSettings>;
}): Project {
  const name = input.name.trim();
  if (!name) throw new Error('A project needs a name.');
  if (db().prepare('SELECT 1 FROM projects WHERE lower(name) = lower(?)').get(name))
    throw new Error(`A project named "${name}" already exists.`);
  const id = uid();
  const def = defaultProjectSettings();
  const settings: ProjectSettings = {
    voicing: { ...def.voicing, ...(input.settings?.voicing ?? {}) },
    cast: input.settings?.cast ?? {},
    export: { ...def.export, ...(input.settings?.export ?? {}) },
  };
  db()
    .prepare('INSERT INTO projects(id, name, language, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, name, input.language ?? 'ar', JSON.stringify(settings), now(), now());
  return getProject(id);
}

export interface ProjectPatch {
  name?: string;
  language?: string;
  mcpEnabled?: boolean;
  voicing?: Partial<Voicing>;
  cast?: Record<string, Partial<Voicing>>;
  export?: Partial<ExportProfile>;
}

export function updateProject(idOrName: string, patch: ProjectPatch): Project {
  const p = getProject(idOrName);
  const settings: ProjectSettings = {
    voicing: { ...p.settings.voicing, ...(patch.voicing ?? {}) },
    cast: patch.cast ?? p.settings.cast,
    export: { ...p.settings.export, ...(patch.export ?? {}) },
  };
  db()
    .prepare('UPDATE projects SET name = ?, language = ?, mcp_enabled = ?, settings = ?, updated_at = ? WHERE id = ?')
    .run(
      patch.name?.trim() || p.name,
      patch.language ?? p.language,
      Number(patch.mcpEnabled ?? p.mcpEnabled),
      JSON.stringify(settings),
      now(),
      p.id,
    );
  return getProject(p.id);
}

export function deleteProject(idOrName: string): void {
  const p = getProject(idOrName);
  db().prepare('DELETE FROM projects WHERE id = ?').run(p.id);
  fs.rmSync(takesDir(p.id), { recursive: true, force: true });
}

function touch(projectId: string) {
  db().prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now(), projectId);
}

/** Cheap change counter so a UI can refresh when the CLI or MCP edits the project. */
export function revision(projectId: string): string {
  const r = db()
    .prepare(
      `SELECT (SELECT updated_at FROM projects WHERE id = ?) AS p,
              (SELECT coalesce(max(updated_at), 0) FROM lines WHERE project_id = ?) AS l,
              (SELECT count(*) FROM takes t JOIN lines l ON l.id = t.line_id WHERE l.project_id = ?) AS t`,
    )
    .get(projectId, projectId, projectId) as Row;
  return `${r.p}:${r.l}:${r.t}`;
}

/* --------------------------------------------------------------------- lines */

const toLine = (r: Row): Line => ({
  id: r.id as string,
  projectId: r.project_id as string,
  key: r.key as string,
  text: r.text as string,
  tashkeel: (r.tashkeel as string | null) ?? null,
  character: (r.character as string | null) ?? null,
  style: (r.style as string | null) ?? null,
  notes: (r.notes as string | null) ?? null,
  voice: r.voice ? JSON.parse(r.voice as string) : null,
  status: r.status as LineStatus,
  approvedTakeId: (r.approved_take_id as string | null) ?? null,
  sort: r.sort as number,
  updatedAt: r.updated_at as number,
});

export interface LineFilter {
  keys?: string[];
  status?: LineStatus[];
  search?: string;
  limit?: number;
  offset?: number;
}

export function getLines(projectId: string, f: LineFilter = {}): Line[] {
  const p = getProject(projectId);
  const where = ['project_id = ?'];
  const args: Param[] = [p.id];
  if (f.keys?.length) {
    where.push(`key IN (${f.keys.map(() => '?').join(',')})`);
    args.push(...f.keys);
  }
  if (f.status?.length) {
    where.push(`status IN (${f.status.map(() => '?').join(',')})`);
    args.push(...f.status);
  }
  if (f.search) {
    where.push('(key LIKE ? OR text LIKE ? OR tashkeel LIKE ?)');
    args.push(`%${f.search}%`, `%${f.search}%`, `%${f.search}%`);
  }
  const sql = `SELECT * FROM lines WHERE ${where.join(' AND ')} ORDER BY sort, key LIMIT ? OFFSET ?`;
  return (
    db()
      .prepare(sql)
      .all(...args, f.limit ?? 1_000_000, f.offset ?? 0) as Row[]
  ).map(toLine);
}

export function getLine(lineId: string): Line {
  const r = db().prepare('SELECT * FROM lines WHERE id = ?').get(lineId) as Row | undefined;
  if (!r) throw new Error(`No line ${lineId}`);
  return toLine(r);
}

export interface LineInput extends ScriptLine {
  tashkeel?: string | null;
  voiceOverride?: Partial<Voicing> | null;
}

/**
 * Insert or update lines by key. Changing what is spoken (text or tashkeel) moves the
 * line back to draft and drops its approval, so stale audio is never exported.
 */
export function upsertLines(
  projectId: string,
  input: LineInput[],
): { added: number; updated: number; unchanged: number } {
  const d = db();
  const p = getProject(projectId);
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  const maxSort = (
    d.prepare('SELECT coalesce(max(sort), -1) AS m FROM lines WHERE project_id = ?').get(p.id) as { m: number }
  ).m;
  let sort = maxSort + 1;
  d.exec('BEGIN');
  try {
    for (const l of input) {
      const key = String(l.key ?? '').trim();
      if (!key) continue;
      const old = d.prepare('SELECT * FROM lines WHERE project_id = ? AND key = ?').get(p.id, key) as Row | undefined;
      if (!old) {
        d.prepare(
          `INSERT INTO lines(id, project_id, key, text, tashkeel, character, style, notes, voice, sort, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          uid(),
          p.id,
          key,
          l.text ?? '',
          l.tashkeel ?? null,
          l.character ?? null,
          l.style ?? null,
          l.notes ?? null,
          l.voiceOverride ? JSON.stringify(l.voiceOverride) : null,
          sort++,
          now(),
        );
        added++;
        continue;
      }
      const cur = toLine(old);
      const next = {
        text: l.text ?? cur.text,
        tashkeel: l.tashkeel !== undefined ? l.tashkeel : cur.tashkeel,
        character: l.character !== undefined ? l.character : cur.character,
        style: l.style !== undefined ? l.style : cur.style,
        notes: l.notes !== undefined ? l.notes : cur.notes,
        voice: l.voiceOverride !== undefined ? l.voiceOverride : cur.voice,
      };
      const same =
        next.text === cur.text &&
        next.tashkeel === cur.tashkeel &&
        next.character === cur.character &&
        next.style === cur.style &&
        next.notes === cur.notes &&
        JSON.stringify(next.voice) === JSON.stringify(cur.voice);
      if (same) {
        unchanged++;
        continue;
      }
      const spokenChanged = next.text !== cur.text || next.tashkeel !== cur.tashkeel;
      // Word-by-word tashkeel and engine results belong to the old words.
      if (next.text !== cur.text) {
        d.prepare('UPDATE lines SET tashkeel_doc = NULL WHERE id = ?').run(cur.id);
        d.prepare('DELETE FROM tashkeel_candidates WHERE line_id = ?').run(cur.id);
      }
      d.prepare(
        `UPDATE lines SET text = ?, tashkeel = ?, character = ?, style = ?, notes = ?, voice = ?, status = ?,
         approved_take_id = ?, updated_at = ? WHERE id = ?`,
      ).run(
        next.text,
        next.tashkeel ?? null,
        next.character ?? null,
        next.style ?? null,
        next.notes ?? null,
        next.voice ? JSON.stringify(next.voice) : null,
        spokenChanged ? 'draft' : cur.status,
        spokenChanged ? null : cur.approvedTakeId,
        now(),
        cur.id,
      );
      updated++;
    }
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  touch(p.id);
  return { added, updated, unchanged };
}

export function deleteLines(projectId: string, keys: string[]): number {
  const p = getProject(projectId);
  let n = 0;
  for (const k of keys)
    n += Number(db().prepare('DELETE FROM lines WHERE project_id = ? AND key = ?').run(p.id, k).changes);
  touch(p.id);
  return n;
}

export function importScript(
  projectId: string,
  content: string,
  opts: { format?: ImportFormat; mapping?: FieldMapping; fileName?: string } = {},
): { parsed: number; added: number; updated: number; unchanged: number } {
  const lines = parseScript(content, opts.format ?? 'auto', opts.mapping ?? {}, opts.fileName);
  return { parsed: lines.length, ...upsertLines(projectId, lines) };
}

export function setLineStatus(lineId: string, status: LineStatus): Line {
  db().prepare('UPDATE lines SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), lineId);
  return getLine(lineId);
}

/* ------------------------------------------------------------------- lexicon */

export interface LexiconEntry {
  id: string;
  projectId: string | null;
  word: string;
  /** Text sent instead of the word; empty keeps the word (for an entry that only has IPA). */
  replacement: string;
  /** Exact pronunciation in IPA, used by providers that support it (Azure) instead of the replacement. */
  phoneme: string | null;
  note: string | null;
}

/** Entries that apply to a project: its own plus the global ones (projectId null). */
export function listLexicon(projectId?: string): LexiconEntry[] {
  const rows = db()
    .prepare('SELECT * FROM lexicon WHERE project_id IS NULL OR project_id = ? ORDER BY length(word) DESC')
    .all(projectId ?? '') as Row[];
  return rows.map((r) => ({
    id: r.id as string,
    projectId: (r.project_id as string | null) ?? null,
    word: r.word as string,
    replacement: r.replacement as string,
    phoneme: (r.phoneme as string | null) ?? null,
    note: (r.note as string | null) ?? null,
  }));
}

export function addLexiconEntry(e: {
  projectId?: string | null;
  word: string;
  replacement?: string;
  phoneme?: string;
  note?: string;
}): void {
  if (!e.word.trim()) throw new Error('The word is empty.');
  const phoneme = e.phoneme?.trim().replace(/^\/|\/$|^\[|\]$/g, '') || null;
  if (!e.replacement?.trim() && !phoneme) throw new Error('Give a replacement, an IPA pronunciation, or both.');
  db()
    .prepare(
      'INSERT INTO lexicon(id, project_id, word, replacement, phoneme, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(uid(), e.projectId ?? null, e.word.trim(), e.replacement?.trim() ?? '', phoneme, e.note ?? null, now());
}

export function deleteLexiconEntry(id: string): void {
  db().prepare('DELETE FROM lexicon WHERE id = ?').run(id);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeWord = (w: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRe(w)}(?![\\p{L}\\p{M}\\p{N}])`, 'gu');

/**
 * Whole-word lexicon; letters, diacritics and digits all count as word characters. With
 * `phonemes`, a word that has IPA stays as written and is returned with its IPA instead of being
 * replaced (the provider pronounces it exactly).
 */
export function lexiconFor(
  text: string,
  projectId: string,
  phonemes = false,
): { text: string; phonemes: { word: string; ipa: string }[] } {
  let out = text;
  const used: { word: string; ipa: string }[] = [];
  for (const e of listLexicon(projectId)) {
    const re = wholeWord(e.word);
    if (phonemes && e.phoneme) {
      if (re.test(out)) used.push({ word: e.word, ipa: e.phoneme });
      continue;
    }
    if (e.replacement) out = out.replace(re, () => e.replacement);
  }
  return { text: out, phonemes: used };
}

export function applyLexicon(text: string, projectId: string): string {
  return lexiconFor(text, projectId).text;
}

/* --------------------------------------------------------------------- takes */

const toTake = (r: Row): Take => ({
  id: r.id as string,
  lineId: r.line_id as string,
  provider: r.provider as string,
  model: (r.model as string | null) ?? null,
  voice: (r.voice as string | null) ?? null,
  settings: JSON.parse(r.settings as string),
  textUsed: r.text_used as string,
  hash: r.hash as string,
  file: r.file as string,
  mime: r.mime as string,
  durationMs: (r.duration_ms as number | null) ?? null,
  chars: r.chars as number,
  timings: r.timings ? JSON.parse(r.timings as string) : null,
  source: r.source as string,
  createdAt: r.created_at as number,
  qa: r.qa ? JSON.parse(r.qa as string) : null,
});

export function listTakes(lineId: string): Take[] {
  return (db().prepare('SELECT * FROM takes WHERE line_id = ? ORDER BY created_at DESC').all(lineId) as Row[]).map(
    toTake,
  );
}

export function getTake(takeId: string): Take {
  const r = db().prepare('SELECT * FROM takes WHERE id = ?').get(takeId) as Row | undefined;
  if (!r) throw new Error(`No take ${takeId}`);
  return toTake(r);
}

export function takesForProject(projectId: string): Take[] {
  const p = getProject(projectId);
  return (
    db()
      .prepare(
        'SELECT t.* FROM takes t JOIN lines l ON l.id = t.line_id WHERE l.project_id = ? ORDER BY t.created_at DESC',
      )
      .all(p.id) as Row[]
  ).map(toTake);
}

export function approveTake(takeId: string): Line {
  const t = getTake(takeId);
  db()
    .prepare("UPDATE lines SET approved_take_id = ?, status = 'approved', updated_at = ? WHERE id = ?")
    .run(t.id, now(), t.lineId);
  return getLine(t.lineId);
}

export function unapproveLine(lineId: string): Line {
  db()
    .prepare(
      `UPDATE lines SET approved_take_id = NULL,
       status = CASE WHEN EXISTS(SELECT 1 FROM takes WHERE line_id = lines.id) THEN 'generated' ELSE 'draft' END,
       updated_at = ? WHERE id = ?`,
    )
    .run(now(), lineId);
  return getLine(lineId);
}

export function deleteTake(takeId: string): void {
  const t = getTake(takeId);
  db()
    .prepare(
      "UPDATE lines SET approved_take_id = NULL, status = 'generated', updated_at = ? WHERE approved_take_id = ?",
    )
    .run(now(), t.id);
  db().prepare('DELETE FROM takes WHERE id = ?').run(t.id);
  if (!db().prepare('SELECT 1 FROM takes WHERE file = ?').get(t.file)) fs.rmSync(t.file, { force: true });
}

/* ---------------------------------------------------------------- generation */

export function resolveVoicing(project: Project, line: Line, override?: Partial<Voicing>): Voicing {
  const cast = line.character ? project.settings.cast[line.character] : undefined;
  const v: Voicing = { ...project.settings.voicing, ...(cast ?? {}), ...(line.voice ?? {}), ...(override ?? {}) };
  v.settings = {
    ...(project.settings.voicing.settings ?? {}),
    ...(cast?.settings ?? {}),
    ...(line.voice?.settings ?? {}),
    ...(override?.settings ?? {}),
  };
  if (line.style) v.style = [v.style, line.style].filter(Boolean).join('. ');
  return v;
}

export function spokenText(project: Project, line: Line): string {
  return applyLexicon((line.tashkeel || line.text).trim(), project.id);
}

type Phonemes = { word: string; ipa: string }[];

/** What is sent for a line with this voice: IPA for providers that take it, else replacements. */
function spoken(projectId: string, text: string, v: Voicing): { text: string; phonemes: Phonemes } {
  const takesIpa = (() => {
    try {
      return provider(v.provider).capabilities.includes('phonemes');
    } catch {
      return false;
    }
  })();
  return lexiconFor(text.trim(), projectId, takesIpa);
}

const hashOf = (v: Voicing, text: string, phonemes: Phonemes = []) =>
  crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        v.provider,
        v.model,
        v.voice,
        v.style ?? '',
        v.settings ?? {},
        text,
        // Only part of the hash when used, so takes made before IPA existed stay cached.
        ...(phonemes.length ? [phonemes] : []),
      ]),
    )
    .digest('hex')
    .slice(0, 24);

export interface PlanItem {
  key: string;
  lineId: string;
  text: string;
  voicing: Voicing;
  /** Lexicon words said from IPA (providers with the 'phonemes' capability). */
  phonemes?: Phonemes;
  hash: string;
  cachedTakeId: string | null;
  chars: number;
}

export interface Estimate {
  items: PlanItem[];
  toGenerate: number;
  cached: number;
  chars: number;
  byProvider: Record<string, { chars: number; cost: number | null }>;
}

export interface SelectOptions {
  keys?: string[];
  /** Only lines that have no take yet (draft) or failed. */
  onlyMissing?: boolean;
  override?: Partial<Voicing>;
  /** Ignore the cache and pay for a new take even when one with the same inputs exists. */
  force?: boolean;
}

function selectLines(projectId: string, keys?: string[], onlyMissing?: boolean): Line[] {
  let lines = getLines(projectId, keys?.length ? { keys } : {});
  if (keys?.length) {
    const found = new Set(lines.map((l) => l.key));
    const missing = keys.filter((k) => !found.has(k));
    if (missing.length)
      throw new Error(`Unknown keys: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? '…' : ''}`);
  }
  if (onlyMissing) lines = lines.filter((l) => l.status === 'draft' || l.status === 'failed');
  return lines.filter((l) => (l.tashkeel || l.text).trim());
}

export function estimate(projectId: string, opts: SelectOptions = {}): Estimate {
  const p = getProject(projectId);
  const pricing = getAppSettings().pricing;
  const items: PlanItem[] = selectLines(p.id, opts.keys, opts.onlyMissing).map((line) => {
    const voicing = resolveVoicing(p, line, opts.override);
    const { text, phonemes } = spoken(p.id, line.tashkeel || line.text, voicing);
    const hash = hashOf(voicing, text, phonemes);
    const cached = opts.force
      ? undefined
      : (db()
          .prepare('SELECT id FROM takes WHERE hash = ? AND line_id = ? ORDER BY created_at DESC')
          .get(hash, line.id) as Row | undefined);
    return {
      key: line.key,
      lineId: line.id,
      text,
      voicing,
      ...(phonemes.length ? { phonemes } : {}),
      hash,
      cachedTakeId: (cached?.id as string | undefined) ?? null,
      chars: text.length,
    };
  });
  const byProvider: Estimate['byProvider'] = {};
  let chars = 0;
  for (const it of items) {
    if (it.cachedTakeId) continue;
    chars += it.chars;
    byProvider[it.voicing.provider] ??= { chars: 0, cost: null };
    const b = byProvider[it.voicing.provider] as { chars: number; cost: number | null };
    b.chars += it.chars;
    const price = pricing[it.voicing.provider];
    b.cost = price !== undefined ? Math.round((b.chars / 1000) * price * 10000) / 10000 : null;
  }
  const toGenerate = items.filter((i) => !i.cachedTakeId).length;
  return { items, toGenerate, cached: items.length - toGenerate, chars, byProvider };
}

export function usageToday(source?: Source): number {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const args: Param[] = source ? [start.getTime(), source] : [start.getTime()];
  const r = db()
    .prepare(`SELECT coalesce(sum(chars), 0) AS c FROM usage WHERE at >= ?${source ? ' AND source = ?' : ''}`)
    .get(...args) as { c: number };
  return r.c;
}

export function usageSummary(days = 30): { provider: string; model: string | null; chars: number }[] {
  return db()
    .prepare(
      'SELECT provider, model, sum(chars) AS chars FROM usage WHERE at >= ? GROUP BY provider, model ORDER BY chars DESC',
    )
    .all(now() - days * 86_400_000) as { provider: string; model: string | null; chars: number }[];
}

export interface GenerateResult {
  key: string;
  takeId?: string;
  cached?: boolean;
  model?: string;
  durationMs?: number | null;
  error?: string;
}

export interface GenerateOptions extends SelectOptions {
  source?: Source;
  autoApprove?: boolean;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number, last: GenerateResult) => void;
}

/* Remember which model of a fallback chain last worked, so we skip exhausted ones. */
const lastModelThatWorked = new Map<string, string>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Failure = { kind: 'auth' | 'scope' | 'quota' | 'transient' | 'request'; restMs: number };

/** How a failed provider call should be handled: rest the key, retry, or stop.
 *  Only 'auth' rests the key for every model; the others rest it for the model that failed. */
export function classifyFailure(e: unknown): Failure {
  const pe = e instanceof ProviderError ? e : null;
  if (pe?.auth) return { kind: 'auth', restMs: 30 * 60_000 };
  if (pe?.scope) return { kind: 'scope', restMs: 30 * 60_000 };
  if (pe?.quota) return { kind: 'quota', restMs: pe.retryAfterMs ?? 60_000 };
  if (!pe || pe.status === 0 || pe.status >= 500) return { kind: 'transient', restMs: 60_000 };
  return { kind: 'request', restMs: 0 };
}

/*
 * Try every model of the chain; for each model try every key of the provider in order.
 * A key that is out of quota rests for that model; an invalid key rests for all models.
 * A request error (bad text, bad voice) is the same for every key, so it stops at once.
 */
async function synthWithFallback(v: Voicing, text: string, phonemes?: Phonemes) {
  const prov = provider(v.provider);
  const keys = activeKeys(prov.id);
  if (!keys.length) throw new Error(`No API key for ${prov.label}. Add one in Settings → Providers.`);
  const first = lastModelThatWorked.get(`${v.provider}:${v.model}`) ?? v.model;
  const models = [...new Set([first, v.model, ...(v.fallbackModels ?? [])])];
  let lastErr: unknown;
  for (let round = 0; round < 3; round++) {
    let soonest = Number.POSITIVE_INFINITY;
    nextModel: for (const model of models) {
      for (const k of keys) {
        const resting = restingUntil(prov.id, k.id, model);
        if (resting) {
          soonest = Math.min(soonest, resting);
          continue;
        }
        for (let attempt = 0; ; attempt++) {
          try {
            const r = await prov.synthesize(k.value, {
              text,
              model,
              voice: v.voice,
              style: v.style || undefined,
              settings: v.settings,
              ...(phonemes?.length ? { phonemes } : {}),
            });
            lastModelThatWorked.set(`${v.provider}:${v.model}`, model);
            return { ...r, keyId: k.id };
          } catch (e) {
            lastErr = e;
            const f = classifyFailure(e);
            if (f.kind === 'request') {
              // An unknown or retired model: try the next one in the chain.
              if (e instanceof ProviderError && e.status === 404 && models.length > 1) continue nextModel;
              throw e;
            }
            if (f.kind === 'transient' && attempt < 2) {
              await sleep(3000 * (attempt + 1));
              continue;
            }
            const until = now() + f.restMs;
            markKey(prov.id, k.id, f.kind === 'auth' ? '' : model, until, errText(e));
            soonest = Math.min(soonest, until);
            break; // next key, then next model
          }
        }
      }
    }
    // Everything is resting. Short rate limits are worth waiting for; long ones are not.
    if (!(soonest - now() <= 90_000)) break;
    await sleep(Math.max(1000, soonest - now() + 500));
  }
  if (lastErr) throw lastErr;
  const next = Math.min(...keys.flatMap((k) => models.map((m) => restingUntil(prov.id, k.id, m) || Infinity)));
  throw new Error(
    `All ${prov.label} keys are resting (quota, rate limit or invalid key)${Number.isFinite(next) ? ` until ${new Date(next).toLocaleTimeString()}` : ''}. Add another key or try later.`,
  );
}

/* ---------------------------------------------------------------- API keys */

export interface KeyStatus {
  id: string;
  label: string;
  hint: string;
  enabled: boolean;
  fromEnv: boolean;
  /** The list has it but the system keychain does not (removed outside the app). */
  missing: boolean;
  /** Characters generated with this key today. */
  charsToday: number;
  /** Models (or '' = all) this key is resting for, until when, and why. */
  resting: { model: string; until: number; error: string | null }[];
}

export function keyStatus(providerId: string): KeyStatus[] {
  keyOwner(providerId);
  const since = new Date().setHours(0, 0, 0, 0);
  const used = new Map(
    (
      db()
        .prepare('SELECT key_id AS k, sum(chars) AS c FROM usage WHERE provider = ? AND at >= ? GROUP BY key_id')
        .all(providerId, since) as { k: string | null; c: number }[]
    ).map((r) => [r.k, r.c]),
  );
  const health = keyHealth(providerId);
  return listKeys(providerId).map((k) => ({
    id: k.id,
    label: k.label,
    hint: k.hint,
    enabled: k.enabled,
    fromEnv: k.fromEnv,
    missing: !keySecret(k.id),
    charsToday: used.get(k.id) ?? 0,
    resting: health.filter((h) => h.keyId === k.id).map(({ model, until, error }) => ({ model, until, error })),
  }));
}

/** Check one key with a cheap call. Clears its resting state when it works. */
export async function testKey(providerId: string, keyId: string): Promise<{ ok: boolean; error?: string }> {
  const service = KEY_SERVICES.find((s) => s.id === providerId);
  const prov = service ? null : provider(providerId);
  const value = keySecret(keyId);
  if (value === null) return { ok: false, error: 'Key not found.' };
  try {
    if (service) await service.verifyKey(value);
    else if (prov?.verifyKey) await prov.verifyKey(value);
    else if (prov) await prov.listVoices(value);
    clearKeyHealth(keyId);
    return { ok: true };
  } catch (e) {
    const f = classifyFailure(e);
    if (f.kind === 'auth') markKey(providerId, keyId, '', now() + f.restMs, errText(e));
    return { ok: false, error: errText(e) };
  }
}

/** Provider quota for one key (or the first usable key). */
export async function keyUsage(providerId: string, keyId?: string) {
  const prov = provider(providerId);
  const value = keyId ? keySecret(keyId) : activeKeys(providerId)[0]?.value;
  return prov.usage && value ? prov.usage(value) : null;
}

export async function generate(
  projectId: string,
  opts: GenerateOptions = {},
): Promise<{ results: GenerateResult[]; estimate: Estimate }> {
  const p = getProject(projectId);
  const source = opts.source ?? 'ui';
  const est = estimate(p.id, opts);
  if (source === 'mcp') {
    if (!p.mcpEnabled) throw new Error(`Project "${p.name}" is not shared with MCP. Enable it in the app.`);
    const s = getAppSettings();
    if (est.chars > s['mcp.maxCharsPerCall'])
      throw new Error(
        `This would generate ${est.chars} characters; the MCP limit per call is ${s['mcp.maxCharsPerCall']}. Split the request or raise the limit in Settings.`,
      );
    if (usageToday('mcp') + est.chars > s['mcp.maxCharsPerDay'])
      throw new Error(
        `The daily MCP limit (${s['mcp.maxCharsPerDay']} characters) would be exceeded. Raise it in Settings.`,
      );
  }
  const results: GenerateResult[] = [];
  const queue = [...est.items];
  let done = 0;
  const worker = async () => {
    for (let it = queue.shift(); it; it = queue.shift()) {
      if (opts.signal?.aborted) break;
      let r: GenerateResult;
      try {
        r = it.cachedTakeId ? { key: it.key, takeId: it.cachedTakeId, cached: true } : await generateOne(p, it, source);
        if (opts.autoApprove && r.takeId) approveTake(r.takeId);
      } catch (e) {
        db().prepare("UPDATE lines SET status = 'failed', updated_at = ? WHERE id = ?").run(now(), it.lineId);
        r = { key: it.key, error: e instanceof Error ? e.message : String(e) };
      }
      results.push(r);
      opts.onProgress?.(++done, est.items.length, r);
    }
  };
  const n = Math.max(1, Math.min(getAppSettings().concurrency, 8));
  await Promise.all(Array.from({ length: n }, worker));
  touch(p.id);
  return { results, estimate: est };
}

async function generateOne(p: Project, it: PlanItem, source: Source): Promise<GenerateResult> {
  const r = await synthWithFallback(it.voicing, it.text, it.phonemes);
  const id = uid();
  const file = path.join(takesDir(p.id), `${id}.${r.ext}`);
  fs.writeFileSync(file, r.audio);
  const dur = await durationMs(file);
  const v = it.voicing;
  db()
    .prepare(
      `INSERT INTO takes(id, line_id, provider, model, voice, settings, text_used, hash, file, mime, duration_ms, chars, timings, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      it.lineId,
      v.provider,
      r.model,
      v.voice,
      JSON.stringify({ style: v.style, ...v.settings }),
      it.text,
      it.hash,
      file,
      r.mime,
      dur,
      r.chars,
      r.timings ? JSON.stringify(r.timings) : null,
      source,
      now(),
    );
  db()
    .prepare('INSERT INTO usage(provider, model, chars, source, project_id, key_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(v.provider, r.model, r.chars, source, p.id, r.keyId, now());
  db()
    .prepare(
      "UPDATE lines SET status = CASE WHEN status = 'approved' THEN 'approved' ELSE 'generated' END, updated_at = ? WHERE id = ?",
    )
    .run(now(), it.lineId);
  return { key: it.key, takeId: id, model: r.model, durationMs: dur };
}

/**
 * One-off sample of a voice; not stored in any project. The same voice and text are only paid for
 * once: the file is kept and reused. With a project, its lexicon applies.
 */
export async function previewVoice(
  v: Voicing,
  text: string,
  projectId?: string,
): Promise<{ file: string; mime: string; cached: boolean }> {
  const s = projectId ? spoken(getProject(projectId).id, text, v) : { text: text.trim(), phonemes: [] };
  const base = path.join(takesDir('_previews'), hashOf(v, s.text, s.phonemes));
  for (const [ext, mime] of [
    ['mp3', 'audio/mpeg'],
    ['wav', 'audio/wav'],
    ['ogg', 'audio/ogg'],
    ['m4a', 'audio/mp4'],
  ] as const)
    if (fs.existsSync(`${base}.${ext}`)) return { file: `${base}.${ext}`, mime, cached: true };
  const r = await synthWithFallback(v, s.text, s.phonemes);
  const file = `${base}.${r.ext}`;
  fs.writeFileSync(file, r.audio);
  db()
    .prepare('INSERT INTO usage(provider, model, chars, source, project_id, key_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(v.provider, r.model, r.chars, 'ui', projectId ?? null, r.keyId, now());
  return { file, mime: r.mime, cached: false };
}

/* -------------------------------------------------------------- import audio */

const AUDIO_EXT = /\.(mp3|wav|ogg|opus|m4a|flac)$/i;

/** Bring existing clips in as takes (key = file name). Unknown keys get an empty line. */
export async function importAudioFolder(
  projectId: string,
  dir: string,
  opts: { approve?: boolean } = {},
): Promise<{ imported: number; newLines: number; skipped: number }> {
  const p = getProject(projectId);
  const files = fs.readdirSync(dir).filter((f) => AUDIO_EXT.test(f));
  const existing = new Set(getLines(p.id).map((l) => l.key));
  const fresh = files.map((f) => f.replace(AUDIO_EXT, '')).filter((k) => !existing.has(k));
  upsertLines(
    p.id,
    fresh.map((key) => ({ key, text: '' })),
  );
  const byKey = new Map(getLines(p.id).map((l) => [l.key, l]));
  let imported = 0;
  let skipped = 0;
  for (const f of files) {
    const line = byKey.get(f.replace(AUDIO_EXT, ''));
    if (!line) continue;
    const src = path.join(dir, f);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex').slice(0, 24);
    if (db().prepare('SELECT 1 FROM takes WHERE line_id = ? AND hash = ?').get(line.id, hash)) {
      skipped++;
      continue;
    }
    const id = uid();
    const ext = path.extname(f).slice(1).toLowerCase();
    const dest = path.join(takesDir(p.id), `${id}.${ext}`);
    fs.copyFileSync(src, dest);
    const mime = ext === 'mp3' ? 'audio/mpeg' : ext === 'wav' ? 'audio/wav' : `audio/${ext}`;
    db()
      .prepare(
        `INSERT INTO takes(id, line_id, provider, model, voice, settings, text_used, hash, file, mime, duration_ms, chars, source, created_at)
         VALUES (?, ?, 'imported', NULL, NULL, ?, ?, ?, ?, ?, ?, 0, 'ui', ?)`,
      )
      .run(id, line.id, JSON.stringify({ from: src }), line.text, hash, dest, mime, await durationMs(dest), now());
    if (opts.approve !== false && !line.approvedTakeId) approveTake(id);
    else
      db()
        .prepare("UPDATE lines SET status = CASE WHEN status = 'draft' THEN 'generated' ELSE status END WHERE id = ?")
        .run(line.id);
    imported++;
  }
  touch(p.id);
  return { imported, newLines: fresh.length, skipped };
}

/* -------------------------------------------------------------------- export */

export interface ExportResult {
  dir: string;
  written: { key: string; file: string }[];
  skipped: { key: string; reason: string }[];
  manifest?: string;
}

export async function exportProject(
  projectId: string,
  override: Partial<ExportProfile> & { keys?: string[] } = {},
): Promise<ExportResult> {
  const p = getProject(projectId);
  const { keys, ...profOverride } = override;
  const prof: ExportProfile = { ...p.settings.export, ...profOverride };
  if (!prof.dir) throw new Error('Set an export folder first (project → Export).');
  fs.mkdirSync(prof.dir, { recursive: true });
  const written: ExportResult['written'] = [];
  const skipped: ExportResult['skipped'] = [];
  const jobs: { line: Line; take: Take; name: string; out: string }[] = [];
  for (const line of getLines(p.id, keys?.length ? { keys } : {})) {
    let take: Take | undefined;
    if (line.approvedTakeId) take = getTake(line.approvedTakeId);
    else if (prof.only === 'latest') take = listTakes(line.id)[0];
    if (!take) {
      skipped.push({ key: line.key, reason: prof.only === 'approved' ? 'not approved' : 'no take' });
      continue;
    }
    const name = prof.pattern.replaceAll('{key}', line.key).replaceAll('{ext}', extOf(prof.format));
    jobs.push({ line, take, name, out: path.join(prof.dir, name) });
  }
  // ffmpeg runs are independent: process several at once, keep the manifest in line order.
  const manifest: Record<string, unknown>[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < jobs.length; i = next++) {
      const { line, take, name, out } = jobs[i] as (typeof jobs)[number];
      fs.mkdirSync(path.dirname(out), { recursive: true });
      await processAudio(take.file, out, prof);
      manifest[i] = {
        key: line.key,
        file: name,
        text: line.text,
        ...(line.tashkeel ? { tashkeel: line.tashkeel } : {}),
        durationMs: await durationMs(out),
        provider: take.provider,
        voice: take.voice,
        // Word timings refer to the raw take. Trimming silence shifts them, so they are kept only untrimmed.
        ...(take.timings && !prof.trimSilence ? { words: take.timings } : {}),
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, Math.max(1, os.availableParallelism() - 1)) }, worker));
  written.push(...jobs.map((j) => ({ key: j.line.key, file: j.out })));
  let manifestPath: string | undefined;
  if (prof.manifest !== 'none') {
    manifestPath = prof.manifestPath || path.join(prof.dir, prof.manifest === 'json' ? 'manifest.json' : 'voices.js');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    if (prof.manifest === 'json') {
      fs.writeFileSync(
        manifestPath,
        `${JSON.stringify({ project: p.name, generatedAt: new Date().toISOString(), clips: manifest }, null, 2)}\n`,
      );
    } else {
      // window.NAME = [every clip key in the folder], for plain web apps without a build step.
      const ext = `.${extOf(prof.format)}`;
      const all = fs
        .readdirSync(prof.dir)
        .filter((f) => f.endsWith(ext))
        .map((f) => f.slice(0, -ext.length))
        .sort();
      fs.writeFileSync(
        manifestPath,
        `/* Generated by Rawi Studio — do not edit. */\nwindow.${prof.manifestGlobal || 'VOICES'} = ${JSON.stringify(all)};\n`,
      );
    }
  }
  return { dir: prof.dir, written, skipped, manifest: manifestPath };
}
