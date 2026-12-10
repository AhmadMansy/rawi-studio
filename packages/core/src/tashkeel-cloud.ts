import { hasArabic, stripMarks, words } from './arabic.ts';
import {
  INFERENCE_LABEL,
  inferenceEndpoint,
  inferenceKeys,
  inferenceRequest,
  mishkalEndpoint,
  mishkalKeys,
  mishkalRequest,
  mishkalUrl,
} from './providers/tashkeel-servers.ts';
import { ProviderError } from './providers/types.ts';
import type { TashkeelEngine } from './tashkeel.ts';

/*
 * Tashkeel engines on a server (M1c), behind the same interface as Claude, Gemini and rawi-local.
 * Request shapes and the services checked on 2026-12-10 are in providers/tashkeel-servers.ts.
 *
 * These servers take and return plain text, not word arrays, so:
 *  - each line is cut at the "…" placeholders (Quran, which the caller never sends) into
 *    segments; a placeholder is never sent and comes back as it was;
 *  - the answer is split into words again and matched to the words sent, in order, by their
 *    letters. A word whose letters changed (or that went missing) comes back as "" so the caller
 *    rejects it and keeps the old form; nothing is guessed. Words with no Arabic letter (numbers,
 *    Latin) come back unchanged.
 */

const QURAN = '…';

interface Segment {
  line: number;
  /** Indexes in the line of the words sent. */
  idx: number[];
  words: string[];
}

/** Runs of words between Quran placeholders, line by line. */
export function segmentLines(lines: string[][]): Segment[] {
  const out: Segment[] = [];
  lines.forEach((ws, line) => {
    let cur: Segment | null = null;
    ws.forEach((w, i) => {
      if (w === QURAN || !w.trim()) {
        cur = null;
        return;
      }
      if (!cur) {
        cur = { line, idx: [], words: [] };
        out.push(cur);
      }
      cur.idx.push(i);
      cur.words.push(w);
    });
  });
  return out;
}

/** How far ahead an answer word may be (words the engine added or split). */
const LOOKAHEAD = 4;

/** Match the words of an answer to the words sent; "" for an Arabic word that cannot be matched. */
export function alignServerWords(sent: string[], answer: string): string[] {
  const got = words(answer.normalize('NFC'));
  let j = 0;
  return sent.map((w) => {
    const letters = stripMarks(w);
    for (let k = j; k < Math.min(got.length, j + LOOKAHEAD); k++) {
      const g = got[k] as string;
      if (stripMarks(g) !== letters) continue;
      j = k + 1;
      return hasArabic(w) ? g : w;
    }
    return hasArabic(w) ? '' : w;
  });
}

/** The lines as sent back to the caller: placeholders kept, the rest filled from the segments (or pieces of them). */
function assemble(lines: string[][], segs: Segment[], results: string[][]): string[][] {
  const out = lines.map((ws) => ws.map((w) => (w === QURAN || !w.trim() ? w : '')));
  segs.forEach((s, n) => {
    const r = results[n] ?? [];
    s.idx.forEach((i, k) => {
      (out[s.line] as string[])[i] = r[k] ?? '';
    });
  });
  return out;
}

/* --------------------------------------------------------------- Mishkal */

/** Keep each GET well under the 8 KB request line of common servers (Apache, Paste). */
const MAX_URL = 6000;
/** A full stop between segments so the grammar of one line does not run into the next. */
const SEP = ' .\n';

/** Group segments into requests that fit in one URL; a too-long segment is cut at a word. */
export function mishkalChunks(segs: Segment[], urlOf: (text: string) => string): Segment[][] {
  const fits = (ss: Segment[]) => urlOf(ss.map((s) => s.words.join(' ')).join(SEP)).length <= MAX_URL;
  const pieces: Segment[] = [];
  for (const s of segs) {
    if (fits([s])) {
      pieces.push(s);
      continue;
    }
    let cur: Segment = { line: s.line, idx: [], words: [] };
    s.words.forEach((w, k) => {
      const next = { ...cur, idx: [...cur.idx, s.idx[k] as number], words: [...cur.words, w] };
      if (cur.words.length && !fits([next])) {
        pieces.push(cur);
        cur = { line: s.line, idx: [s.idx[k] as number], words: [w] };
      } else cur = next;
    });
    if (cur.words.length) pieces.push(cur);
  }
  const chunks: Segment[][] = [];
  let cur: Segment[] = [];
  for (const p of pieces) {
    if (cur.length && !fits([...cur, p])) {
      chunks.push(cur);
      cur = [];
    }
    cur.push(p);
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

export const mishkalTashkeel: TashkeelEngine = {
  id: 'mishkal',
  label: 'Mishkal',
  keyProvider: mishkalKeys.id,
  server: true,
  models: [{ id: 'mishkal', label: 'Mishkal (rule-based)', note: 'Free, open source (GPL)' }],
  defaultModel: 'mishkal',
  async diacritize(key, _model, lines) {
    const ep = mishkalEndpoint(key);
    const pieces: Segment[] = [];
    const results: string[][] = [];
    for (const chunk of mishkalChunks(segmentLines(lines), (t) => mishkalUrl(ep, t))) {
      const answer = await mishkalRequest(ep, chunk.map((s) => s.words.join(' ')).join(SEP));
      const aligned = alignServerWords(
        chunk.flatMap((s) => s.words),
        answer,
      );
      let k = 0;
      for (const s of chunk) {
        pieces.push(s);
        results.push(aligned.slice(k, k + s.words.length));
        k += s.words.length;
      }
    }
    return assemble(lines, pieces, results);
  },
};

/* ---------------------------------------------------- inference endpoint */

/** Inputs per request and characters per request. */
const MAX_INPUTS = 16;
const MAX_CHARS = 2000;

export const endpointTashkeel: TashkeelEngine = {
  id: 'tashkeel-endpoint',
  label: 'Tashkeel endpoint',
  keyProvider: inferenceKeys.id,
  server: true,
  models: [{ id: 'endpoint', label: 'The model on your endpoint' }],
  defaultModel: 'endpoint',
  async diacritize(key, _model, lines) {
    const ep = inferenceEndpoint(key);
    const segs = segmentLines(lines);
    const texts = segs.map((s) => s.words.join(' '));
    const answers: string[] = [];
    let batch: string[] = [];
    let size = 0;
    const flush = async () => {
      if (!batch.length) return;
      const got = await inferenceRequest(ep, batch);
      if (got.length !== batch.length)
        throw new ProviderError(`${INFERENCE_LABEL} returned ${got.length} of ${batch.length} texts.`, 502);
      answers.push(...got);
      batch = [];
      size = 0;
    };
    for (const t of texts) {
      if (batch.length >= MAX_INPUTS || (batch.length && size + t.length > MAX_CHARS)) await flush();
      batch.push(t);
      size += t.length;
    }
    await flush();
    return assemble(
      lines,
      segs,
      segs.map((s, n) => alignServerWords(s.words, answers[n] ?? '')),
    );
  },
};

export const SERVER_TASHKEEL_ENGINES: TashkeelEngine[] = [mishkalTashkeel, endpointTashkeel];
