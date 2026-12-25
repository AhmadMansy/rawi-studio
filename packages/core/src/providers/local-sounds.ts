import { Tokenizer } from '@huggingface/tokenizers';
import { floatToWav } from '../audio.ts';
import { gaussian, seededRandom } from '../dsp.ts';
import { modelJson, modelPath, modelReady, type Ort, serially, withSession } from '../models.ts';
import { type Provider, ProviderError, type SoundRequest, type SynthResult } from './types.ts';

/*
 * Sound effects and music on this computer: Stable Audio 3 Small (Stability AI), as ONNX graphs exported by
 * moonbox-dev (fp16) and MageKit (4-bit), checked 2026-12-25. The loop around the graphs is the one of their
 * reference pipeline.py, which follows StableAudioModel.generate: T5Gemma tokens, length plus 6 s of headroom,
 * 8 ping-pong steps evenly spaced in log-SNR from -6.2 to 2.0, a decoder run in windows of 128 frames.
 * 44.1 kHz stereo, up to 120 s. Prompts in English (`about.englishPrompts`: the engine translates others).
 *
 * Licence: Stability AI Community License, text encoder under the Gemma Terms of Use; accepted by the user
 * before the download (models.ts). Rawi shows "Powered by Stability AI", as the licence asks.
 */

const RATE = 44100;
const FRAME = 4096;
const HEADROOM = 6;
const STEPS = 8;
const CHUNK = 128;
const OVERLAP = 32;
const MAX_SECONDS = 120;
/** Sound added after a loop and folded into its start, so that the end runs into the beginning. */
const LOOP_FADE = 1.5;

const GRAPHS: Record<string, { text: string; dit: string; decoder: string; tokenizer: string }> = {
  sfx: {
    text: 'fp16/text_encoder.onnx',
    dit: 'fp16/dit.onnx',
    decoder: 'fp16/decoder.onnx',
    tokenizer: 'fp16/tokenizer.json',
  },
  'sfx-lite': {
    text: 'onnx/text_encoder_q4.onnx',
    dit: 'onnx/dit_q4.onnx',
    decoder: 'onnx/decoder_q4.onnx',
    tokenizer: 'tokenizer.json',
  },
  music: {
    text: 'fp16/text_encoder.onnx',
    dit: 'fp16/dit.onnx',
    decoder: 'fp16/decoder.onnx',
    tokenizer: 'fp16/tokenizer.json',
  },
};

/** Noise level before each step, from 1 to 0. */
export const schedule = (steps = STEPS): number[] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    if (i === 0) return 1;
    if (i === steps) return 0;
    const t = 1 - i / steps;
    return 1 / (1 + Math.exp(2 - t * 8.2));
  });

let tokenizer: { model: string; encode: (s: string) => number[] } | null = null;

function encode(model: string, prompt: string): number[] {
  if (tokenizer?.model !== model) {
    const t = new Tokenizer(modelJson(model, (GRAPHS[model] as { tokenizer: string }).tokenizer), {});
    tokenizer = { model, encode: (s) => t.encode(s).ids };
  }
  return tokenizer.encode(prompt).slice(0, 256);
}

/** Stereo sound for a prompt. */
export async function stableAudio(
  model: string,
  o: { prompt: string; seconds: number; seed: number; signal?: AbortSignal; onStep?: (n: number) => void },
): Promise<[Float32Array, Float32Array]> {
  const files = GRAPHS[model] as (typeof GRAPHS)[string];
  const random = seededRandom(o.seed);
  const noise = (n: number) => gaussian(n, random);
  const T = Math.min(1292, Math.ceil(((o.seconds + HEADROOM) * RATE) / (2 * FRAME)) * 2);
  const effective = Math.ceil((o.seconds * RATE) / FRAME);
  const valid = Math.min(effective + Math.floor((HEADROOM * RATE) / FRAME), T);
  const ids = encode(model, o.prompt);
  const pad = <A extends BigInt64Array>(a: A, from: number[]) => {
    for (const [i, v] of from.entries()) a[i] = BigInt(v);
    return a;
  };
  const cond = await withSession(model, files.text, async (s, ort) => {
    const r = await s.run({
      input_ids: new ort.Tensor('int64', pad(new BigInt64Array(256), ids), [1, 256]),
      attention_mask: new ort.Tensor(
        'int64',
        pad(
          new BigInt64Array(256),
          ids.map(() => 1),
        ),
        [1, 256],
      ),
      seconds: new ort.Tensor('float32', [o.seconds], [1]),
    });
    return { cross: r.cross_attn_cond, global: r.global_cond } as Record<
      'cross' | 'global',
      InstanceType<Ort['Tensor']>
    >;
  });
  const size = 256 * T;
  let x = noise(size);
  await withSession(model, files.dit, async (s, ort) => {
    const local = new ort.Tensor('float32', new Float32Array(257 * T), [1, 257, T]);
    const mask = new ort.Tensor(
      'bool',
      Array.from({ length: T }, (_, i) => i < valid),
      [1, T],
    );
    const t = schedule();
    for (let i = 0; i < STEPS; i++) {
      o.signal?.throwIfAborted();
      const now = t[i] as number;
      const next = t[i + 1] as number;
      const r = await s.run({
        x: new ort.Tensor('float32', x, [1, 256, T]),
        t: new ort.Tensor('float32', [now], [1]),
        cross_attn_cond: cond.cross,
        global_cond: cond.global,
        local_add_cond: local,
        padding_mask: mask,
      });
      const v = r[s.outputNames[0] as string]?.data as Float32Array;
      const fresh = next ? noise(size) : null;
      const y = new Float32Array(size);
      for (let k = 0; k < size; k++)
        y[k] = (1 - next) * ((x[k] as number) - now * (v[k] as number)) + (fresh ? next * (fresh[k] as number) : 0);
      x = y;
      o.onStep?.(i + 1);
    }
  });
  o.signal?.throwIfAborted();
  const samples = Math.floor(o.seconds * RATE);
  const out: [Float32Array, Float32Array] = [new Float32Array(samples), new Float32Array(samples)];
  await withSession(model, files.decoder, async (s, ort) => {
    // Windows of 128 frames; each keeps its middle, so the seams fall where both sides have context.
    const starts: number[] = [];
    if (T <= CHUNK) starts.push(0);
    else {
      for (let at = 0; at + CHUNK <= T; at += CHUNK - OVERLAP) starts.push(at);
      if (starts.at(-1) !== T - CHUNK) starts.push(T - CHUNK);
    }
    for (const [i, at] of starts.entries()) {
      const n = Math.min(CHUNK, T);
      const left = i ? OVERLAP / 2 : 0;
      if ((at + left) * FRAME >= samples) break;
      const z = new Float32Array(256 * n);
      for (let c = 0; c < 256; c++) z.set(x.subarray(c * T + at, c * T + at + n), c * n);
      const r = await s.run({
        latents: new ort.Tensor('float32', z, [1, 256, n]),
        noise_latents: new ort.Tensor('float32', noise(256 * n), [1, 256, n]),
        noise_tokens: new ort.Tensor('float32', noise(n * 16 * 768), [n, 16, 768]),
      });
      const audio = r[s.outputNames[0] as string]?.data as Float32Array;
      for (let c = 0; c < 2; c++)
        for (let k = left * FRAME; k < n * FRAME && at * FRAME + k < samples; k++)
          (out[c] as Float32Array)[at * FRAME + k] = Math.max(-1, Math.min(1, audio[c * n * FRAME + k] as number));
    }
  });
  return out;
}

/**
 * Make a sound repeat without a seam: its last `fade` samples are mixed into its first ones and cut off.
 * Equal-power curves keep the level steady for noise-like sound (rain, wind, a crowd).
 */
export function foldLoop(channels: Float32Array[], fade: number): Float32Array[] {
  return channels.map((c) => {
    const n = c.length - fade;
    if (n <= fade) throw new Error('This sound is too short to loop.');
    const out = c.slice(0, n);
    for (let i = 0; i < fade; i++) {
      const a = (i / fade) * (Math.PI / 2);
      out[i] = Math.max(-1, Math.min(1, (c[i] as number) * Math.sin(a) + (c[n + i] as number) * Math.cos(a)));
    }
    return out;
  });
}

async function make(kind: 'sfx' | 'music', req: SoundRequest): Promise<SynthResult> {
  const fallback = kind === 'sfx' && !modelReady('sfx') && modelReady('sfx-lite') ? 'sfx-lite' : kind;
  const model = req.model || fallback;
  if (!(model in GRAPHS)) throw new ProviderError(`Unknown sound model "${model}". Known: sfx, sfx-lite, music`, 404);
  if (!modelReady(model)) {
    try {
      modelPath(model, '');
    } catch (e) {
      throw new ProviderError((e as Error).message, 400);
    }
  }
  const seconds = Math.max(0.5, Math.min(MAX_SECONDS - LOOP_FADE, req.durationSeconds ?? (kind === 'sfx' ? 4 : 30)));
  const loop = Boolean(req.loop);
  const seed = req.seed ?? Math.floor(Math.random() * 2 ** 31);
  // Several clips at once would only slow each other down.
  let sound: Float32Array[];
  try {
    sound = await serially(
      () =>
        stableAudio(model, {
          prompt: req.prompt,
          seconds: seconds + (loop ? Math.min(LOOP_FADE, seconds / 3) : 0),
          seed,
          signal: req.signal,
        }),
      req.signal,
    );
  } catch (e) {
    if (req.signal?.aborted) throw e;
    // The same prompt would fail the same way again: report it instead of retrying.
    throw new ProviderError(`Stable Audio: ${e instanceof Error ? e.message : String(e)}`, 422);
  }
  if (loop) sound = foldLoop(sound, Math.round(Math.min(LOOP_FADE, seconds / 3) * RATE));
  return { audio: floatToWav(sound, RATE), mime: 'audio/wav', ext: 'wav', model, chars: req.prompt.length };
}

export const localSounds: Provider = {
  id: 'local-sounds',
  label: 'Sounds on this computer (Stable Audio 3, free)',
  capabilities: ['soundEffects', 'music', 'seed'],
  defaultModel: 'sfx',
  defaultVoice: '',
  needsKey: false,
  billing: { unit: 'free' },
  about: {
    local: true,
    sfxModel: 'sfx',
    musicModel: 'music',
    englishPrompts: true,
    notes:
      'Powered by Stability AI. Sound effects and instrumental music up to two minutes, made on this computer; ' +
      'nothing is uploaded. Free under 1M US dollars of yearly revenue; commercial use needs a free registration ' +
      'with Stability AI. Prompts work in English: Rawi translates others with your Claude or Gemini key.',
  },
  async listModels() {
    return [
      { id: 'sfx', label: 'Stable Audio 3 Small SFX', note: 'Sound effects; best quality, 1.6 GB' },
      { id: 'sfx-lite', label: 'Stable Audio 3 Small SFX (4-bit)', note: 'Sound effects; 0.5 GB' },
      { id: 'music', label: 'Stable Audio 3 Small Music', note: 'Instrumental music, 1.6 GB' },
    ];
  },
  listVoices: async () => [],
  async synthesize() {
    throw new ProviderError('This generator makes sound effects and music, not speech.', 400);
  },
  soundEffect: (_key, req) => make('sfx', req),
  music: (_key, req) => make('music', req),
};
