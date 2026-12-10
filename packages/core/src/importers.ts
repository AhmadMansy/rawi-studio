import Papa from 'papaparse';
import YAML from 'yaml';

import type { LineKind } from './types.ts';

export type ImportFormat = 'auto' | 'text' | 'csv' | 'tsv' | 'json' | 'yaml' | 'srt' | 'vtt' | 'markdown' | 'book';
export const IMPORT_FORMATS: ImportFormat[] = [
  'auto',
  'text',
  'csv',
  'tsv',
  'json',
  'yaml',
  'srt',
  'vtt',
  'markdown',
  'book',
];

export interface ScriptLine {
  key: string;
  text: string;
  character?: string;
  style?: string;
  notes?: string;
  voice?: string;
  kind?: LineKind;
  /** Cue on a timeline, in ms (subtitles, dubbing). */
  startMs?: number;
  endMs?: number;
  /** Chapter, scene or screen. */
  section?: string;
}

/** Which column/field holds what. Unset fields are guessed from common names. */
export interface FieldMapping {
  key?: string;
  text?: string;
  character?: string;
  style?: string;
  notes?: string;
  voice?: string;
  kind?: string;
  start?: string;
  end?: string;
  section?: string;
}

const GUESS: Record<keyof FieldMapping, string[]> = {
  key: ['key', 'id', 'name', 'slug', 'file', 'filename', 'المفتاح'],
  text: ['text', 'ar', 'arabic', 'en', 'content', 'line', 'script', 'value', 'prompt', 'النص'],
  character: ['character', 'speaker', 'role', 'cast', 'الشخصية'],
  style: ['style', 'tone', 'direction', 'emotion', 'الأسلوب'],
  notes: ['notes', 'note', 'comment', 'ملاحظات'],
  voice: ['voice', 'voice_id', 'الصوت'],
  kind: ['kind', 'type', 'النوع'],
  start: ['start', 'start_ms', 'startms', 'in', 'from', 'begin', 'البداية'],
  end: ['end', 'end_ms', 'endms', 'out', 'to', 'النهاية'],
  section: ['section', 'chapter', 'scene', 'screen', 'الفصل', 'المشهد'],
};

/** "01:02:03,500", "02:03.5", "1:02" or plain milliseconds → ms. */
export function parseTimecode(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const s = v.trim();
  if (!s) return undefined;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  const m = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!m) return undefined;
  const ms = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + ms;
}

const KIND_NAMES: Record<string, LineKind> = {
  speech: 'speech',
  voice: 'speech',
  line: 'speech',
  sfx: 'sfx',
  sound: 'sfx',
  'sound effect': 'sfx',
  effect: 'sfx',
  music: 'music',
  song: 'music',
};
const kindOf = (v?: string): LineKind | undefined => (v ? KIND_NAMES[v.trim().toLowerCase()] : undefined);

export function detectFormat(content: string, fileName?: string): Exclude<ImportFormat, 'auto'> {
  const ext = fileName?.split('.').pop()?.toLowerCase();
  if (ext === 'csv') return 'csv';
  if (ext === 'tsv' || ext === 'tab') return 'tsv';
  if (ext === 'json') return 'json';
  if (ext === 'yaml' || ext === 'yml') return 'yaml';
  if (ext === 'srt') return 'srt';
  if (ext === 'vtt') return 'vtt';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  const t = content.trimStart();
  if (t.startsWith('{') || t.startsWith('[')) {
    // "[Narrator] text" also starts with "[": only call it JSON when it parses.
    try {
      JSON.parse(t);
      return 'json';
    } catch {
      /* not JSON */
    }
  }
  if (/^\d+\s*\r?\n\d\d:\d\d:\d\d[,.]\d{3} -->/.test(t)) return 'srt';
  if (/^WEBVTT/.test(t)) return 'vtt';
  const first = t.split(/\r?\n/, 1)[0] ?? '';
  if (first.includes('\t')) return 'tsv';
  if (
    /^[\w\u0600-\u06FF ]+(,[\w\u0600-\u06FF ]+)+$/.test(first) &&
    GUESS.text.some((n) => first.toLowerCase().includes(n))
  )
    return 'csv';
  return 'text';
}

const slug = (i: number) => `line_${String(i + 1).padStart(3, '0')}`;

function pick(row: Record<string, unknown>, field: keyof FieldMapping, mapping: FieldMapping): string | undefined {
  const explicit = mapping[field];
  const names = explicit ? [explicit] : GUESS[field];
  const lower = new Map(Object.keys(row).map((k) => [k.toLowerCase(), k]));
  for (const n of names) {
    const real = lower.get(n.toLowerCase());
    if (real !== undefined && row[real] !== undefined && row[real] !== null && String(row[real]).trim() !== '') {
      return String(row[real]).trim();
    }
  }
  return undefined;
}

function fromRows(rows: Record<string, unknown>[], mapping: FieldMapping): ScriptLine[] {
  return rows
    .map((row, i) => {
      const text = pick(row, 'text', mapping) ?? '';
      const line: ScriptLine = {
        key: pick(row, 'key', mapping) ?? slug(i),
        text,
        character: pick(row, 'character', mapping),
        style: pick(row, 'style', mapping),
        notes: pick(row, 'notes', mapping),
        voice: pick(row, 'voice', mapping),
      };
      // Optional columns: only set when present, so older imports keep their shape.
      const kind = kindOf(pick(row, 'kind', mapping));
      const startMs = parseTimecode(pick(row, 'start', mapping));
      const endMs = parseTimecode(pick(row, 'end', mapping));
      const section = pick(row, 'section', mapping);
      if (kind) line.kind = kind;
      if (startMs !== undefined) line.startMs = startMs;
      if (endMs !== undefined) line.endMs = endMs;
      if (section) line.section = section;
      return line;
    })
    .filter((l) => l.text);
}

/* i18n-style objects: {"home": {"title": "…"}} → key "home.title". */
function flatten(obj: Record<string, unknown>, prefix = '', out: ScriptLine[] = []): ScriptLine[] {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out.push({ key, text: v });
    else if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v as Record<string, unknown>, key, out);
  }
  return out;
}

function fromData(data: unknown, mapping: FieldMapping): ScriptLine[] {
  if (Array.isArray(data)) {
    if (data.every((x) => typeof x === 'string')) return (data as string[]).map((text, i) => ({ key: slug(i), text }));
    return fromRows(data.filter((x) => x && typeof x === 'object') as Record<string, unknown>[], mapping);
  }
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    // { lines: [...] } / { items: [...] } wrappers
    for (const w of ['lines', 'items', 'script', 'clips', 'data'])
      if (Array.isArray(o[w])) return fromData(o[w], mapping);
    // map of key → object with text
    const values = Object.values(o);
    if (
      values.length &&
      values.every(
        (v) => v && typeof v === 'object' && !Array.isArray(v) && pick(v as Record<string, unknown>, 'text', mapping),
      )
    ) {
      return Object.entries(o).map(
        ([key, v]) => ({ ...fromRows([v as Record<string, unknown>], mapping)[0], key }) as ScriptLine,
      );
    }
    return flatten(o);
  }
  return [];
}

export function parseScript(
  content: string,
  format: ImportFormat = 'auto',
  mapping: FieldMapping = {},
  fileName?: string,
): ScriptLine[] {
  const f = format === 'auto' ? detectFormat(content, fileName) : format;
  switch (f) {
    case 'json':
      return fromData(JSON.parse(content), mapping);
    case 'yaml':
      return fromData(YAML.parse(content), mapping);
    case 'csv':
    case 'tsv': {
      const r = Papa.parse<Record<string, unknown>>(content.trim(), {
        header: true,
        skipEmptyLines: true,
        delimiter: f === 'tsv' ? '\t' : '',
      });
      return fromRows(r.data, mapping);
    }
    case 'srt':
    case 'vtt':
      return parseCues(content, f);
    case 'book':
      return narrationLines([{ title: '', text: content }]);
    case 'markdown':
    case 'text': {
      // Markdown headings still become lines (they are read out), and also name the section of what follows.
      let section: string | undefined;
      return content
        .split(/\r?\n/)
        .map((raw) => {
          const heading = f === 'markdown' ? raw.match(/^\s*#+\s+(.+)$/) : null;
          if (heading) section = (heading[1] as string).trim();
          const l = (f === 'markdown' ? raw.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^#+\s+/, '') : raw).trim();
          return { l, section };
        })
        .filter((x) => x.l)
        .map(({ l: line, section: sec }, i): ScriptLine => {
          // "key: text", "key<TAB>text" or "[Character] text"
          const kv = line.match(/^([A-Za-z][\w.-]{0,63})\s*(?::|\t|=)\s*(.+)$/);
          const cast = line.match(/^\[([^\]]+)\]\s*(.+)$/);
          const out: ScriptLine = kv
            ? { key: kv[1] as string, text: (kv[2] as string).trim() }
            : cast
              ? { key: slug(i), text: (cast[2] as string).trim(), character: cast[1] }
              : { key: slug(i), text: line };
          // "[SFX] door creaks" / "[Music] calm piano" make sound lines.
          const k = cast ? kindOf(cast[1]) : undefined;
          if (k && k !== 'speech') {
            out.kind = k;
            delete out.character;
          }
          if (sec && f === 'markdown') out.section = sec;
          return out;
        });
    }
  }
}

/* --------------------------------------------------------------- subtitles */

const CUE_TIME = /(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}/g;

/** SRT and WebVTT: one line per cue, with its start and end. Tags (<i>, {\an8}) are dropped. */
function parseCues(content: string, f: 'srt' | 'vtt'): ScriptLine[] {
  const blocks = content
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .map((b) => b.split(/\r?\n/));
  const out: ScriptLine[] = [];
  for (const b of blocks) {
    const at = b.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const times = (b[at] as string).match(CUE_TIME) ?? [];
    const text = b
      .slice(at + 1)
      .join(' ')
      .replace(/<[^>]+>|\{[^}]+\}/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    const id = at > 0 ? (b[at - 1] as string).trim() : '';
    const n = out.length + 1;
    const key = f === 'srt' && /^\d+$/.test(id) ? `cue_${id.padStart(3, '0')}` : `cue_${String(n).padStart(3, '0')}`;
    // Speaker labels: "<v Fox>text" (WebVTT) or "FOX: text".
    const voiceTag = (b
      .slice(at + 1)
      .join(' ')
      .match(/<v(?:\.[\w.]+)?\s+([^>]+)>/) ?? [])[1];
    out.push({
      key,
      text,
      notes: (b[at] as string).trim(),
      ...(voiceTag ? { character: voiceTag.trim() } : {}),
      ...(times[0] ? { startMs: parseTimecode(times[0]) } : {}),
      ...(times[1] ? { endMs: parseTimecode(times[1]) } : {}),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ books */

/**
 * Long prose for narration (audiobooks, stories): one line per paragraph, long paragraphs split at
 * sentence ends so no line is longer than maxChars (providers cap a request). Keys are ch01_p001.
 */
export function narrationLines(chapters: { title: string; text: string }[], maxChars = 1200): ScriptLine[] {
  const out: ScriptLine[] = [];
  chapters.forEach((ch, ci) => {
    const section = ch.title || (chapters.length > 1 ? `Chapter ${ci + 1}` : undefined);
    const prefix = `ch${String(ci + 1).padStart(2, '0')}`;
    let n = 0;
    const push = (text: string) =>
      out.push({ key: `${prefix}_p${String(++n).padStart(3, '0')}`, text, ...(section ? { section } : {}) });
    if (ch.title) push(ch.title);
    for (const para of ch.text.split(/\r?\n\s*\r?\n/)) {
      const p = para.replace(/\s+/g, ' ').trim();
      if (!p) continue;
      for (const chunk of splitSentences(p, maxChars)) push(chunk);
    }
  });
  return out;
}

/** Split at sentence ends (Latin and Arabic punctuation), packing sentences up to max characters. */
export function splitSentences(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?؟۔…]+[.!?؟۔…]+["'»”)]*\s*|[^.!?؟۔…]+$/g) ?? [text];
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && (cur + s).length > max) {
      out.push(cur.trim());
      cur = '';
    }
    if (s.length > max) {
      // One very long sentence: cut at commas or spaces.
      for (const piece of s.match(new RegExp(`.{1,${max}}(?:[,،;؛]\\s|\\s|$)`, 'g')) ?? [s]) out.push(piece.trim());
      continue;
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}
