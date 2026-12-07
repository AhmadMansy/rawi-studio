/*
 * Arabic text helpers shared by the engine and the renderer. No Node imports here: the
 * renderer imports this file through `@rawi/core/arabic`.
 *
 * A line's text is split into tokens; word tokens are what tashkeel works on. Two forms of
 * the same word ("كتب" and "كَتَبَ") have the same *base*: the letters without diacritics.
 */

/** Harakat, tanween, shadda, sukun, dagger alef, Quranic annotation marks and tatweel. */
const MARKS = /[\u{0610}-\u{061A}\u{064B}-\u{065F}\u{0670}\u{06D6}-\u{06ED}\u{0640}]/gu;
const WORD = /[\p{L}\p{M}\p{N}]+/gu;

export interface Token {
  /** True for a word, false for the spaces and punctuation between words. */
  word: boolean;
  s: string;
}

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  for (const m of text.matchAll(WORD)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ word: false, s: text.slice(last, i) });
    out.push({ word: true, s: m[0] });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ word: false, s: text.slice(last) });
  return out;
}

export const words = (text: string): string[] =>
  tokenize(text)
    .filter((t) => t.word)
    .map((t) => t.s);

/** Letters without any diacritic. */
export const stripMarks = (s: string): string => s.replace(MARKS, '');
export const baseOf = stripMarks;

/** True when the text has at least one Arabic letter. */
export const hasArabic = (s: string): boolean => /[\u{0621}-\u{064A}\u{0671}-\u{06D3}]/u.test(s);

/** Share (0–1) of the Arabic words that carry at least one diacritic. */
export function diacritizedShare(text: string): number {
  const ws = words(text).filter(hasArabic);
  if (!ws.length) return 0;
  return ws.filter((w) => w !== stripMarks(w)).length / ws.length;
}

/**
 * Loose key for comparing Uthmani and ordinary spelling: no marks, every alef form dropped
 * (Uthmani writes many long vowels with a dagger alef), hamza seats and ta marbuta folded.
 * Only used to *find* Quran passages; the text that is spoken always comes from the source.
 */
export function looseKey(s: string): string {
  return stripMarks(s)
    .replace(/[\u{0622}\u{0623}\u{0625}\u{0627}\u{0671}\u{0672}\u{0673}]/gu, '')
    .replace(/[\u{0649}\u{0626}\u{06CC}]/gu, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ة/g, 'ه')
    .replace(/ء/g, '');
}

/**
 * Rebuild a text from its tokens with some words replaced. `replace(i, word)` gets the word
 * index and returns the word to put there; returning null drops it (used for Quran spans,
 * where a run of words becomes one verified passage).
 */
export function mapWords(text: string, replace: (i: number, w: string) => string | null): string {
  let i = 0;
  let out = '';
  // The spaces before a dropped word go with it.
  let sep = '';
  for (const t of tokenize(text)) {
    if (!t.word) {
      sep += t.s;
      continue;
    }
    const r = replace(i++, t.s);
    if (r !== null) out += sep + r;
    sep = '';
  }
  return out + sep;
}

export interface WordDiff {
  index: number;
  base: string;
  /** One form per source being compared, in the order given. */
  forms: string[];
  /** True when every form is the same. */
  same: boolean;
}

/** Word-by-word comparison of several diacritized versions of the same base text. */
export function compareForms(versions: string[][]): WordDiff[] {
  const n = Math.max(0, ...versions.map((v) => v.length));
  const out: WordDiff[] = [];
  for (let i = 0; i < n; i++) {
    const forms = versions.map((v) => v[i] ?? '');
    out.push({ index: i, base: stripMarks(forms[0] ?? ''), forms, same: forms.every((f) => f === forms[0]) });
  }
  return out;
}

/** Rough Quran detection: Uthmani-only marks (pause signs, alef wasla). Shows a caution only. */
export const looksLikeQuran = (s: string): boolean => /[\u{06D6}-\u{06ED}\u{0671}]/u.test(s);
