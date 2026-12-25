import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { words } from './arabic.ts';
import { decodePcm, pcmToWav } from './audio.ts';
import { speechFrames } from './local-audio.ts';
import { modelReady } from './models.ts';
import type { WordTiming } from './providers/types.ts';
import { alignWords } from './word-align.ts';

/*
 * Several lines in one request. Providers that bill or limit requests make ten short lines cost ten times as
 * much as one, so lines with the same voice are sent together with a long pause between them, and the audio
 * is cut back into one clip per line: at the provider's word times when it gives them, else at the pauses.
 * A cut is only accepted when it is clearly right (the pauses stand out and every clip is as long as its
 * text suggests); otherwise the caller makes the lines one by one.
 */

/** Group items that can share a request, keeping their order: same `group`, within the limits. */
export function groupItems<T>(
  items: T[],
  o: { group: (x: T) => string | null; chars: (x: T) => number; maxLines: number; maxChars: number },
): T[][] {
  const out: T[][] = [];
  const open = new Map<string, { list: T[]; chars: number }>();
  for (const x of items) {
    const g = o.group(x);
    const n = o.chars(x);
    if (g === null) {
      out.push([x]);
      continue;
    }
    const cur = open.get(g);
    if (cur && cur.list.length < o.maxLines && cur.chars + n <= o.maxChars) {
      cur.list.push(x);
      cur.chars += n;
    } else {
      const list = [x];
      out.push(list);
      open.set(g, { list, chars: n });
    }
  }
  return out;
}

/** Sample ranges of the clips in a recording. */
export type Cut = [start: number, end: number];

const FRAME_S = 0.01;
const MIN_PAUSE_S = 0.12;
/** Every chosen pause must be at least this long to count as the end of a line. */
const LINE_PAUSE_S = 0.28;
/** Silence kept before and after each clip. */
const LEAD_S = 0.08;
const TAIL_S = 0.18;

const spokenLetters = (s: string) => Math.max(2, s.replace(/<[^>]*>/g, '').replace(/[^\p{L}\p{N}]/gu, '').length);

const frameOf = (rate: number) => Math.max(1, Math.round(rate * FRAME_S));

interface Pause {
  from: number;
  to: number;
}

/** Speech extent and the pauses inside it, in frames, with a running count of speech frames. */
function findPauses(pcm: Int16Array, rate: number, detected?: Uint8Array) {
  const frame = frameOf(rate);
  const n = Math.floor(pcm.length / frame);
  const db = new Float64Array(n);
  let loudest = -120;
  for (let f = 0; f < n; f++) {
    let sum = 0;
    for (let i = f * frame; i < (f + 1) * frame; i++) sum += (pcm[i] as number) ** 2;
    const v = sum > 0 ? 10 * Math.log10(sum / frame / 32768 ** 2) : -120;
    db[f] = v;
    if (v > loudest) loudest = v;
  }
  const limit = Math.max(loudest - 32, -58);
  const speech = new Uint8Array(n);
  for (let f = 0; f < n; f++) speech[f] = detected ? (detected[f] as number) : (db[f] as number) > limit ? 1 : 0;
  // A click shorter than 30 ms inside a silence is not speech.
  for (let f = 0; f < n; ) {
    if (!speech[f]) {
      f++;
      continue;
    }
    let e = f;
    while (e < n && speech[e]) e++;
    if (e - f < 3) speech.fill(0, f, e);
    f = e;
  }
  const first = speech.indexOf(1);
  const last = speech.lastIndexOf(1);
  const spoken = new Uint32Array(n + 1);
  for (let f = 0; f < n; f++) spoken[f + 1] = (spoken[f] as number) + (speech[f] as number);
  const pauses: Pause[] = [];
  for (let f = Math.max(0, first); f <= last; f++) {
    if (speech[f]) continue;
    let e = f;
    while (!speech[e]) e++;
    if ((e - f) * FRAME_S >= MIN_PAUSE_S) pauses.push({ from: f, to: e });
    f = e;
  }
  return { frame, first, last, spoken, pauses };
}

/**
 * Cut a recording of several texts, read one after another, at the pauses between them. Null when it is not
 * clear where they are.
 */
export function cutAtPauses(
  pcm: Int16Array,
  rate: number,
  texts: string[],
  /** Speech per 10 ms from a speech detector, instead of going by loudness. */
  speech?: Uint8Array,
): Cut[] | null {
  const need = texts.length - 1;
  const { frame, first, last, spoken, pauses } = findPauses(pcm, rate, speech);
  if (first < 0) return null;
  if (need > 0 && pauses.length < need) return null;
  const weight = texts.map(spokenLetters);
  const totalWeight = weight.reduce((a, b) => a + b, 0);
  const speechIn = (a: number, b: number) => ((spoken[b] as number) - (spoken[a] as number)) * FRAME_S;
  const total = speechIn(first, last + 1);
  // How far a clip's speech is from what its text suggests, as a ratio; short clips vary more.
  const ratio = (k: number, a: number, b: number) =>
    (speechIn(a, b) + 0.35) / ((total * (weight[k] as number)) / totalWeight + 0.35);

  const m = pauses.length;
  const long = Math.max(...pauses.map((p) => p.to - p.from), 1);
  const pauseCost = (p: Pause) => 1.5 * Math.log(long / (p.to - p.from));
  // best[k][j]: cheapest way to end text k at pause j.
  const best: number[][] = [];
  const from: number[][] = [];
  for (let k = 0; k < need; k++) {
    const row = new Array<number>(m).fill(Number.POSITIVE_INFINITY);
    const back = new Array<number>(m).fill(-1);
    for (let j = k; j < m; j++) {
      const p = pauses[j] as Pause;
      if (k === 0) row[j] = Math.abs(Math.log(ratio(0, first, p.from))) + pauseCost(p);
      else
        for (let i = k - 1; i < j; i++) {
          const prev = (best[k - 1] as number[])[i] as number;
          if (prev === Number.POSITIVE_INFINITY) continue;
          const c = prev + Math.abs(Math.log(ratio(k, (pauses[i] as Pause).to, p.from))) + pauseCost(p);
          if (c < (row[j] as number)) {
            row[j] = c;
            back[j] = i;
          }
        }
    }
    best.push(row);
    from.push(back);
  }
  const chosen: number[] = [];
  if (need > 0) {
    let end = -1;
    let cost = Number.POSITIVE_INFINITY;
    for (let j = need - 1; j < m; j++) {
      const c =
        ((best[need - 1] as number[])[j] as number) +
        Math.abs(Math.log(ratio(need, (pauses[j] as Pause).to, last + 1)));
      if (c < cost) {
        cost = c;
        end = j;
      }
    }
    for (let k = need - 1; k >= 0; k--) {
      chosen.unshift(end);
      end = (from[k] as number[])[end] as number;
    }
  }

  const len = (j: number) => ((pauses[j] as Pause).to - (pauses[j] as Pause).from) * FRAME_S;
  const picked = new Set(chosen);
  const shortest = Math.min(...chosen.map(len), Number.POSITIVE_INFINITY);
  const longest = Math.max(...chosen.map(len), 0);
  const other = Math.max(0, ...pauses.map((_, j) => (picked.has(j) ? 0 : len(j))));
  const bounds = [first, ...chosen.flatMap((j) => [(pauses[j] as Pause).from, (pauses[j] as Pause).to]), last + 1];
  const ratios = texts.map((_, k) => ratio(k, bounds[2 * k] as number, bounds[2 * k + 1] as number));
  const within = (x: number) => ratios.every((r) => r <= x && r >= 1 / x);
  // Pauses between lines are alike; one much shorter is probably inside a line whose neighbour was skipped.
  if (shortest < LINE_PAUSE_S || shortest < longest * 0.3) return null;
  // Pauses between lines that stand out allow for uneven reading; otherwise the lengths must agree closely.
  if (!(within(2.2) && shortest >= other * 1.2) && !within(1.35)) return null;

  return texts.map((_, k) => {
    const a = (bounds[2 * k] as number) * frame;
    const b = (bounds[2 * k + 1] as number) * frame;
    const prev = k ? (bounds[2 * k - 1] as number) * frame : 0;
    const next = k < need ? (bounds[2 * k + 2] as number) * frame : pcm.length;
    return [
      Math.max(k ? Math.round((prev + a) / 2) : 0, a - Math.round(LEAD_S * rate)),
      Math.min(k < need ? Math.round((b + next) / 2) : pcm.length, b + Math.round(TAIL_S * rate)),
    ];
  });
}

/** Cut at the provider's word times. Null when the words of a line cannot be found in them. */
export function cutAtWords(
  timings: WordTiming[],
  rate: number,
  length: number,
  texts: string[],
): { cuts: Cut[]; timings: WordTiming[][] } | null {
  const lines = texts.map((t) => words(t));
  const flat = lines.flat();
  // A provider's "word" may carry punctuation or be a pause tag.
  const heard = timings.filter((w) => words(w.word).length);
  const at = new Map<number, number>();
  for (const o of alignWords(
    flat,
    heard.map((w) => words(w.word).join('')),
  ))
    if (o.op === 'match' || o.op === 'sub') at.set(o.s, o.h);
  const ranges: [number, number][] = [];
  let i = 0;
  for (const l of lines) {
    const a = at.get(i);
    const b = at.get(i + l.length - 1);
    if (!l.length || a === undefined || b === undefined) return null;
    ranges.push([a, b]);
    i += l.length;
  }
  const cuts: Cut[] = [];
  const out: WordTiming[][] = [];
  for (let k = 0; k < ranges.length; k++) {
    const [a, b] = ranges[k] as [number, number];
    const start = (heard[a] as WordTiming).start;
    const end = (heard[b] as WordTiming).end;
    const prevEnd = k ? (heard[(ranges[k - 1] as [number, number])[1]] as WordTiming).end : 0;
    const nextStart =
      k + 1 < ranges.length ? (heard[(ranges[k + 1] as [number, number])[0]] as WordTiming).start : length / rate;
    if (end <= start || start < prevEnd) return null;
    const from = Math.max(k ? (prevEnd + start) / 2 : 0, start - LEAD_S);
    const to = Math.min(k + 1 < ranges.length ? (end + nextStart) / 2 : length / rate, end + TAIL_S);
    cuts.push([Math.round(from * rate), Math.min(length, Math.round(to * rate))]);
    const r = (x: number) => Math.round((x - from) * 1000) / 1000;
    out.push(heard.slice(a, b + 1).map((w) => ({ word: w.word, start: r(w.start), end: r(w.end) })));
  }
  return { cuts, timings: out };
}

/** One clip as WAV, with 4 ms fades so a cut never clicks. */
function clip(pcm: Int16Array, [a, b]: Cut, rate: number): Buffer {
  const n = Math.max(0, b - a);
  const fade = Math.min(Math.round(rate * 0.004), n >> 1);
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const g = Math.min(1, i / fade, (n - 1 - i) / fade);
    out.writeInt16LE(Math.round((pcm[a + i] as number) * (Number.isFinite(g) ? g : 1)), i * 2);
  }
  return pcmToWav(out, rate);
}

export interface BatchClip {
  wav: Buffer;
  durationMs: number;
  timings?: WordTiming[];
}

const wavRate = (b: Buffer) =>
  b.subarray(0, 4).toString('latin1') === 'RIFF' && b.toString('latin1', 12, 16) === 'fmt ' ? b.readUInt32LE(24) : 0;

/** Cut the audio of a shared request into one clip per text, or null when the cuts would be a guess. */
export async function splitBatch(
  audio: { audio: Buffer; ext: string; timings?: WordTiming[] },
  texts: string[],
): Promise<BatchClip[] | null> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-batch-'));
  try {
    const file = path.join(dir, `all.${audio.ext}`);
    fs.writeFileSync(file, audio.audio);
    const rate = wavRate(audio.audio) || 44100;
    const pcm = await decodePcm(file, rate);
    const byWords = audio.timings?.length ? cutAtWords(audio.timings, rate, pcm.length, texts) : null;
    let cuts = byWords?.cuts ?? cutAtPauses(pcm, rate, texts);
    // Breaths and room noise hide pauses from a loudness gate; the speech detector hears through them.
    if (!cuts && modelReady('vad'))
      cuts = cutAtPauses(pcm, rate, texts, await speechFrames(pcm, rate, Math.floor(pcm.length / frameOf(rate))));
    if (!cuts) return null;
    return cuts.map((c, i) => ({
      wav: clip(pcm, c, rate),
      durationMs: Math.round(((c[1] - c[0]) * 1000) / rate),
      ...(byWords ? { timings: byWords.timings[i] } : {}),
    }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
