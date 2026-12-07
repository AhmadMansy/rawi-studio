import fs from 'node:fs';
import path from 'node:path';
import { looseKey, stripMarks, words } from './arabic.ts';
import { dataDir } from './paths.ts';

/*
 * Verified Quran text. Rawi never diacritizes Quran itself: a Quran span on a line takes its
 * text verbatim from this source, the Tanzil Uthmani text as served by api.alquran.cloud
 * (edition "quran-uthmani", no key needed; checked 2026-12-07). The whole text (≈2 MB) is
 * downloaded once into the data folder and checked: 114 surahs, 6236 ayat.
 *
 * That edition puts the basmala in front of ayah 1 of every surah except al-Fatiha (where it
 * is ayah 1) and at-Tawba (which has none). We remove it there so ayah 1 is only ayah 1. The
 * marks are compared without their order (the text has shadda before fatha in places).
 *
 * References: "2:255" (an ayah), "2:255-257" (a range), "2:255:3-7" (words 3 to 7 of an ayah,
 * Uthmani word numbering), several joined with commas.
 */
const URL = 'https://api.alquran.cloud/v1/quran/quran-uthmani';
const FILE = 'quran-uthmani.json';
export const QURAN_SOURCE = 'Tanzil Uthmani (api.alquran.cloud, edition quran-uthmani)';
const AYAT = 6236;
const BASMALA = stripMarks('بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ');

interface Stored {
  source: string;
  fetchedAt: number;
  /** surahs[s - 1][a - 1] = ayah text */
  surahs: string[][];
}

let cache: Stored | null = null;
const file = () => path.join(dataDir(), FILE);

export function quranAvailable(): boolean {
  return Boolean(cache) || fs.existsSync(file());
}

function check(s: Stored): Stored {
  const n = s.surahs.reduce((a, x) => a + x.length, 0);
  if (s.surahs.length !== 114 || n !== AYAT) throw new Error(`Quran text is incomplete (${s.surahs.length}/${n}).`);
  return s;
}

/** Download the verified text (once) and keep it in the data folder. */
export async function downloadQuran(fetchImpl: typeof fetch = fetch): Promise<{ ayat: number; file: string }> {
  const res = await fetchImpl(URL, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Quran download failed: HTTP ${res.status}`);
  const j = (await res.json()) as {
    data?: { surahs?: { number: number; ayahs: { numberInSurah: number; text: string }[] }[] };
  };
  const surahs = (j.data?.surahs ?? []).map((s) =>
    s.ayahs.map((a) => {
      const t = (a.text.charCodeAt(0) === 0xfeff ? a.text.slice(1) : a.text).trim();
      const ws = t.split(/\s+/);
      if (s.number !== 1 && a.numberInSurah === 1 && ws.length > 4 && stripMarks(ws.slice(0, 4).join(' ')) === BASMALA)
        return ws.slice(4).join(' ');
      return t;
    }),
  );
  const stored = check({ source: QURAN_SOURCE, fetchedAt: Date.now(), surahs });
  fs.writeFileSync(file(), JSON.stringify(stored));
  cache = stored;
  index = null;
  return { ayat: AYAT, file: file() };
}

function load(): Stored {
  if (cache) return cache;
  if (!fs.existsSync(file()))
    throw new Error('The verified Quran text is not downloaded yet. Download it first (Tashkeel → Quran text).');
  cache = check(JSON.parse(fs.readFileSync(file(), 'utf8')) as Stored);
  return cache;
}

export function ayah(surah: number, n: number): string {
  const t = load().surahs[surah - 1]?.[n - 1];
  if (t === undefined) throw new Error(`No ayah ${surah}:${n}.`);
  return t;
}

/** The verified text for a reference such as "2:255", "2:255-257" or "2:255:3-7". */
export function quranText(ref: string): string {
  const parts: string[] = [];
  for (const item of ref
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const m = item.match(/^(\d{1,3}):(\d{1,3})(?:-(\d{1,3}))?(?::(\d{1,3})(?:-(\d{1,3}))?)?$/);
    if (!m) throw new Error(`Bad Quran reference "${item}". Use 2:255, 2:255-257 or 2:255:3-7.`);
    const s = Number(m[1]);
    const a = Number(m[2]);
    const b = m[3] ? Number(m[3]) : a;
    if (m[4] && m[3]) throw new Error(`"${item}": a word range needs a single ayah.`);
    if (b < a) throw new Error(`"${item}": the range is reversed.`);
    for (let n = a; n <= b; n++) {
      const t = ayah(s, n);
      if (!m[4]) {
        parts.push(t);
        continue;
      }
      const ws = t.split(/\s+/);
      const w1 = Number(m[4]);
      const w2 = m[5] ? Number(m[5]) : w1;
      if (w1 < 1 || w2 > ws.length || w2 < w1) throw new Error(`"${item}": ayah ${s}:${n} has ${ws.length} words.`);
      parts.push(ws.slice(w1 - 1, w2).join(' '));
    }
  }
  if (!parts.length) throw new Error('Empty Quran reference.');
  return parts.join(' ');
}

/* ------------------------------------------------------------------ detection */

interface QWord {
  s: number;
  a: number;
  /** 1-based position in its ayah. */
  w: number;
  key: string;
  last: boolean;
}

let index: { words: QWord[]; byPair: Map<string, number[]>; byWord: Map<string, number[]> } | null = null;

function buildIndex() {
  if (index) return index;
  const out: QWord[] = [];
  load().surahs.forEach((ayat, si) => {
    ayat.forEach((t, ai) => {
      const ws = t.split(/\s+/).filter(Boolean);
      ws.forEach((w, wi) => {
        out.push({ s: si + 1, a: ai + 1, w: wi + 1, key: looseKey(w), last: wi === ws.length - 1 });
      });
    });
  });
  const add = (m: Map<string, number[]>, k: string, i: number) => {
    const list = m.get(k);
    if (list) list.push(i);
    else m.set(k, [i]);
  };
  const byPair = new Map<string, number[]>();
  const byWord = new Map<string, number[]>();
  for (let i = 0; i < out.length; i++) {
    add(byWord, out[i]?.key as string, i);
    if (i + 1 < out.length) add(byPair, `${out[i]?.key}|${out[i + 1]?.key}`, i);
  }
  index = { words: out, byPair, byWord };
  return index;
}

export interface QuranMatch {
  /** Word range in the line's text (0-based, inclusive). */
  from: number;
  to: number;
  ref: string;
  text: string;
  /** The same words occur in other places too: check the reference before using it. */
  ambiguous: boolean;
}

/**
 * Walk forward from line word i and Quran word q while they match. A line word may equal two
 * Quran words joined, or two line words one Quran word ("يا أيها" / "يَٰٓأَيُّهَا").
 */
function extend(line: string[], i: number, q: number, qw: QWord[]): { li: number; qi: number } {
  let li = i;
  let qi = q;
  while (li < line.length && qi < qw.length) {
    const l = line[li] as string;
    const k = qw[qi]?.key as string;
    if (l && l === k) {
      li++;
      qi++;
    } else if (li + 1 < line.length && l + line[li + 1] === k) {
      li += 2;
      qi++;
    } else if (qi + 1 < qw.length && k + qw[qi + 1]?.key === l) {
      li++;
      qi += 2;
    } else break;
  }
  return { li, qi };
}

function refFor(qw: QWord[], q1: number, q2: number): string {
  const first = qw[q1] as QWord;
  const lastW = qw[q2] as QWord;
  const parts: string[] = [];
  let i = q1;
  while (i <= q2) {
    const w = qw[i] as QWord;
    let j = i;
    while (j + 1 <= q2 && qw[j + 1]?.s === w.s && qw[j + 1]?.a === w.a) j++;
    const end = qw[j] as QWord;
    parts.push(w.w === 1 && end.last ? `${w.s}:${w.a}` : `${w.s}:${w.a}:${w.w}-${end.w}`);
    i = j + 1;
  }
  // Merge whole consecutive ayat of one surah: "2:255,2:256" → "2:255-256".
  const whole = parts.every((p) => /^\d+:\d+$/.test(p));
  if (whole && parts.length > 1 && first.s === lastW.s) return `${first.s}:${first.a}-${lastW.a}`;
  return parts.join(',');
}

/**
 * Find passages of a line that are Quran (at least 3 words and 9 letters in a row). Used to
 * suggest Quran spans; the user confirms each one.
 */
export function findQuran(text: string): QuranMatch[] {
  const { words: qw, byPair, byWord } = buildIndex();
  const line = words(text).map(looseKey);
  const out: QuranMatch[] = [];
  let i = 0;
  while (i + 1 < line.length) {
    // Start where two line words match two Quran words, or one Quran word written as two.
    const starts = new Set([
      ...(byPair.get(`${line[i]}|${line[i + 1]}`) ?? []),
      ...(byWord.get(`${line[i]}${line[i + 1]}`) ?? []),
    ]);
    let best: { li: number; qi: number; q: number } | null = null;
    let ties = 0;
    for (const q of starts) {
      const r = extend(line, i, q, qw);
      if (!best || r.li > best.li) {
        best = { ...r, q };
        ties = 0;
      } else if (r.li === best.li) ties++;
    }
    const letters = best ? line.slice(i, best.li).join('').length : 0;
    if (best && best.li - i >= 3 && letters >= 9) {
      const ref = refFor(qw, best.q, best.qi - 1);
      out.push({ from: i, to: best.li - 1, ref, text: quranText(ref), ambiguous: ties > 0 });
      i = best.li;
    } else i++;
  }
  return out;
}

/** Forget the loaded text (tests). */
export function resetQuranCache(): void {
  cache = null;
  index = null;
}
