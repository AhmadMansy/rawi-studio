import { looksLikeQuran, stripMarks } from './arabic.ts';
import { openDb } from './db.ts';
import { getLines, getProject, type LineInput, upsertLines } from './engine.ts';
import type { Line } from './types.ts';

/*
 * Find and replace over a whole script. Arabic is matched with or without diacritics, so one search finds
 * a word in the text and in the tashkeel. Lines that hold Quran are never changed, only reported.
 */

export const REPLACE_FIELDS = ['text', 'tashkeel', 'character', 'style', 'notes', 'section'] as const;
export type ReplaceField = (typeof REPLACE_FIELDS)[number];

export interface ReplaceOptions {
  find: string;
  /** What to put there; '' removes the match. */
  replace: string;
  /** Default: text and tashkeel. */
  fields?: ReplaceField[];
  matchCase?: boolean;
  wholeWord?: boolean;
  /** Match Arabic letters whatever their diacritics (default true). */
  ignoreMarks?: boolean;
  keys?: string[];
}

export interface ReplaceMatch {
  key: string;
  field: ReplaceField;
  before: string;
  after: string;
  count: number;
}

export interface ReplacePlan {
  matches: ReplaceMatch[];
  /** Occurrences in all matches. */
  count: number;
  lines: number;
  /** Lines with a match that were left alone because they contain Quran. */
  quran: string[];
}

const MARK = '[\\u0610-\\u061A\\u064B-\\u065F\\u0670\\u06D6-\\u06ED\\u0640]*';
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function pattern(o: ReplaceOptions): RegExp {
  const loose = o.ignoreMarks !== false;
  const body = loose
    ? [...stripMarks(o.find)].map((c) => escapeRe(c) + (/\p{Script=Arabic}/u.test(c) ? MARK : '')).join('')
    : escapeRe(o.find);
  if (!body) throw new Error('Type what to find.');
  const whole = o.wholeWord ? [`(?<![\\p{L}\\p{M}\\p{N}])`, `(?![\\p{L}\\p{M}\\p{N}])`] : ['', ''];
  return new RegExp(`${whole[0]}${body}${whole[1]}`, o.matchCase ? 'gu' : 'giu');
}

const hasQuran = (l: Line): boolean => {
  if (looksLikeQuran(l.text) || looksLikeQuran(l.tashkeel ?? '')) return true;
  const r = openDb().prepare('SELECT tashkeel_doc AS d FROM lines WHERE id = ?').get(l.id) as { d: string | null };
  return Boolean(r?.d && (JSON.parse(r.d) as { quran?: unknown[] }).quran?.length);
};

/** What a replacement would change; nothing is written. */
export function planReplace(projectId: string, o: ReplaceOptions): ReplacePlan {
  const re = pattern(o);
  const fields = o.fields?.length ? o.fields : (['text', 'tashkeel'] as ReplaceField[]);
  for (const f of fields) if (!REPLACE_FIELDS.includes(f)) throw new Error(`Unknown field "${f}".`);
  const matches: ReplaceMatch[] = [];
  const quran: string[] = [];
  const touched = new Set<string>();
  for (const l of getLines(getProject(projectId).id, o.keys?.length ? { keys: o.keys } : {})) {
    const found: ReplaceMatch[] = [];
    for (const field of fields) {
      const before = l[field];
      if (!before) continue;
      let count = 0;
      const after = before.replace(re, () => {
        count++;
        return o.replace;
      });
      if (count && after !== before) found.push({ key: l.key, field, before, after, count });
    }
    if (!found.length) continue;
    if (found.some((m) => m.field === 'text' || m.field === 'tashkeel') && hasQuran(l)) {
      quran.push(l.key);
      continue;
    }
    matches.push(...found);
    touched.add(l.key);
  }
  return { matches, count: matches.reduce((n, m) => n + m.count, 0), lines: touched.size, quran };
}

/** Replace, as one revision (undo takes it all back). Changed lines lose their approval like any edit. */
export function replaceInLines(projectId: string, o: ReplaceOptions): ReplacePlan {
  const plan = planReplace(projectId, o);
  const text = new Map(getLines(projectId).map((l) => [l.key, l.text]));
  const patch = new Map<string, LineInput>();
  for (const m of plan.matches) {
    const p = patch.get(m.key) ?? { key: m.key, text: text.get(m.key) ?? '' };
    (p as unknown as Record<string, unknown>)[m.field] = m.after.trim() || m.field === 'text' ? m.after : null;
    patch.set(m.key, p);
  }
  if (patch.size) upsertLines(projectId, [...patch.values()]);
  return plan;
}
