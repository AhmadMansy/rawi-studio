import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodePcm, pcmToWav } from './audio.ts';
import { addAudioTake, getLine, getTake } from './engine.ts';
import type { WordTiming } from './providers/types.ts';
import { alignWords } from './qa.ts';
import type { Source, Take } from './types.ts';

/*
 * Word splicing: fix a few words of a take with the same words from another take of the line,
 * instead of throwing away a take that is right except for one word. Cuts fall in the quietest
 * point between words, the donor words are matched in loudness, and both joins are equal-power
 * crossfades. The result is a new take (the originals are kept) with word timings shifted to match,
 * so it can be spliced again.
 */

const RATE = 48000;

export interface SpliceRequest {
  /** The take to fix. */
  baseTakeId: string;
  /** First and last word to replace (indexes into the base take's word timings, inclusive). */
  from: number;
  to: number;
  /** The take the replacement words come from (same line). */
  donorTakeId: string;
  /** Words of the donor take to use; default: the words aligned with the base range. */
  donorFrom?: number;
  donorTo?: number;
  /** Crossfade at each join (default 20 ms). */
  crossfadeMs?: number;
  /** Match the donor words' loudness to the words they replace, within ±6 dB (default true). */
  matchLoudness?: boolean;
  approve?: boolean;
  source?: Source;
}

/** Donor words that correspond to base words `from..to`, by aligning the two word lists; null if none. */
export function mapWordRange(
  base: WordTiming[],
  donor: WordTiming[],
  from: number,
  to: number,
): { from: number; to: number } | null {
  const ops = alignWords(
    base.map((w) => w.word),
    donor.map((w) => w.word),
  );
  const hits: number[] = [];
  for (const o of ops) if (o.op !== 'del' && o.op !== 'ins' && o.s >= from && o.s <= to) hits.push(o.h);
  // Donor words inserted between two mapped words belong to the range too.
  if (!hits.length) return null;
  return { from: Math.min(...hits), to: Math.max(...hits) };
}

/**
 * Cut point between lo and hi (sample indexes): among the quietest 5 ms windows (within 1.5× the
 * minimum energy), the one nearest `prefer`. Preferring a point near the word keeps the pauses of
 * the take being fixed instead of bringing in the donor's.
 */
function quietest(pcm: Int16Array, lo: number, hi: number, prefer: number): number {
  lo = Math.max(0, Math.floor(lo));
  hi = Math.min(pcm.length, Math.ceil(hi));
  const win = Math.round(RATE * 0.005);
  if (hi - lo <= win) return Math.round((lo + hi) / 2);
  const step = Math.max(1, win >> 2);
  const energy: [number, number][] = [];
  for (let i = lo; i + win <= hi; i += step) {
    let e = 0;
    for (let j = i; j < i + win; j++) e += (pcm[j] as number) ** 2;
    energy.push([i + (win >> 1), e / win]);
  }
  const min = Math.min(...energy.map(([, e]) => e));
  const limit = min * 1.5 + 4; // + a floor so digital silence and dither count as equally quiet
  let best = energy[0]?.[0] ?? lo;
  for (const [c, e] of energy) if (e <= limit && Math.abs(c - prefer) < Math.abs(best - prefer)) best = c;
  return best;
}

/** Start and end samples for words `from..to`: in the gaps around them, at a quiet point near the words. */
function cutPoints(pcm: Int16Array, w: WordTiming[], from: number, to: number): [number, number] {
  const first = w[from] as WordTiming;
  const last = w[to] as WordTiming;
  const prevEnd = from > 0 ? (w[from - 1] as WordTiming).end : Math.max(0, first.start - 0.25);
  const nextStart = to + 1 < w.length ? (w[to + 1] as WordTiming).start : Math.min(pcm.length / RATE, last.end + 0.25);
  // Timings are rough at the edges: search a little into the words when the gap is very short,
  // and aim 30 ms outside the word (or the middle of a shorter gap) so soft onsets are not clipped.
  const pad = 0.02;
  const lead = Math.min(0.03, (first.start - prevEnd) / 2);
  const trail = Math.min(0.03, (nextStart - last.end) / 2);
  const a = quietest(
    pcm,
    Math.min(prevEnd, first.start - pad) * RATE,
    Math.max(first.start, prevEnd + pad) * RATE,
    (first.start - Math.max(0, lead)) * RATE,
  );
  const b = quietest(
    pcm,
    Math.min(last.end, nextStart - pad) * RATE,
    Math.max(nextStart, last.end + pad) * RATE,
    (last.end + Math.max(0, trail)) * RATE,
  );
  return [Math.max(0, Math.min(a, pcm.length)), Math.max(0, Math.min(Math.max(b, a + 1), pcm.length))];
}

function rms(pcm: Int16Array, a: number, b: number): number {
  let s = 0;
  for (let i = a; i < b; i++) s += (pcm[i] as number) ** 2;
  return b > a ? Math.sqrt(s / (b - a)) : 0;
}

/** x followed by y, the last n samples of x overlapping the first n of y (equal-power). */
function join(x: Float32Array, y: Float32Array, n: number): Float32Array {
  n = Math.min(n, x.length, y.length);
  const out = new Float32Array(x.length + y.length - n);
  out.set(x.subarray(0, x.length - n), 0);
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    out[x.length - n + i] =
      (x[x.length - n + i] as number) * Math.cos((t * Math.PI) / 2) + (y[i] as number) * Math.sin((t * Math.PI) / 2);
  }
  out.set(y.subarray(n), x.length);
  return out;
}

const slice = (pcm: Int16Array, a: number, b: number, gain = 1) => {
  const out = new Float32Array(Math.max(0, b - a));
  for (let i = 0; i < out.length; i++) out[i] = (pcm[a + i] as number) * gain;
  return out;
};

/** Replace words of a take with words from another take of the same line; returns the new take. */
export async function spliceTakes(req: SpliceRequest): Promise<Take> {
  const base = getTake(req.baseTakeId);
  const donor = getTake(req.donorTakeId);
  if (base.lineId !== donor.lineId) throw new Error('Both takes must belong to the same line.');
  if (base.id === donor.id) throw new Error('Pick another take to take the words from.');
  const bw = base.timings;
  const dw = donor.timings;
  if (!bw?.length || !dw?.length)
    throw new Error('Both takes need word timings: check them with speech-to-text in Review first.');
  const { from, to } = req;
  if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to >= from && to < bw.length))
    throw new Error(`Word range ${from}–${to} is outside the take (0–${bw.length - 1}).`);
  const mapped =
    req.donorFrom !== undefined && req.donorTo !== undefined
      ? { from: req.donorFrom, to: req.donorTo }
      : mapWordRange(bw, dw, from, to);
  if (!mapped) throw new Error('The other take does not say these words. Pick the words in it yourself.');
  if (!(mapped.from >= 0 && mapped.to >= mapped.from && mapped.to < dw.length))
    throw new Error(`Donor word range ${mapped.from}–${mapped.to} is outside the take (0–${dw.length - 1}).`);

  const [bp, dp] = await Promise.all([decodePcm(base.file, RATE), decodePcm(donor.file, RATE)]);
  const [a, b] = cutPoints(bp, bw, from, to);
  const [da, db] = cutPoints(dp, dw, mapped.from, mapped.to);
  const h = Math.round((RATE * Math.max(2, Math.min(100, req.crossfadeMs ?? 20))) / 2000);
  const h1 = Math.min(h, a, da, bp.length - a);
  const h2 = Math.min(h, bp.length - b, dp.length - db, b, db);

  let gain = 1;
  if (req.matchLoudness !== false) {
    const want = rms(bp, a, b);
    const have = rms(dp, da, db);
    if (want > 0 && have > 0) gain = Math.min(2, Math.max(0.5, want / have));
  }
  const head = slice(bp, 0, a + h1);
  const mid = slice(dp, da - h1, db + h2, gain);
  const tail = slice(bp, b - h2, bp.length);
  const mixed = join(join(head, mid, 2 * h1), tail, 2 * h2);
  const pcm = Buffer.alloc(mixed.length * 2);
  for (let i = 0; i < mixed.length; i++)
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(mixed[i] as number))), i * 2);

  // Output time of a donor sample s is a + s - da; of a base sample s after the range, s + (db - da) - (b - a).
  const midShift = (a - da) / RATE;
  const tailShift = (db - da - (b - a)) / RATE;
  const round = (x: number) => Math.round(x * 1000) / 1000;
  const timings: WordTiming[] = [
    ...bw.slice(0, from),
    ...dw
      .slice(mapped.from, mapped.to + 1)
      .map((w) => ({ ...w, start: round(w.start + midShift), end: round(w.end + midShift) })),
    ...bw.slice(to + 1).map((w) => ({ ...w, start: round(w.start + tailShift), end: round(w.end + tailShift) })),
  ];

  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-splice-')), 'out.wav');
  fs.writeFileSync(tmp, pcmToWav(pcm, RATE));
  try {
    return await addAudioTake(getLine(base.lineId).id, fs.readFileSync(tmp), {
      ext: 'wav',
      provider: base.provider,
      model: base.model,
      voice: base.voice,
      textUsed: base.textUsed,
      timings,
      source: req.source ?? 'ui',
      approve: req.approve,
      settings: {
        ...base.settings,
        splice: {
          base: base.id,
          donor: donor.id,
          words: [from, to],
          donorWords: [mapped.from, mapped.to],
          gainDb: Math.round(20 * Math.log10(gain) * 10) / 10,
        },
      },
    });
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}
