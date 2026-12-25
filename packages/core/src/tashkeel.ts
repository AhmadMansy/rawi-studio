import crypto from 'node:crypto';
import { hasArabic, mapWords, stripMarks, words } from './arabic.ts';
import { openDb } from './db.ts';
import { classifyFailure, getAppSettings, getLine, getLines, getProject, upsertLines } from './engine.ts';
import { anthropicClient, anthropicError } from './providers/anthropic.ts';
import { googleFailure } from './providers/http.ts';
import { ProviderError } from './providers/types.ts';
import { findQuran, type QuranMatch, quranAvailable, quranText } from './quran.ts';
import { activeKeys, markKey, restingUntil } from './secrets.ts';
import { SERVER_TASHKEEL_ENGINES } from './tashkeel-cloud.ts';
import { localModelStatus, localTashkeel } from './tashkeel-local.ts';
import type { Line, Source } from './types.ts';

/*
 * Tashkeel (M1). A line's diacritized form is kept word by word, aligned with the words of
 * its text, so the app can compare engines and let the user pick each word:
 *
 *   doc.words   the chosen form of every word of the text
 *   doc.locks   words no engine may change
 *   doc.quran   word ranges that are Quran; spoken from the verified Uthmani text, never
 *               diacritized by an engine (see quran.ts)
 *
 * The line's `tashkeel` column stays the single spoken string (rendered from the doc). When
 * someone edits that string directly (CLI, MCP, the text box) we re-read the words from it;
 * if the letters no longer match the text, the doc is dropped and the string is free-form.
 *
 * Engines (LLM tashkeel checked 2026-12-07):
 *  - Claude: Messages API through the official SDK, structured JSON output, effort low.
 *  - Gemini: generateContent with a JSON response schema; shares the Gemini TTS keys.
 * Every engine gets the words as a JSON array and must give back the same letters; any word
 * whose letters changed is rejected and keeps its old form.
 * Local: rawi-local (tashkeel-local.ts). Servers at an address the user enters (M1c, checked
 * 2026-12-10): Mishkal and a Hugging Face / custom inference endpoint (tashkeel-cloud.ts).
 */

const db = () => openDb();
const now = () => Date.now();
type Row = Record<string, unknown>;

/* ----------------------------------------------------------------------- doc */

export interface QuranSpan {
  /** Word range of the line's text, 0-based and inclusive. */
  from: number;
  to: number;
  ref: string;
  /** Verified Uthmani text that replaces the range. */
  text: string;
}

export interface TashkeelDoc {
  words: string[];
  locks: number[];
  quran: QuranSpan[];
  /** The tashkeel string this doc rendered, to notice edits made elsewhere. */
  rendered: string | null;
}

const spanAt = (doc: TashkeelDoc, i: number) => doc.quran.find((q) => q.from <= i && i <= q.to);

export function renderDoc(text: string, doc: TashkeelDoc): string {
  return mapWords(text, (i, w) => {
    const q = spanAt(doc, i);
    if (q) return i === q.from ? q.text : null;
    return doc.words[i] || w;
  });
}

/** Read the chosen words back from a tashkeel string; null when the letters do not match. */
export function parseTashkeel(text: string, tashkeel: string, quran: QuranSpan[] = []): string[] | null {
  const base = words(text);
  const got = words(tashkeel);
  const out: string[] = [];
  let j = 0;
  for (let i = 0; i < base.length; i++) {
    const q = quran.find((s) => s.from === i);
    if (q) {
      const qw = words(q.text);
      if (got.slice(j, j + qw.length).join(' ') !== qw.join(' ')) return null;
      j += qw.length;
      for (let k = q.from; k <= q.to; k++) out.push(base[k] as string);
      i = q.to;
      continue;
    }
    const w = got[j++];
    if (w === undefined || stripMarks(w) !== stripMarks(base[i] as string)) return null;
    out.push(w);
  }
  return j === got.length ? out : null;
}

function readDoc(line: Line): { doc: TashkeelDoc; freeForm: boolean } {
  const r = db().prepare('SELECT tashkeel_doc FROM lines WHERE id = ?').get(line.id) as Row | undefined;
  const stored = r?.tashkeel_doc ? (JSON.parse(r.tashkeel_doc as string) as TashkeelDoc) : null;
  const base = words(line.text);
  const doc: TashkeelDoc = stored ?? { words: [...base], locks: [], quran: [], rendered: null };
  if (doc.words.length !== base.length) doc.words = [...base];
  if (stored && stored.rendered === line.tashkeel) return { doc, freeForm: false };
  // The spoken string changed outside the doc (or there is no doc yet): read it back.
  if (!line.tashkeel) return { doc: { ...doc, words: [...base], rendered: null }, freeForm: false };
  const parsed = parseTashkeel(line.text, line.tashkeel, doc.quran);
  if (parsed) return { doc: { ...doc, words: parsed, rendered: line.tashkeel }, freeForm: false };
  const plain = parseTashkeel(line.text, line.tashkeel);
  if (plain) return { doc: { ...doc, words: plain, quran: [], rendered: line.tashkeel }, freeForm: false };
  return { doc: { words: [...base], locks: [], quran: [], rendered: line.tashkeel }, freeForm: true };
}

/** Save a doc: render it, store the spoken string (which drops the approval if it changed). */
function saveDoc(line: Line, doc: TashkeelDoc): Line {
  const rendered = renderDoc(line.text, doc);
  const tashkeel = rendered === line.text ? null : rendered;
  const p = getProject(line.projectId);
  if (tashkeel !== line.tashkeel) upsertLines(p.id, [{ key: line.key, text: line.text, tashkeel }]);
  db()
    .prepare('UPDATE lines SET tashkeel_doc = ? WHERE id = ?')
    .run(JSON.stringify({ ...doc, rendered: tashkeel }), line.id);
  return getLine(line.id);
}

/* ------------------------------------------------------------------- engines */

export interface TashkeelModel {
  id: string;
  label: string;
  note?: string;
}

export interface TashkeelEngine {
  id: string;
  label: string;
  /** Whose API keys it uses (a TTS provider id or a key service such as "anthropic"). */
  keyProvider: string;
  /** False for engines that run on this computer. */
  needsKey?: boolean;
  /** Runs on this computer (a model file that must be downloaded first). */
  local?: boolean;
  /** Sends the text to a server whose address (`url` or `url|token`) is kept as its key. */
  server?: boolean;
  models: TashkeelModel[];
  defaultModel: string;
  /** Diacritize lines given as word arrays. Must return the same shape. */
  diacritize(key: string, model: string, lines: string[][], context?: string): Promise<string[][]>;
}

const SYSTEM = `You add full Arabic diacritics (tashkeel) to text that a text-to-speech voice will read aloud.

Input: JSON {"lines": [[word, ...], ...]}. Output: JSON {"lines": [[word, ...], ...]} with exactly the same number of lines and of words in each line, in the same order.

Rules:
- Each output word has exactly the same letters as its input word, in the same order. Only add or correct diacritics: fatha, damma, kasra, sukun, shadda, tanween. Never add, drop or change a letter, hamza or alef, and never merge or split words.
- Diacritize every letter that needs it, as an educated narrator would pronounce the sentence in Modern Standard Arabic, with correct case endings (i'rab) from the grammar of the whole line.
- The last word before a full stop, question mark, exclamation mark or the end of the line takes the pausal form (sukun, or the pausal tanween fatha as alef) as a narrator would say it.
- Keep words that are already correctly diacritized. Return non-Arabic words, numbers and the placeholder "…" unchanged.`;

const SCHEMA = {
  type: 'object',
  properties: { lines: { type: 'array', items: { type: 'array', items: { type: 'string' } } } },
  required: ['lines'],
  additionalProperties: false,
};

function userPrompt(lines: string[][], context?: string): string {
  return `${context ? `Context: ${context}\n\n` : ''}${JSON.stringify({ lines })}`;
}

function parseLines(text: string, label: string): string[][] {
  try {
    const j = JSON.parse(text) as { lines?: unknown };
    if (Array.isArray(j.lines) && j.lines.every((l) => Array.isArray(l) && l.every((w) => typeof w === 'string')))
      return j.lines as string[][];
  } catch {
    /* fall through */
  }
  throw new ProviderError(`${label} returned text that is not the expected JSON.`, 502);
}

export const claudeTashkeel: TashkeelEngine = {
  id: 'claude',
  label: 'Claude',
  keyProvider: 'anthropic',
  models: [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Best' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Faster' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Cheapest' },
  ],
  defaultModel: 'claude-opus-5-5',
  async diacritize(key, model, lines, context) {
    const client = anthropicClient(key);
    try {
      const res = await client.beta.messages.create({
        model,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        messages: [{ role: 'user', content: userPrompt(lines, context) }],
      });
      if (res.stop_reason === 'refusal') throw new ProviderError('Claude declined this text.', 400);
      if (res.stop_reason === 'max_tokens') throw new ProviderError('Claude ran out of output tokens.', 400);
      const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      return parseLines(text, 'Claude');
    } catch (e) {
      throw anthropicError(e);
    }
  },
};

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';

export const geminiTashkeel: TashkeelEngine = {
  id: 'gemini',
  label: 'Gemini',
  keyProvider: 'gemini',
  models: [
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', note: 'Best' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', note: 'Cheapest' },
  ],
  defaultModel: 'gemini-3.8-flash',
  async diacritize(key, model, lines, context) {
    const res = await fetch(`${GEMINI}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt(lines, context) }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: { lines: { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'STRING' } } } },
            required: ['lines'],
          },
        },
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) throw await googleFailure('Gemini', res);
    const j = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = (j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
    return parseLines(text, 'Gemini');
  },
};

export const TASHKEEL_ENGINES: TashkeelEngine[] = [
  localTashkeel,
  claudeTashkeel,
  geminiTashkeel,
  ...SERVER_TASHKEEL_ENGINES,
];

const hasKeyFor = (e: TashkeelEngine) => e.needsKey === false || activeKeys(e.keyProvider).length > 0;

export function tashkeelEngine(id: string): TashkeelEngine {
  const e = TASHKEEL_ENGINES.find((x) => x.id === id);
  if (!e) throw new Error(`Unknown tashkeel engine "${id}". Known: ${TASHKEEL_ENGINES.map((x) => x.id).join(', ')}`);
  return e;
}

export function listTashkeelEngines() {
  return TASHKEEL_ENGINES.map((e) => ({
    id: e.id,
    label: e.label,
    keyProvider: e.keyProvider,
    models: e.models,
    defaultModel: e.defaultModel,
    hasKey: hasKeyFor(e),
    local: Boolean(e.local),
    /** The text goes to a server at the address set in Settings (Mishkal, an inference endpoint). */
    server: Boolean(e.server),
    /** Local engines: whether the model file is on this computer. */
    ready: e.local ? localModelStatus().ready : true,
  }));
}

const noKey = (e: { label: string; server?: boolean }) =>
  e.server
    ? `No server address for ${e.label}. Add one in Settings → Providers → Other services.`
    : `No API key for ${e.label}. Add one in Settings → Providers.`;

/** Same key rotation as speech: try each key in order; a resting key is skipped. */
/** Shared by every keyed engine (tashkeel, speech-to-text). */
export async function withKeys<T>(
  engine: { label: string; keyProvider: string; needsKey?: boolean; server?: boolean },
  model: string,
  fn: (key: string) => Promise<T>,
): Promise<T> {
  if (engine.needsKey === false) return fn('');
  const keys = activeKeys(engine.keyProvider);
  if (!keys.length) throw new Error(noKey(engine));
  let lastErr: unknown;
  for (const k of keys) {
    if (restingUntil(engine.keyProvider, k.id, model)) continue;
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn(k.value);
      } catch (e) {
        lastErr = e;
        const f = classifyFailure(e);
        if (f.kind === 'request') throw e;
        if (f.kind === 'transient' && attempt < 2) {
          await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
          continue;
        }
        markKey(engine.keyProvider, k.id, f.kind === 'auth' ? '' : model, now() + f.restMs, String(e));
        break;
      }
    }
  }
  throw lastErr ?? new Error(`All ${engine.label} keys are resting. Add another key or try later.`);
}

/* -------------------------------------------------------------- candidates */

export interface TashkeelCandidate {
  engine: string;
  model: string;
  words: string[];
  /** Words the engine changed letters in (rejected, old form kept). */
  rejected: number[];
  createdAt: number;
}

function candidates(lineId: string): TashkeelCandidate[] {
  return (
    db().prepare('SELECT * FROM tashkeel_candidates WHERE line_id = ? ORDER BY created_at').all(lineId) as Row[]
  ).map((r) => ({
    engine: r.engine as string,
    model: r.model as string,
    words: JSON.parse(r.words as string),
    rejected: JSON.parse(r.rejected as string),
    createdAt: r.created_at as number,
  }));
}

export interface LineTashkeel {
  lineId: string;
  key: string;
  text: string;
  tashkeel: string | null;
  /** Words of the text (as written). */
  base: string[];
  /** Chosen form of each word. */
  chosen: string[];
  locks: number[];
  quran: QuranSpan[];
  candidates: TashkeelCandidate[];
  /** The tashkeel was typed by hand and no longer matches the words of the text. */
  freeForm: boolean;
}

export function lineTashkeel(lineId: string): LineTashkeel {
  const line = getLine(lineId);
  const { doc, freeForm } = readDoc(line);
  return {
    lineId: line.id,
    key: line.key,
    text: line.text,
    tashkeel: line.tashkeel,
    base: words(line.text),
    chosen: doc.words,
    locks: doc.locks,
    quran: doc.quran,
    candidates: candidates(line.id),
    freeForm,
  };
}

const lineByKey = (projectId: string, key: string): Line => {
  const l = getLines(projectId, { keys: [key] })[0];
  if (!l) throw new Error(`No line "${key}".`);
  return l;
};

export interface TashkeelRunOptions {
  engine: string;
  model?: string;
  keys?: string[];
  /** Only lines with no tashkeel yet. */
  onlyMissing?: boolean;
  /** Put the result into the lines (unlocked, non-Quran words). Otherwise only keep it as a candidate. */
  apply?: boolean;
  /** One sentence about the project, e.g. "a children's story". */
  context?: string;
  source?: Source;
  onProgress?: (done: number, total: number) => void;
}

export interface TashkeelRunResult {
  key: string;
  changed: number;
  rejected: number;
  /** Quran found in the line but not marked as a span: left alone; mark it with quran_spans. */
  quranUnmarked?: number;
  error?: string;
}

const BATCH_CHARS = 1500;

export async function runTashkeel(projectId: string, opts: TashkeelRunOptions): Promise<TashkeelRunResult[]> {
  const p = getProject(projectId);
  const engine = tashkeelEngine(opts.engine);
  const model = opts.model || engine.defaultModel;
  if (engine.local && !localModelStatus().ready)
    throw new Error(`${engine.label} is not downloaded yet (about 5 MB). Download it first.`);
  if (!hasKeyFor(engine)) throw new Error(noKey(engine));
  let lines = getLines(p.id, opts.keys?.length ? { keys: opts.keys } : {}).filter((l) => hasArabic(l.text));
  if (opts.onlyMissing) lines = lines.filter((l) => !l.tashkeel);
  const chars = lines.reduce((a, l) => a + l.text.length, 0);
  if (opts.source === 'mcp') {
    if (!p.mcpEnabled) throw new Error(`Project "${p.name}" is not shared with MCP. Enable it in the app.`);
    const max = getAppSettings()['mcp.maxCharsPerCall'];
    if (chars > max) throw new Error(`This is ${chars} characters; the MCP limit per call is ${max}. Pass fewer keys.`);
  }
  // Quran words are never sent to an engine: they become "…". That covers marked spans and,
  // when the verified text is downloaded, Quran found in the line that nobody marked yet.
  const canDetect = quranAvailable();
  const jobs = lines.map((l) => {
    const { doc } = readDoc(l);
    const found = canDetect
      ? findQuran(l.text).filter((m) => !doc.quran.some((q) => q.from <= m.to && m.from <= q.to))
      : [];
    const unmarked = (i: number) => found.some((m) => m.from <= i && i <= m.to);
    const input = words(l.text).map((w, i) => (spanAt(doc, i) || unmarked(i) ? '…' : w));
    return { line: l, doc, input, quranUnmarked: found.length };
  });
  const batches: (typeof jobs)[] = [];
  let cur: typeof jobs = [];
  let size = 0;
  for (const j of jobs) {
    if (cur.length && size + j.line.text.length > BATCH_CHARS) {
      batches.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(j);
    size += j.line.text.length;
  }
  if (cur.length) batches.push(cur);

  const results: TashkeelRunResult[] = [];
  let done = 0;
  for (const batch of batches) {
    let out: string[][] | null = null;
    let error: string | undefined;
    try {
      out = await withKeys(engine, model, (key) =>
        engine.diacritize(
          key,
          model,
          batch.map((j) => j.input),
          opts.context,
        ),
      );
      if (out.length !== batch.length)
        throw new Error(`${engine.label} returned ${out.length} of ${batch.length} lines.`);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    batch.forEach((j, n) => {
      if (!out || error) {
        results.push({ key: j.line.key, changed: 0, rejected: 0, error });
        return;
      }
      const got = out[n] ?? [];
      if (got.length !== j.input.length) {
        results.push({ key: j.line.key, changed: 0, rejected: 0, error: 'The word count changed; result ignored.' });
        return;
      }
      const rejected: number[] = [];
      const cand = j.input.map((w, i) => {
        if (w === '…') return j.doc.words[i] ?? (words(j.line.text)[i] as string);
        const g = (got[i] ?? '').trim();
        if (stripMarks(g) === stripMarks(w)) return g;
        rejected.push(i);
        return j.doc.words[i] ?? w;
      });
      db()
        .prepare(
          `INSERT INTO tashkeel_candidates(id, line_id, engine, model, words, rejected, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(line_id, engine) DO UPDATE SET model = excluded.model, words = excluded.words,
           rejected = excluded.rejected, created_at = excluded.created_at`,
        )
        .run(crypto.randomUUID(), j.line.id, engine.id, model, JSON.stringify(cand), JSON.stringify(rejected), now());
      let changed = 0;
      if (opts.apply) {
        const next = { ...j.doc, words: [...j.doc.words] };
        cand.forEach((w, i) => {
          if (j.doc.locks.includes(i) || spanAt(j.doc, i) || next.words[i] === w) return;
          next.words[i] = w;
          changed++;
        });
        if (changed) saveDoc(getLine(j.line.id), next);
      }
      results.push({
        key: j.line.key,
        changed,
        rejected: rejected.length,
        ...(j.quranUnmarked ? { quranUnmarked: j.quranUnmarked } : {}),
      });
    });
    done += batch.length;
    opts.onProgress?.(done, jobs.length);
  }
  return results;
}

/* --------------------------------------------------------------- word edits */

export interface WordEdit {
  index: number;
  /** New form; must have the same letters as the word. */
  form?: string;
  locked?: boolean;
}

/** Pick or type the form of single words, and lock or unlock them. */
export function editTashkeelWords(lineId: string, edits: WordEdit[]): LineTashkeel {
  const line = getLine(lineId);
  const { doc } = readDoc(line);
  const base = words(line.text);
  const next: TashkeelDoc = { ...doc, words: [...doc.words], locks: [...doc.locks] };
  for (const e of edits) {
    const w = base[e.index];
    if (w === undefined) throw new Error(`Line "${line.key}" has no word ${e.index}.`);
    if (spanAt(doc, e.index)) throw new Error(`Word ${e.index} is in a Quran span; it comes from the verified text.`);
    if (e.form !== undefined) {
      const f = e.form.trim() || w;
      if (stripMarks(f) !== stripMarks(w)) throw new Error(`"${f}" does not have the letters of "${w}".`);
      next.words[e.index] = f;
    }
    if (e.locked !== undefined) {
      next.locks = next.locks.filter((i) => i !== e.index);
      if (e.locked) next.locks.push(e.index);
    }
  }
  next.locks.sort((a, b) => a - b);
  saveDoc(line, next);
  return lineTashkeel(line.id);
}

/** Take every unlocked word from one engine's candidate. */
export function applyCandidate(lineId: string, engine: string): LineTashkeel {
  const line = getLine(lineId);
  const c = candidates(lineId).find((x) => x.engine === engine);
  if (!c) throw new Error(`No ${engine} tashkeel for this line yet.`);
  const { doc } = readDoc(line);
  const base = words(line.text);
  const next = { ...doc, words: [...doc.words] };
  c.words.forEach((w, i) => {
    if (doc.locks.includes(i) || spanAt(doc, i)) return;
    if (stripMarks(w) === stripMarks(base[i] ?? '')) next.words[i] = w;
  });
  saveDoc(line, next);
  return lineTashkeel(line.id);
}

/** Remove the tashkeel (and its word choices) but keep locks' words and Quran spans. */
export function clearTashkeel(lineId: string): LineTashkeel {
  const line = getLine(lineId);
  const { doc } = readDoc(line);
  const base = words(line.text);
  saveDoc(line, { ...doc, words: base.map((w, i) => (doc.locks.includes(i) ? (doc.words[i] ?? w) : w)) });
  return lineTashkeel(line.id);
}

/* -------------------------------------------------------------------- Quran */

/** Mark words of a line as Quran; their spoken text becomes the verified passage. */
export function setQuranSpan(lineId: string, span: { from: number; to: number; ref: string }): LineTashkeel {
  const line = getLine(lineId);
  const n = words(line.text).length;
  if (!(span.from >= 0 && span.to >= span.from && span.to < n))
    throw new Error(`Words ${span.from}-${span.to} are outside the line (it has ${n} words).`);
  const text = quranText(span.ref);
  const { doc } = readDoc(line);
  const quran = doc.quran.filter((q) => q.to < span.from || q.from > span.to);
  quran.push({ from: span.from, to: span.to, ref: span.ref.trim(), text });
  quran.sort((a, b) => a.from - b.from);
  saveDoc(line, { ...doc, quran });
  return lineTashkeel(line.id);
}

/** The Quran passages marked in a line. */
export const quranSpansOf = (lineId: string): QuranSpan[] => readDoc(getLine(lineId)).doc.quran;

export function removeQuranSpan(lineId: string, from: number): LineTashkeel {
  const line = getLine(lineId);
  const { doc } = readDoc(line);
  saveDoc(line, { ...doc, quran: doc.quran.filter((q) => q.from !== from) });
  return lineTashkeel(line.id);
}

export interface QuranSuggestion extends QuranMatch {
  key: string;
  lineId: string;
}

/** Passages that are Quran and not yet marked as a span. Needs the downloaded text. */
export function suggestQuranSpans(projectId: string, keys?: string[]): QuranSuggestion[] {
  const out: QuranSuggestion[] = [];
  for (const l of getLines(projectId, keys?.length ? { keys } : {})) {
    if (!hasArabic(l.text)) continue;
    const { doc } = readDoc(l);
    for (const m of findQuran(l.text))
      if (!doc.quran.some((q) => q.from <= m.to && m.from <= q.to)) out.push({ ...m, key: l.key, lineId: l.id });
  }
  return out;
}

/** Helpers by key, for the CLI and MCP. */
export const byKey = {
  get: (projectId: string, key: string) => lineTashkeel(lineByKey(projectId, key).id),
  edit: (projectId: string, key: string, edits: WordEdit[]) => editTashkeelWords(lineByKey(projectId, key).id, edits),
  apply: (projectId: string, key: string, engine: string) => applyCandidate(lineByKey(projectId, key).id, engine),
  clear: (projectId: string, key: string) => clearTashkeel(lineByKey(projectId, key).id),
  quran: (projectId: string, key: string, span: { from: number; to: number; ref: string }) =>
    setQuranSpan(lineByKey(projectId, key).id, span),
  unquran: (projectId: string, key: string, from: number) => removeQuranSpan(lineByKey(projectId, key).id, from),
};
