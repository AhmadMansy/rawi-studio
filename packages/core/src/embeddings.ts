import { Tokenizer } from '@huggingface/tokenizers';
import { decodeFloat } from './audio.ts';
import { openDb } from './db.ts';
import { clapMel, normalize } from './dsp.ts';
import { modelJson, type Ort, requireModel, serially, withSession } from './models.ts';

/*
 * Meaning as numbers, on this computer. Checked 2026-12-25 on the model cards:
 *  - multilingual-e5-small (MIT): 384 numbers per text in about 100 languages; "query: " before every text,
 *    mean of the token vectors.
 *  - CLAP larger general (Apache-2.0): sounds and English descriptions in one space of 512 numbers, so a
 *    description finds the sounds that fit it. Audio: the first 10 s at 48 kHz.
 */

const tokenizers = new Map<string, Tokenizer>();
function tokenizerOf(model: string): Tokenizer {
  let t = tokenizers.get(model);
  if (!t) {
    t = new Tokenizer(modelJson(model, 'tokenizer.json'), modelJson(model, 'tokenizer_config.json'));
    tokenizers.set(model, t);
  }
  return t;
}

function cached(model: string, ref: string, stamp: string): Float32Array | null {
  const r = openDb()
    .prepare('SELECT vector FROM embeddings WHERE model = ? AND ref = ? AND stamp = ?')
    .get(model, ref, stamp) as { vector: Uint8Array } | undefined;
  return r ? new Float32Array(r.vector.slice().buffer) : null;
}

function keep(model: string, ref: string, stamp: string, v: Float32Array): void {
  openDb()
    .prepare(
      `INSERT INTO embeddings(model, ref, stamp, vector) VALUES (?, ?, ?, ?)
       ON CONFLICT(model, ref) DO UPDATE SET stamp = excluded.stamp, vector = excluded.vector`,
    )
    .run(model, ref, stamp, new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
}

function tokens(ort: Ort, names: readonly string[], ids: number[]) {
  const shape = [1, ids.length];
  const all = {
    input_ids: () => new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), shape),
    attention_mask: () => new ort.Tensor('int64', new BigInt64Array(ids.length).fill(1n), shape),
    token_type_ids: () => new ort.Tensor('int64', new BigInt64Array(ids.length), shape),
  };
  return Object.fromEntries(Object.entries(all).flatMap(([k, make]) => (names.includes(k) ? [[k, make()]] : [])));
}

/** Meaning of texts in any language; unit vectors in the order given. */
export async function textVectors(
  texts: string[],
  onProgress?: (done: number, total: number) => void,
): Promise<Float32Array[]> {
  const model = 'text-search';
  requireModel(model);
  const out: Float32Array[] = [];
  for (const [i, text] of texts.entries()) {
    let v = cached(model, text, '1');
    if (!v) {
      const ids = tokenizerOf(model).encode(`query: ${text}`).ids.slice(0, 512);
      v = await serially(() =>
        withSession(model, 'onnx/model_quantized.onnx', async (s, ort) => {
          const r = await s.run(tokens(ort, s.inputNames, ids));
          const h = r[s.outputNames[0] as string] as { data: Float32Array; dims: readonly number[] };
          const [, n, d] = h.dims as [number, number, number];
          const sum = new Float64Array(d);
          for (let t = 0; t < n; t++)
            for (let k = 0; k < d; k++) sum[k] = (sum[k] as number) + (h.data[t * d + k] as number);
          return normalize(sum);
        }),
      );
      keep(model, text, '1', v);
    }
    out.push(v);
    onProgress?.(i + 1, texts.length);
  }
  return out;
}

const SOUND = 'sound-search';

/** Where an English description lies among sounds. */
export async function soundTextVector(text: string): Promise<Float32Array> {
  requireModel(SOUND);
  const ids = tokenizerOf(SOUND).encode(text).ids.slice(0, 77);
  return serially(() =>
    withSession(SOUND, 'onnx/text_model_quantized.onnx', async (s, ort) => {
      const r = await s.run(tokens(ort, s.inputNames, ids));
      return normalize((r.text_embeds ?? r[s.outputNames[0] as string])?.data as Float32Array);
    }),
  );
}

/** Where a sound file lies; remembered until the file changes. */
export async function soundVector(file: string, stamp: string): Promise<Float32Array> {
  requireModel(SOUND);
  const hit = cached(SOUND, file, stamp);
  if (hit) return hit;
  const [x] = (await decodeFloat(file, 48000)) as [Float32Array];
  const mel = clapMel(x);
  const v = await serially(() =>
    withSession(SOUND, 'onnx/audio_model_quantized.onnx', async (s, ort) => {
      const r = await s.run({ input_features: new ort.Tensor('float32', mel, [1, 1, mel.length / 64, 64]) });
      return normalize((r.audio_embeds ?? r[s.outputNames[0] as string])?.data as Float32Array);
    }),
  );
  keep(SOUND, file, stamp, v);
  return v;
}
