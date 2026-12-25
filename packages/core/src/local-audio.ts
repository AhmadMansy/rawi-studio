import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { decodeFloat, ffmpegPath, floatToWav } from './audio.ts';
import { dot, fftOf, hann, kaldiFbank, normalize, reflectPad } from './dsp.ts';
import { modelPath, requireModel, serially, withSession } from './models.ts';

/*
 * Audio tools that run on this computer with small ONNX models (models.ts). Inputs, outputs and the signal
 * processing around each graph follow the model cards and reference code, checked 2026-12-25:
 *  - Silero VAD v5: 16 kHz, 512 new samples plus 64 of context, state [2, 1, 128] → speech probability.
 *  - DeepFilterNet3: 48 kHz, 960-point FFT, hop 480, Vorbis window; ERB mask plus a 5-tap complex filter on
 *    the lowest 96 bins (the contract is on the model card of soniqo/DeepFilterNet3-ONNX).
 *  - HTDemucs: 44.1 kHz stereo, 7.8 s segments, waveform and complex spectrogram in, four stems out
 *    (github.com/timcsy/demucs-web, MIT).
 *  - WeSpeaker ResNet34-LM: 80 Kaldi filter banks → a 256-number voice print.
 *  - pyannote segmentation 3.0: 10 s windows → 7 classes (nobody, 3 speakers, 3 pairs) per 17 ms.
 *  - UTMOS22 strong: 16 kHz wave → predicted mean opinion score, 1 to 5.
 *  - AudioSeal: 16 kHz, length a multiple of 320 → watermark to add; detector gives probability and 16 bits.
 */

const run = promisify(execFile);

/* ------------------------------------------------------------------- speech */

const VAD_STEP = 512;

/** Probability of speech for every 32 ms of 16 kHz audio. */
export async function speechProbabilities(x: Float32Array): Promise<Float32Array> {
  return withSession('vad', 'onnx/model.onnx', async (s, ort) => {
    const n = Math.ceil(x.length / VAD_STEP);
    const out = new Float32Array(n);
    let state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
    const sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);
    for (let i = 0; i < n; i++) {
      const input = new Float32Array(VAD_STEP + 64);
      const from = i * VAD_STEP - 64;
      input.set(x.subarray(Math.max(0, from), i * VAD_STEP + VAD_STEP), Math.max(0, -from));
      const r = await s.run({ input: new ort.Tensor('float32', input, [1, input.length]), state, sr });
      out[i] = Number(r.output?.data[0]);
      state = r.stateN as typeof state;
    }
    return out;
  });
}

/** Speech and not, per 10 ms frame of a 16-bit recording. */
export async function speechFrames(pcm: Int16Array, rate: number, frames: number): Promise<Uint8Array> {
  const n = Math.floor((pcm.length * 16000) / rate);
  const x = new Float32Array(n);
  const step = rate / 16000;
  for (let i = 0; i < n; i++) {
    // Average the samples that fall into one output sample: enough of a low-pass for finding speech.
    const a = Math.floor(i * step);
    const b = Math.max(a + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let k = a; k < b; k++) sum += (pcm[k] ?? 0) as number;
    x[i] = sum / (b - a) / 32768;
  }
  const p = await speechProbabilities(x);
  return Uint8Array.from({ length: frames }, (_, f) => {
    const i = Math.min(p.length - 1, Math.floor((f * 160) / VAD_STEP));
    return Math.max(p[i] ?? 0, p[i - 1] ?? 0, p[i + 1] ?? 0) > 0.35 ? 1 : 0;
  });
}

/* -------------------------------------------------------------------- noise */

const DF = { fft: 960, hop: 480, bins: 481, bands: 32, low: 96, order: 5, ahead: 2, alpha: 0.99 };

/** Remove background noise from 48 kHz mono speech. */
export async function denoiseSamples(x: Float32Array): Promise<Float32Array> {
  // Half-minute pieces keep memory small; one second of run-up lets the model settle on the noise.
  const piece = 30 * 48000;
  const lead = 48000;
  const out = new Float32Array(x.length);
  for (let at = 0; at < x.length; at += piece) {
    const from = Math.max(0, at - lead);
    const y = await denoisePiece(x.subarray(from, Math.min(x.length, at + piece)));
    out.set(y.subarray(at - from), at);
  }
  return out;
}

async function denoisePiece(x: Float32Array): Promise<Float32Array> {
  const { fft: N, hop, bins, bands, low, order, ahead, alpha } = DF;
  const aux = fs.readFileSync(modelPath('denoise', 'deepfilter-auxiliary.bin'));
  const consts = new Float32Array(aux.buffer.slice(aux.byteOffset, aux.byteOffset + aux.length));
  const forward = consts.subarray(0, bins * bands);
  const inverse = consts.subarray(bins * bands, 2 * bins * bands);
  const win = consts.subarray(2 * bins * bands);
  const T = Math.ceil((x.length + N) / hop);
  const fft = fftOf(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const specR = new Float32Array(T * bins);
  const specI = new Float32Array(T * bins);
  const erb = new Float32Array(T * bands);
  const cplx = new Float32Array(2 * T * low);
  const mean = Float64Array.from({ length: bands }, (_, b) => -60 - (30 * b) / (bands - 1));
  const unit = Float64Array.from({ length: low }, (_, k) => 0.001 - (0.0009 * k) / (low - 1));
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < N; i++) {
      re[i] = ((x[(t - 1) * hop + i] ?? 0) as number) * (win[i] as number);
      im[i] = 0;
    }
    fft.forward(re, im);
    for (let k = 0; k < bins; k++) {
      specR[t * bins + k] = (re[k] as number) / N;
      specI[t * bins + k] = (im[k] as number) / N;
    }
    for (let b = 0; b < bands; b++) {
      let e = 0;
      for (let k = 0; k < bins; k++) {
        const w = forward[k * bands + b] as number;
        if (w) e += w * ((specR[t * bins + k] as number) ** 2 + (specI[t * bins + k] as number) ** 2);
      }
      const db = 10 * Math.log10(e + 1e-10);
      mean[b] = db * (1 - alpha) + (mean[b] as number) * alpha;
      erb[t * bands + b] = (db - (mean[b] as number)) / 40;
    }
    for (let k = 0; k < low; k++) {
      const a = specR[t * bins + k] as number;
      const b = specI[t * bins + k] as number;
      unit[k] = Math.hypot(a, b) * (1 - alpha) + (unit[k] as number) * alpha;
      const d = Math.sqrt(unit[k] as number);
      cplx[t * low + k] = a / d;
      cplx[(T + t) * low + k] = b / d;
    }
  }
  const { mask, coef } = await withSession('denoise', 'deepfilter.onnx', async (s, ort) => {
    const r = await s.run({
      feat_erb: new ort.Tensor('float32', erb, [1, 1, T, bands]),
      feat_spec: new ort.Tensor('float32', cplx, [1, 2, T, low]),
    });
    return { mask: r.erb_mask?.data as Float32Array, coef: r.df_coefs?.data as Float32Array };
  });
  const sum = new Float64Array(T * hop + N);
  for (let t = 0; t < T; t++) {
    re.fill(0);
    im.fill(0);
    for (let k = 0; k < bins; k++) {
      let a = 0;
      let b = 0;
      if (k < low) {
        for (let o = 0; o < order; o++) {
          const u = t - (order - 1 - ahead) + o;
          if (u < 0 || u >= T) continue;
          const c = (o * T * low + t * low + k) * 2;
          const cr = coef[c] as number;
          const ci = coef[c + 1] as number;
          const sr = specR[u * bins + k] as number;
          const si = specI[u * bins + k] as number;
          a += sr * cr - si * ci;
          b += sr * ci + si * cr;
        }
      } else {
        let g = 0;
        for (let n = 0; n < bands; n++) g += (mask[t * bands + n] as number) * (inverse[n * bins + k] as number);
        a = (specR[t * bins + k] as number) * g;
        b = (specI[t * bins + k] as number) * g;
      }
      re[k] = a;
      im[k] = b;
      if (k && k < N / 2) {
        re[N - k] = a;
        im[N - k] = -b;
      }
    }
    fft.inverse(re, im);
    for (let i = 0; i < N; i++)
      sum[t * hop + i] = (sum[t * hop + i] as number) + (re[i] as number) * N * (win[i] as number);
  }
  return Float32Array.from({ length: x.length }, (_, i) => sum[i + hop] as number);
}

/** Clean a recording; writes a 48 kHz mono WAV. `strength` 0–1 keeps some of the original sound. */
export async function denoiseFile(input: string, output: string, o: { strength?: number } = {}): Promise<void> {
  requireModel('denoise');
  const [x] = (await decodeFloat(input, 48000)) as [Float32Array];
  const y = await serially(() => denoiseSamples(x));
  const k = Math.max(0, Math.min(1, o.strength ?? 1));
  if (k < 1) for (let i = 0; i < y.length; i++) y[i] = (y[i] as number) * k + (x[i] as number) * (1 - k);
  fs.writeFileSync(output, floatToWav([y], 48000));
}

/* -------------------------------------------------- voice / background split */

const HT = { rate: 44100, fft: 4096, hop: 1024, len: 343980, bins: 2048, frames: 336, vocals: 3 };

/** The vocals of one stereo segment of exactly HT.len samples. */
async function vocalsOf(left: Float32Array, right: Float32Array): Promise<[Float32Array, Float32Array]> {
  const { fft: N, hop, len, bins, frames, vocals } = HT;
  const fft = fftOf(N);
  const win = hann(N);
  const scale = Math.sqrt(N);
  const pad = (hop / 2) * 3;
  const spec = new Float32Array(4 * bins * frames);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  [left, right].forEach((ch, c) => {
    const p = reflectPad(reflectPad(ch, pad, pad + frames * hop - len), N / 2, N / 2);
    for (let f = 0; f < frames; f++) {
      for (let i = 0; i < N; i++) {
        re[i] = (p[(f + 2) * hop + i] as number) * (win[i] as number);
        im[i] = 0;
      }
      fft.forward(re, im);
      for (let b = 0; b < bins; b++) {
        spec[(2 * c * bins + b) * frames + f] = (re[b] as number) / scale;
        spec[((2 * c + 1) * bins + b) * frames + f] = (im[b] as number) / scale;
      }
    }
  });
  const wave = new Float32Array(2 * len);
  wave.set(left, 0);
  wave.set(right, len);
  const { time, freq } = await withSession('separate', 'htdemucs_embedded.onnx', async (s, ort) => {
    const feeds: Record<string, InstanceType<typeof ort.Tensor>> = {
      [s.inputNames[0] as string]: new ort.Tensor('float32', wave, [1, 2, len]),
    };
    if (s.inputNames[1]) feeds[s.inputNames[1]] = new ort.Tensor('float32', spec, [1, 4, bins, frames]);
    const r = Object.values(await s.run(feeds));
    return {
      time: r.find((t) => t.dims.length === 4)?.data as Float32Array,
      freq: r.find((t) => t.dims.length === 5)?.data as Float32Array | undefined,
    };
  });
  const out: Float32Array[] = [];
  for (let c = 0; c < 2; c++) {
    const y = Float32Array.from(time.subarray((vocals * 2 + c) * len, (vocals * 2 + c + 1) * len));
    if (freq) {
      const total = (frames + 3) * hop + N;
      const sum = new Float64Array(total);
      const norm = new Float64Array(total);
      const base = vocals * 4 * bins * frames;
      for (let f = 0; f < frames; f++) {
        re.fill(0);
        im.fill(0);
        for (let b = 0; b < bins; b++) {
          const a = (freq[base + (2 * c * bins + b) * frames + f] as number) * scale;
          const d = (freq[base + ((2 * c + 1) * bins + b) * frames + f] as number) * scale;
          re[b] = a;
          im[b] = b ? d : 0;
          if (b) {
            re[N - b] = a;
            im[N - b] = -d;
          }
        }
        fft.inverse(re, im);
        const at = (f + 2) * hop;
        for (let i = 0; i < N; i++) {
          const w = win[i] as number;
          sum[at + i] = (sum[at + i] as number) + (re[i] as number) * w;
          norm[at + i] = (norm[at + i] as number) + w * w;
        }
      }
      const skip = N / 2 + pad;
      for (let i = 0; i < len; i++)
        y[i] = (y[i] as number) + (sum[skip + i] as number) / Math.max(1e-8, norm[skip + i] as number);
    }
    out.push(y);
  }
  return out as [Float32Array, Float32Array];
}

/**
 * Split a recording or video into its voices and everything else (music, effects, room). Works through
 * scratch files in short pieces, so an hour of video does not fill the memory.
 */
export async function separateVoice(
  input: string,
  out: { voice?: string; background?: string },
  o: { onProgress?: (share: number) => void; signal?: AbortSignal } = {},
): Promise<void> {
  requireModel('separate');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-split-'));
  const raw = path.join(dir, 'in.f32');
  const pcm = (['voice', 'background'] as const).filter((k) => out[k]);
  try {
    const io = { windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...(o.signal ? { signal: o.signal } : {}) };
    await run(
      ffmpegPath(),
      ['-y', '-loglevel', 'error', '-i', input, '-vn', '-ac', '2', '-ar', String(HT.rate), '-f', 'f32le', raw],
      io,
    );
    const total = Math.floor(fs.statSync(raw).size / 8);
    if (!total) throw new Error('This file has no sound.');
    const files = pcm.map((k) => ({ k, fd: fs.openSync(path.join(dir, k), 'w') }));
    const fd = fs.openSync(raw, 'r');
    try {
      const { len } = HT;
      const overlap = Math.floor(len / 4);
      const stride = len - overlap;
      let tail: Float32Array[] | null = null;
      for (let at = 0; at < total; at += stride) {
        o.signal?.throwIfAborted();
        const buf = Buffer.alloc(len * 8);
        const n = Math.floor(fs.readSync(fd, buf, 0, buf.length, at * 8) / 8);
        const [l, r] = [new Float32Array(len), new Float32Array(len)];
        for (let i = 0; i < n; i++) {
          l[i] = buf.readFloatLE(i * 8);
          r[i] = buf.readFloatLE(i * 8 + 4);
        }
        const v = await serially(() => vocalsOf(l, r), o.signal);
        // Cross-fade with the end of the piece before.
        if (tail)
          for (let c = 0; c < 2; c++)
            for (let i = 0; i < overlap; i++) {
              const g = i / overlap;
              const x = v[c] as Float32Array;
              x[i] = (x[i] as number) * g + ((tail[c] as Float32Array)[i] as number) * (1 - g);
            }
        const last = at + len >= total;
        const keep = last ? n : stride;
        for (const f of files) {
          const w = Buffer.alloc(keep * 8);
          for (let i = 0; i < keep; i++)
            [l, r].forEach((mix, c) => {
              const voice = (v[c] as Float32Array)[i] as number;
              w.writeFloatLE(f.k === 'voice' ? voice : (mix[i] as number) - voice, (i * 2 + c) * 4);
            });
          fs.writeSync(f.fd, w);
        }
        tail = v.map((x) => x.slice(stride));
        o.onProgress?.(Math.min(1, (at + keep) / total));
        if (last) break;
      }
    } finally {
      fs.closeSync(fd);
      for (const f of files) fs.closeSync(f.fd);
    }
    for (const k of pcm)
      await run(
        ffmpegPath(),
        [
          '-y',
          '-loglevel',
          'error',
          ...['-f', 'f32le', '-ar', String(HT.rate), '-ac', '2'],
          ...['-i', path.join(dir, k), out[k] as string],
        ],
        io,
      );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ----------------------------------------------------------------- speakers */

/** A voice print of 16 kHz speech (unit vector), or null when there is too little of it. */
export async function speakerPrint(x: Float32Array): Promise<Float32Array | null> {
  // Twenty seconds say as much about a voice as an hour.
  const { data, frames } = kaldiFbank(x.length > 320_000 ? x.subarray(0, 320_000) : x);
  if (frames < 40) return null;
  return withSession('speaker', 'onnx/model.onnx', async (s, ort) => {
    const r = await s.run({ [s.inputNames[0] as string]: new ort.Tensor('float32', data, [1, frames, 80]) });
    return normalize(r[s.outputNames[0] as string]?.data as Float32Array);
  });
}

/** Voice print of a file, without its silences. */
export async function filePrint(file: string): Promise<Float32Array | null> {
  const [x] = (await decodeFloat(file, 16000)) as [Float32Array];
  return speakerPrint(trimQuiet(x));
}

/** Drop the quiet parts (they say nothing about the voice). */
function trimQuiet(x: Float32Array): Float32Array {
  const n = Math.floor(x.length / 320);
  const level = Float64Array.from({ length: n }, (_, f) => {
    let s = 0;
    for (let i = f * 320; i < (f + 1) * 320; i++) s += (x[i] as number) ** 2;
    return s / 320;
  });
  const limit = level.reduce((a, b) => Math.max(a, b), 0) * 1e-3;
  const keep = [...level.keys()].filter((f) => (level[f] as number) > limit);
  const out = new Float32Array(keep.length * 320);
  keep.forEach((f, i) => {
    out.set(x.subarray(f * 320, (f + 1) * 320), i * 320);
  });
  return out;
}

export interface SpeakerTurn {
  speaker: number;
  /** Seconds. */
  start: number;
  end: number;
}

const SEG = { len: 160_000, step: 270 / 16000, offset: 721 / 2 / 16000 };
/** Which of a window's three speakers each class means (only the first of an overlapping pair). */
const POWERSET = [-1, 0, 1, 2, 0, 0, 1];

/** Who speaks when. `speakers` fixes the number of people when it is known. */
export async function diarize(
  x: Float32Array,
  o: { speakers?: number; onProgress?: (share: number) => void; signal?: AbortSignal } = {},
): Promise<SpeakerTurn[]> {
  requireModel('diarize', 'speaker');
  interface Local {
    turns: { start: number; end: number }[];
    seconds: number;
    print: Float32Array | null;
  }
  const locals: Local[] = [];
  for (let at = 0; at < x.length; at += SEG.len) {
    o.signal?.throwIfAborted();
    const win = new Float32Array(SEG.len);
    win.set(x.subarray(at, at + SEG.len));
    const classes = await withSession('diarize', 'onnx/model.onnx', async (s, ort) => {
      const r = await s.run({ [s.inputNames[0] as string]: new ort.Tensor('float32', win, [1, 1, SEG.len]) });
      const t = r[s.outputNames[0] as string] as { data: Float32Array; dims: readonly number[] };
      const k = t.dims[2] as number;
      return Array.from({ length: t.dims[1] as number }, (_, f) => {
        let best = 0;
        for (let c = 1; c < k; c++) if ((t.data[f * k + c] as number) > (t.data[f * k + best] as number)) best = c;
        return POWERSET[best] ?? -1;
      });
    });
    for (const who of [0, 1, 2]) {
      const turns: Local['turns'] = [];
      for (let f = 0; f < classes.length; f++) {
        if (classes[f] !== who) continue;
        let e = f;
        while (e + 1 < classes.length && classes[e + 1] === who) e++;
        const start = at / 16000 + (f ? f * SEG.step + SEG.offset : 0);
        const end = Math.min(x.length / 16000, at / 16000 + (e + 1) * SEG.step + SEG.offset);
        if (end - start > 0.05) turns.push({ start, end });
        f = e;
      }
      const seconds = turns.reduce((a, t) => a + t.end - t.start, 0);
      if (seconds < 0.1) continue;
      const audio = new Float32Array(Math.ceil(seconds * 16000) + turns.length);
      let n = 0;
      for (const t of turns) {
        const part = x.subarray(Math.round(t.start * 16000), Math.round(t.end * 16000));
        audio.set(part.subarray(0, audio.length - n), n);
        n += part.length;
      }
      locals.push({ turns, seconds, print: await speakerPrint(audio.subarray(0, n)) });
    }
    o.onProgress?.(Math.min(1, (at + SEG.len) / x.length));
  }
  // Long parts decide who there is; short ones only join the nearest voice.
  const sure = locals.filter((l) => l.print && l.seconds >= 1.2);
  const seeds = sure.length ? sure : locals.filter((l) => l.print);
  const groups = clusterPrints(
    seeds.map((l) => l.print as Float32Array),
    o.speakers,
  );
  const centres = groups.map((g) => centroid(g.map((i) => (seeds[i] as Local).print as Float32Array)));
  const turns: SpeakerTurn[] = [];
  for (const l of locals) {
    const inGroup = groups.findIndex((g) => g.some((i) => seeds[i] === l));
    let speaker = inGroup;
    if (speaker < 0)
      speaker = l.print
        ? centres.reduce(
            (b, c, i) =>
              dot(c, l.print as Float32Array) > dot(centres[b] as Float32Array, l.print as Float32Array) ? i : b,
            0,
          )
        : 0;
    for (const t of l.turns) turns.push({ speaker, ...t });
  }
  turns.sort((a, b) => a.start - b.start);
  // Number people in the order they first speak, and join turns split at a window's edge.
  const order = new Map<number, number>();
  const out: SpeakerTurn[] = [];
  for (const t of turns) {
    if (!order.has(t.speaker)) order.set(t.speaker, order.size);
    const speaker = order.get(t.speaker) as number;
    const last = out.at(-1);
    if (last && last.speaker === speaker && t.start - last.end < 0.3) last.end = Math.max(last.end, t.end);
    else out.push({ ...t, speaker });
  }
  return out;
}

export function centroid(prints: Float32Array[]): Float32Array {
  const sum = new Float64Array(prints[0]?.length ?? 0);
  for (const p of prints) for (let i = 0; i < sum.length; i++) sum[i] = (sum[i] as number) + (p[i] as number);
  return normalize(sum);
}

/** Two groups closer than this are one voice (cosine of voice prints). */
export const SAME_VOICE = 0.45;

/** Group voice prints by voice: join the two closest groups until none are close (or `count` are left). */
export function clusterPrints(prints: Float32Array[], count?: number): number[][] {
  const groups = prints.map((_, i) => [i]);
  const sim = prints.map((a) => prints.map((b) => dot(a, b)));
  const link = (a: number[], b: number[]) => {
    let s = 0;
    for (const i of a) for (const j of b) s += (sim[i] as number[])[j] as number;
    return s / (a.length * b.length);
  };
  while (groups.length > Math.max(1, count ?? 1)) {
    let best = -1;
    let pair: [number, number] = [0, 0];
    for (let i = 0; i < groups.length; i++)
      for (let j = i + 1; j < groups.length; j++) {
        const s = link(groups[i] as number[], groups[j] as number[]);
        if (s > best) {
          best = s;
          pair = [i, j];
        }
      }
    if (!count && best < SAME_VOICE) break;
    const [i, j] = pair;
    (groups[i] as number[]).push(...(groups[j] as number[]));
    groups.splice(j, 1);
  }
  return groups;
}

/* -------------------------------------------------------------- naturalness */

/** Predicted listener rating of speech, 1 (bad) to 5 (excellent). For comparing takes, not as a verdict. */
export async function naturalness(file: string): Promise<number> {
  requireModel('naturalness');
  const [x] = (await decodeFloat(file, 16000)) as [Float32Array];
  // The first 15 seconds: the cost grows with length and the score settles well before.
  const clip = new Float32Array(Math.max(16000, Math.min(x.length, 240_000)));
  clip.set(x.subarray(0, clip.length));
  const v = await serially(() =>
    withSession('naturalness', 'utmos22_strong.onnx', async (s, ort) => {
      const r = await s.run({ wave: new ort.Tensor('float32', clip, [1, clip.length]) });
      return Number(r.mos?.data[0]);
    }),
  );
  return Math.round(Math.max(1, Math.min(5, v)) * 100) / 100;
}

/* ---------------------------------------------------------------- watermark */

const WM_HOP = 320;
const WM_WINDOW = 160_000;

/** The inaudible mark for 16 kHz audio, same length. */
async function markSignal(x: Float32Array, payload: number): Promise<Float32Array> {
  const out = new Float32Array(x.length);
  const bits = BigInt64Array.from({ length: 16 }, (_, i) => BigInt((payload >> (15 - i)) & 1));
  for (let at = 0; at < x.length; at += WM_WINDOW) {
    const part = x.subarray(at, at + WM_WINDOW);
    const padded = new Float32Array(Math.max(WM_HOP * 10, Math.ceil(part.length / WM_HOP) * WM_HOP));
    padded.set(part);
    const mark = await withSession('watermark', 'audioseal_generator_16bits.onnx', async (s, ort) => {
      const r = await s.run({
        audio: new ort.Tensor('float32', padded, [1, 1, padded.length]),
        message: new ort.Tensor('int64', bits, [1, 16]),
      });
      return r.watermark?.data as Float32Array;
    });
    out.set(mark.subarray(0, part.length), at);
  }
  return out;
}

/** Add an inaudible mark that says the audio is synthetic, with a 16-bit number of yours. Writes WAV. */
export async function watermarkFile(input: string, output: string, payload: number): Promise<void> {
  requireModel('watermark');
  const [x] = (await decodeFloat(input, 16000)) as [Float32Array];
  const mark = await serially(() => markSignal(x, payload & 0xffff));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-mark-'));
  try {
    const f = path.join(dir, 'mark.f32');
    fs.writeFileSync(f, Buffer.from(mark.buffer, mark.byteOffset, mark.byteLength));
    // The mark is made at 16 kHz and added to the original at its own rate, which keeps all its detail.
    await run(
      ffmpegPath(),
      [
        ...['-y', '-loglevel', 'error', '-i', input, '-f', 'f32le', '-ar', '16000', '-ac', '1', '-i', f],
        ...['-filter_complex', '[0:a][1:a]amix=inputs=2:duration=first:normalize=0[o]', '-map', '[o]'],
        ...['-c:a', 'pcm_s16le', output],
      ],
      { windowsHide: true, timeout: 300_000 },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export interface WatermarkResult {
  marked: boolean;
  /** Share of the audio in which the mark was found. */
  share: number;
  /** The 16-bit number, when marked. */
  payload?: number;
}

export async function detectWatermark(file: string): Promise<WatermarkResult> {
  requireModel('watermark');
  const [x] = (await decodeFloat(file, 16000)) as [Float32Array];
  let hits = 0;
  let total = 0;
  const bits = new Float64Array(16);
  let windows = 0;
  await serially(async () => {
    // Two minutes are enough to know.
    for (let at = 0; at < Math.min(x.length, 12 * WM_WINDOW); at += WM_WINDOW) {
      const part = x.subarray(at, at + WM_WINDOW);
      if (at && part.length < 16000) break;
      const padded = new Float32Array(Math.max(WM_HOP * 10, Math.ceil(part.length / WM_HOP) * WM_HOP));
      padded.set(part);
      await withSession('watermark', 'audioseal_detector_16bits.onnx', async (s, ort) => {
        const r = await s.run({ audio: new ort.Tensor('float32', padded, [1, 1, padded.length]) });
        const p = r.prob?.data as Float32Array;
        for (let i = 0; i < part.length; i++) if ((p[i] as number) > 0.5) hits++;
        total += part.length;
        const b = r.bits?.data as Float32Array;
        for (let i = 0; i < 16; i++) bits[i] = (bits[i] as number) + (b[i] as number);
        windows++;
      });
    }
  });
  const share = total ? hits / total : 0;
  // Pure tones can fool the score alone; a real mark also has clear bits.
  const clear = [...bits].every((b) => Math.abs(b / Math.max(1, windows) - 0.5) > 0.2);
  const marked = share >= 0.5 && clear;
  return {
    marked,
    share: Math.round(share * 100) / 100,
    ...(marked ? { payload: [...bits].reduce((a, b) => (a << 1) | (b / windows > 0.5 ? 1 : 0), 0) } : {}),
  };
}
