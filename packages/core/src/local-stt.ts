import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeFloat } from './audio.ts';
import { whisperMel } from './dsp.ts';
import { speechProbabilities } from './local-audio.ts';
import { modelJson, modelReady, type Ort, requireModel, type Session, serially, withSession } from './models.ts';
import type { WordTiming } from './providers/types.ts';
import type { SttEngine, SttResult } from './stt.ts';

/*
 * Speech-to-text on this computer: Whisper (OpenAI, MIT) as ONNX, free and offline. Exports by
 * onnx-community, checked 2026-12-25; the "_timestamped" ones also return the decoder's cross-attention,
 * from which word times are read the way openai/whisper does it (alignment heads, median filter, dynamic
 * time warping). Long recordings are cut at pauses found by Silero VAD, and pieces without speech are
 * skipped, which also stops Whisper from inventing text in silence.
 */

const MODELS: Record<string, { encoder: string; decoder: string; words: boolean }> = {
  'whisper-small': {
    encoder: 'onnx/encoder_model_int8.onnx',
    decoder: 'onnx/decoder_model_merged_int8.onnx',
    words: true,
  },
  'whisper-turbo': { encoder: 'onnx/encoder_model_q4.onnx', decoder: 'onnx/decoder_model_merged_q4.onnx', words: true },
  'whisper-dialect': {
    encoder: 'onnx/encoder_model_int8.onnx',
    decoder: 'onnx/decoder_model_merged_q4.onnx',
    words: false,
  },
  'whisper-quran': {
    encoder: 'onnx/encoder_model_int8.onnx',
    decoder: 'onnx/decoder_model_merged_q4.onnx',
    words: false,
  },
};

interface GenerationConfig {
  alignment_heads?: [number, number][];
  begin_suppress_tokens?: number[];
  suppress_tokens?: number[];
  decoder_start_token_id: number;
  eos_token_id: number | number[];
  lang_to_id: Record<string, number>;
  no_timestamps_token_id: number;
  task_to_id: { transcribe: number };
}
interface ModelConfig {
  num_mel_bins: number;
  decoder_layers: number;
  decoder_attention_heads: number;
  d_model: number;
}

/* ------------------------------------------------------------------- tokens */

/** GPT-2's printable stand-ins for bytes, reversed. */
const byteOf = (() => {
  const direct = [...range(33, 126), ...range(161, 172), ...range(174, 255)];
  const map = new Map<string, number>(direct.map((b) => [String.fromCharCode(b), b]));
  let n = 0;
  for (let b = 0; b < 256; b++) if (!direct.includes(b)) map.set(String.fromCharCode(256 + n++), b);
  return map;
})();
function range(a: number, b: number): number[] {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

const vocabs = new Map<string, string[]>();
function vocabOf(id: string): string[] {
  let v = vocabs.get(id);
  if (!v) {
    v = [];
    for (const [t, i] of Object.entries(modelJson<Record<string, number>>(id, 'vocab.json'))) v[i] = t;
    vocabs.set(id, v);
  }
  return v;
}

const bytesOf = (token: string) => [...token].map((c) => byteOf.get(c) ?? 63);

/** Tokens grouped into words: a word starts at a token that begins with a space (scripts with spaces). */
function wordsOf(tokens: number[], vocab: string[]): { word: string; from: number; to: number }[] {
  const groups: { bytes: number[]; from: number; to: number }[] = [];
  tokens.forEach((t, i) => {
    const b = bytesOf(vocab[t] ?? '');
    const last = groups.at(-1);
    if (last && b[0] !== 32) {
      last.bytes.push(...b);
      last.to = i + 1;
    } else groups.push({ bytes: b, from: i, to: i + 1 });
  });
  return groups
    .map((g) => ({ word: Buffer.from(g.bytes).toString('utf8').trim(), from: g.from, to: g.to }))
    .filter((w) => w.word);
}

/* ---------------------------------------------------------------- alignment */

/** Median of a sliding window of 7 along the last axis. */
function median7(row: Float32Array): Float32Array {
  const n = row.length;
  const out = new Float32Array(n);
  const w = new Float32Array(7);
  for (let i = 0; i < n; i++) {
    for (let k = -3; k <= 3; k++) {
      let j = i + k;
      if (j < 0) j = -j;
      if (j >= n) j = 2 * (n - 1) - j;
      w[k + 3] = row[Math.max(0, Math.min(n - 1, j))] as number;
    }
    out[i] = w.slice().sort()[3] as number;
  }
  return out;
}

/** Start frame of each token along the cheapest monotonic path through the attention. */
export function alignTokens(heads: Float32Array[][], frames: number): number[] {
  const tokens = heads[0]?.length ?? 0;
  const m = new Float64Array(tokens * frames);
  for (const head of heads) {
    const rows = head.map((r) => median7(r.subarray(0, frames)));
    for (let f = 0; f < frames; f++) {
      let mean = 0;
      for (const r of rows) mean += r[f] as number;
      mean /= tokens;
      let sd = 0;
      for (const r of rows) sd += ((r[f] as number) - mean) ** 2;
      sd = Math.sqrt(sd / Math.max(1, tokens - 1)) || 1e-9;
      for (let t = 0; t < tokens; t++)
        m[t * frames + f] = (m[t * frames + f] as number) + ((rows[t] as Float32Array)[f] as number) / sd - mean / sd;
    }
  }
  const cost = new Float64Array((tokens + 1) * (frames + 1)).fill(Number.POSITIVE_INFINITY);
  const step = new Uint8Array((tokens + 1) * (frames + 1));
  const w = frames + 1;
  cost[0] = 0;
  for (let t = 1; t <= tokens; t++)
    for (let f = 1; f <= frames; f++) {
      const d = cost[(t - 1) * w + f - 1] as number;
      const up = cost[(t - 1) * w + f] as number;
      const left = cost[t * w + f - 1] as number;
      const best = Math.min(d, up, left);
      step[t * w + f] = best === d ? 0 : best === up ? 1 : 2;
      cost[t * w + f] = best - (m[(t - 1) * frames + f - 1] as number);
    }
  const start = new Array<number>(tokens).fill(0);
  let t = tokens;
  let f = frames;
  while (t > 0 && f > 0) {
    start[t - 1] = f - 1;
    const s = step[t * w + f];
    if (s !== 2) t--;
    if (s !== 1) f--;
  }
  return start;
}

/* ----------------------------------------------------------------- decoding */

function argmax(x: Float32Array, banned: Set<number>): number {
  let best = -1;
  let v = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < x.length; i++)
    if ((x[i] as number) > v && !banned.has(i)) {
      v = x[i] as number;
      best = i;
    }
  return best;
}

function logProb(x: Float32Array, i: number): number {
  let max = Number.NEGATIVE_INFINITY;
  for (const v of x) if (v > max) max = v;
  let sum = 0;
  for (const v of x) sum += Math.exp(v - max);
  return (x[i] as number) - max - Math.log(sum);
}

/** The same few tokens again and again: Whisper is stuck. Returns how many tokens to drop, or 0. */
function loopLength(tokens: number[]): number {
  for (let n = 1; n <= 12; n++) {
    const times = n < 3 ? 8 : 4;
    if (tokens.length < n * times) continue;
    let same = true;
    for (let i = 1; i <= n * (times - 1) && same; i++) same = tokens.at(-i) === tokens.at(-i - n);
    if (same) return n * (times - 1);
  }
  return 0;
}

interface Piece {
  tokens: number[];
  words: WordTiming[];
}

async function decodePiece(
  id: string,
  x: Float32Array,
  lang: { token: number | null },
  signal?: AbortSignal,
): Promise<Piece> {
  const files = MODELS[id] as (typeof MODELS)[string];
  const gen = modelJson<GenerationConfig>(id, 'generation_config.json');
  const cfg = modelJson<ModelConfig>(id, 'config.json');
  const mel = whisperMel(x, cfg.num_mel_bins);
  const hidden = await withSession(id, files.encoder, async (s, ort) => {
    const r = await s.run({ input_features: new ort.Tensor('float32', mel, [1, cfg.num_mel_bins, 3000]) });
    return r.last_hidden_state as InstanceType<Ort['Tensor']>;
  });
  return withSession(id, files.decoder, async (s, ort) => {
    const run = decoder(s, ort, cfg, hidden);
    const start = gen.decoder_start_token_id;
    if (lang.token === null) {
      const { logits } = await run([start], true);
      let best = -1;
      for (const t of Object.values(gen.lang_to_id))
        if (best < 0 || (logits[t] as number) > (logits[best] as number)) best = t;
      lang.token = best;
    }
    const eos = [gen.eos_token_id].flat();
    const end = eos[0] as number;
    const banned = new Set(gen.suppress_tokens ?? []);
    // Everything from the start token on is control: languages, tasks, timestamps.
    for (let t = start; t < start + 1700; t++) banned.add(t);
    const first = new Set([...banned, ...(gen.begin_suppress_tokens ?? [])]);
    const heads = files.words ? (gen.alignment_heads ?? []) : [];
    const attention: Float32Array[][] = heads.map(() => []);
    const tokens: number[] = [];
    let sum = 0;
    let input = [start, lang.token, gen.task_to_id.transcribe, gen.no_timestamps_token_id];
    for (let n = 0; n < 220; n++) {
      signal?.throwIfAborted();
      const r = await run(input, n === 0);
      heads.forEach(([layer, head], i) => {
        const a = r.cross(layer);
        const [, , q, k] = a.dims as [number, number, number, number];
        const at = (head * q + q - 1) * k;
        (attention[i] as Float32Array[]).push((a.data as Float32Array).slice(at, at + k));
      });
      const next = argmax(r.logits, n ? banned : first);
      if (next === end || next < 0) break;
      sum += logProb(r.logits, next);
      tokens.push(next);
      const extra = loopLength(tokens);
      if (extra) {
        tokens.splice(-extra);
        for (const a of attention) a.length = tokens.length + 1;
        break;
      }
      input = [next];
    }
    // Text Whisper itself does not believe is usually made up over noise.
    if (!tokens.length || sum / tokens.length < -1.6) return { tokens: [], words: [] };
    const words: WordTiming[] = [];
    if (heads.length) {
      const frames = Math.max(1, Math.min(1500, Math.ceil(x.length / 320)));
      for (const a of attention) while (a.length < tokens.length + 1) a.push(a.at(-1) as Float32Array);
      const at = alignTokens(attention, frames);
      for (const w of wordsOf(tokens, vocabOf(id))) {
        const from = (at[w.from] as number) * 0.02;
        words.push({ word: w.word, start: from, end: Math.max(from + 0.02, (at[w.to] ?? frames) * 0.02) });
      }
    }
    return { tokens, words };
  });
}

/** One step of the merged decoder, which keeps its own past. */
function decoder(s: Session, ort: Ort, cfg: ModelConfig, hidden: InstanceType<Ort['Tensor']>) {
  type T = InstanceType<Ort['Tensor']>;
  let past: Record<string, T> = {};
  const empty = () =>
    new ort.Tensor('float32', new Float32Array(0), [
      1,
      cfg.decoder_attention_heads,
      0,
      cfg.d_model / cfg.decoder_attention_heads,
    ]);
  return async (ids: number[], fresh: boolean) => {
    const feeds: Record<string, T> = {
      input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
      encoder_hidden_states: hidden,
      use_cache_branch: new ort.Tensor('bool', [!fresh], [1]),
    };
    for (const name of s.inputNames)
      if (name.startsWith('past_key_values.')) feeds[name] = fresh ? empty() : (past[name] as T);
    const r = await s.run(feeds);
    const next: Record<string, T> = {};
    for (const name of Object.keys(feeds)) {
      if (!name.startsWith('past_key_values.')) continue;
      // The keys of the audio are computed once; later steps return them empty.
      const got = r[name.replace('past_key_values', 'present')] as T;
      next[name] = name.includes('.encoder.') && !fresh ? (past[name] as T) : got;
    }
    past = next;
    const l = r.logits as T;
    const size = l.dims[2] as number;
    const data = l.data as Float32Array;
    return { logits: data.subarray(data.length - size), cross: (layer: number) => r[`cross_attentions.${layer}`] as T };
  };
}

/* ------------------------------------------------------------------- pieces */

/** Cut 16 kHz audio at pauses into pieces Whisper can take (30 s), leaving out long silences. */
export function speechPieces(prob: Float32Array, samples: number): { from: number; to: number }[] {
  const step = 512;
  const max = Math.floor((28 * 16000) / step);
  const out: { from: number; to: number }[] = [];
  const talk = (i: number) => (prob[i] as number) > 0.4;
  let i = 0;
  while (i < prob.length) {
    while (i < prob.length && !talk(i)) i++;
    if (i >= prob.length) break;
    const from = Math.max(0, i - 8);
    let end = i;
    let quiet = 0;
    let cut = -1;
    let best = 0;
    for (let k = i; k < prob.length && k - from < max; k++) {
      if (talk(k)) {
        end = k;
        quiet = 0;
      } else if (++quiet >= 4) {
        // Prefer the last long pause; one of 0.4 s near the end beats a longer one early on.
        const score = Math.min(quiet, 16) + ((k - from) / max) * 12;
        if (score >= best) {
          best = score;
          cut = k - (quiet >> 1);
        }
        if (quiet > 60) break;
      }
    }
    const reached = end - from >= max - 12 && end + 1 < prob.length;
    const to = reached ? (cut > i ? cut : end + 1) : end + 9;
    out.push({ from: from * step, to: Math.min(samples, to * step) });
    i = Math.max(i + 1, to);
  }
  return out;
}

/** Alignment gives the pause after a word to the word; take back what the speech detector calls silence. */
export function trimToSpeech(words: WordTiming[], prob: Float32Array): WordTiming[] {
  const step = 512 / 16000;
  return words.map((w) => {
    const a = Math.floor(w.start / step);
    const b = Math.min(prob.length - 1, Math.ceil(w.end / step) - 1);
    let last = b;
    while (last > a && (prob[last] as number) < 0.4) last--;
    let first = a;
    while (first < last && (prob[first] as number) < 0.4) first++;
    if ((prob[last] ?? 0) < 0.4) return w;
    const start = Math.max(w.start, first * step);
    return { ...w, start: round3(start), end: round3(Math.max(start + 0.02, Math.min(w.end, (last + 1) * step))) };
  });
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

export async function transcribeLocal(
  id: string,
  file: string,
  o: { language?: string; signal?: AbortSignal; onProgress?: (share: number) => void } = {},
): Promise<SttResult> {
  const files = MODELS[id];
  if (!files) throw new Error(`Unknown local speech model "${id}". Known: ${Object.keys(MODELS).join(', ')}`);
  requireModel(id);
  const [x] = (await decodeFloat(file, 16000)) as [Float32Array];
  const gen = modelJson<GenerationConfig>(id, 'generation_config.json');
  const wanted = o.language?.split('-')[0]?.toLowerCase();
  const lang = { token: wanted ? (gen.lang_to_id[`<|${wanted}|>`] ?? null) : null };
  const prob = await speechProbabilities(x);
  const pieces = speechPieces(prob, x.length);
  const text: string[] = [];
  const words: WordTiming[] = [];
  const vocab = vocabOf(id);
  for (const [n, p] of pieces.entries()) {
    const r = await serially(() => decodePiece(id, x.subarray(p.from, p.to), lang, o.signal), o.signal);
    text.push(
      Buffer.from(r.tokens.flatMap((t) => bytesOf(vocab[t] ?? '')))
        .toString('utf8')
        .trim(),
    );
    const at = p.from / 16000;
    for (const w of r.words) words.push({ word: w.word, start: w.start + at, end: w.end + at });
    o.onProgress?.((n + 1) / pieces.length);
  }
  return { text: text.filter(Boolean).join(' '), ...(files.words ? { words: trimToSpeech(words, prob) } : {}) };
}

export const localStt: SttEngine = {
  id: 'local',
  label: 'Whisper (this computer, free)',
  keyProvider: 'local',
  needsKey: false,
  ready: (model) => modelReady(model),
  models: [
    { id: 'whisper-small', label: 'Whisper small', note: '250 MB; word timings', words: true },
    { id: 'whisper-turbo', label: 'Whisper large-v3 turbo', note: '760 MB; most accurate; word timings', words: true },
    { id: 'whisper-dialect', label: 'Whisper small, Arabic dialects', note: '360 MB; no word timings' },
  ],
  defaultModel: 'whisper-small',
  async transcribe(_key, model, audio, language) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-stt-'));
    try {
      const file = path.join(dir, `audio${path.extname(audio.name) || '.mp3'}`);
      fs.writeFileSync(file, audio.data);
      return await transcribeLocal(model, file, { language });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
};
