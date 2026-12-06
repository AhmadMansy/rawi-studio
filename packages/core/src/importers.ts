import Papa from 'papaparse';
import YAML from 'yaml';

export type ImportFormat = 'auto' | 'text' | 'csv' | 'tsv' | 'json' | 'yaml' | 'srt' | 'markdown';

export interface ScriptLine {
  key: string;
  text: string;
  character?: string;
  style?: string;
  notes?: string;
  voice?: string;
}

/** Which column/field holds what. Unset fields are guessed from common names. */
export interface FieldMapping {
  key?: string;
  text?: string;
  character?: string;
  style?: string;
  notes?: string;
  voice?: string;
}

const GUESS: Record<keyof FieldMapping, string[]> = {
  key: ['key', 'id', 'name', 'slug', 'file', 'filename', 'المفتاح'],
  text: ['text', 'ar', 'arabic', 'en', 'content', 'line', 'script', 'value', 'النص'],
  character: ['character', 'speaker', 'role', 'cast', 'الشخصية'],
  style: ['style', 'tone', 'direction', 'emotion', 'الأسلوب'],
  notes: ['notes', 'note', 'comment', 'ملاحظات'],
  voice: ['voice', 'voice_id', 'الصوت'],
};

export function detectFormat(content: string, fileName?: string): Exclude<ImportFormat, 'auto'> {
  const ext = fileName?.split('.').pop()?.toLowerCase();
  if (ext === 'csv') return 'csv';
  if (ext === 'tsv' || ext === 'tab') return 'tsv';
  if (ext === 'json') return 'json';
  if (ext === 'yaml' || ext === 'yml') return 'yaml';
  if (ext === 'srt') return 'srt';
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
      return {
        key: pick(row, 'key', mapping) ?? slug(i),
        text,
        character: pick(row, 'character', mapping),
        style: pick(row, 'style', mapping),
        notes: pick(row, 'notes', mapping),
        voice: pick(row, 'voice', mapping),
      };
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
      return content
        .trim()
        .split(/\r?\n\s*\r?\n/)
        .map((block) => block.split(/\r?\n/))
        .filter((b) => b.length >= 3)
        .map((b) => ({
          key: `cue_${(b[0] ?? '').trim().padStart(3, '0')}`,
          text: b.slice(2).join(' ').trim(),
          notes: b[1],
        }));
    case 'markdown':
    case 'text':
      return content
        .split(/\r?\n/)
        .map((l) => (f === 'markdown' ? l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^#+\s+/, '') : l).trim())
        .filter(Boolean)
        .map((line, i) => {
          // "key: text", "key<TAB>text" or "[Character] text"
          const kv = line.match(/^([A-Za-z][\w.-]{0,63})\s*(?::|\t|=)\s*(.+)$/);
          const cast = line.match(/^\[([^\]]+)\]\s*(.+)$/);
          if (kv) return { key: kv[1] as string, text: (kv[2] as string).trim() };
          if (cast) return { key: slug(i), text: (cast[2] as string).trim(), character: cast[1] };
          return { key: slug(i), text: line };
        });
  }
}
