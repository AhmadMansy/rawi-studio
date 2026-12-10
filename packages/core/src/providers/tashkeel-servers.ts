import type { KeyService } from './anthropic.ts';
import { hasArabic } from './http.ts';
import { type Endpoint, parseEndpoint, reach, serverFailure } from './openai-compatible.ts';
import { ProviderError } from './types.ts';

/*
 * Tashkeel servers (M1c): diacritization services reached at an address the user enters, kept as a
 * key service so the address (and token) live in the keychain and rotate like keys. Checked 2026-12-10.
 *
 * Mishkal (linuxscout/mishkal, GPL-3.0, rule-based; github.com/linuxscout/mishkal, last push 2025-09):
 *   GET {base}/ajaxGet?text=…&action=TashkeelText&lastmark=1 → {"result": "<vocalized text>", "order": …}
 *   - Both server versions in the repo answer that GET: interfaces/web/mishkal-webserver.py (okasha2,
 *     http://127.0.0.1:8080, route /ajaxGet; reads lastmark, default "0") and mishkal_flask.py (route
 *     /ajaxGet; options from the query string). Only GET is common to both (the Flask POST wants JSON,
 *     the older one a form), so long text is split to keep the URL short.
 *   - lastmark=1 keeps case endings and punctuation; with the default "0" the server drops the last
 *     mark of every word and also punctuation and numbers.
 *   - The author's public server is https://tahadz.com/mishkal (live 2026-12-10, no key, no published
 *     terms or limits). Its handler logs the submitted text (adawaty.py writelog), so prefer a server
 *     you run yourself for unpublished scripts.
 *
 * Inference endpoint (Hugging Face Inference Endpoints or any server with the same shape):
 *   POST {url}  Authorization: Bearer <token>  {"inputs": ["line", …], "parameters": {"max_new_tokens": n}}
 *   → [{"generated_text": "…"}, …]   (huggingface.co/docs/inference-endpoints/supported_tasks,
 *   text2text-generation; the toolkit passes `inputs` to a transformers pipeline, which takes a list).
 *   Text-generation-inference servers take one string: on 400/422 for a list we send lines one by one.
 *   Answers read: generated_text / translation_text / result / text, as an object, string or array.
 *   Free serverless HF inference serves no diacritization model (Hub search, 2026-12-10), so this
 *   is for an endpoint you deploy (for example a ByT5 diacritizer) or a small server of your own.
 *
 * The "key" holds the address: `url`, or `url|token` when the server wants a bearer token.
 */

export const MISHKAL_LABEL = 'Mishkal server';
export const INFERENCE_LABEL = 'Tashkeel endpoint (Hugging Face / custom)';

/* --------------------------------------------------------------- Mishkal */

const MISHKAL_EXAMPLE = '"http://127.0.0.1:8080" (your own Mishkal) or "https://tahadz.com/mishkal"';

export function mishkalEndpoint(key: string): Endpoint {
  const ep = parseEndpoint(MISHKAL_LABEL, key, MISHKAL_EXAMPLE);
  // People paste the page or the API address; both mean the same base.
  return { ...ep, base: ep.base.replace(/\/(ajaxGet|index\.html?|main)$/i, '') };
}

const bearer = (ep: Endpoint): Record<string, string> => (ep.apiKey ? { Authorization: `Bearer ${ep.apiKey}` } : {});

export const mishkalUrl = (ep: Endpoint, text: string) =>
  `${ep.base}/ajaxGet?${new URLSearchParams({ text, action: 'TashkeelText', lastmark: '1' })}`;

/** One TashkeelText call; returns the vocalized text. */
export async function mishkalRequest(ep: Endpoint, text: string): Promise<string> {
  const url = mishkalUrl(ep, text);
  const res = await reach(MISHKAL_LABEL, url, { headers: bearer(ep) }, 60_000);
  if (!res.ok) throw await serverFailure(MISHKAL_LABEL, res);
  // The server says application/x-javascript; the body is JSON.
  const body = await res.text();
  let j: { result?: unknown } | null = null;
  try {
    j = JSON.parse(body) as { result?: unknown };
  } catch {
    j = null;
  }
  if (typeof j?.result !== 'string')
    throw new ProviderError(
      `${MISHKAL_LABEL} at ${new URL(url).origin} did not answer like Mishkal. Use the address of the Mishkal page (the folder that has /ajaxGet).`,
      502,
    );
  return j.result;
}

export const mishkalKeys: KeyService = {
  id: 'mishkal',
  label: 'Mishkal (tashkeel server address)',
  envVar: 'RAWI_MISHKAL_URL',
  keyUrl: 'https://github.com/linuxscout/mishkal#web-server-linux-windows',
  keyFormat: 'http://127.0.0.1:8080 or https://tahadz.com/mishkal',
  async verifyKey(key) {
    const out = await mishkalRequest(mishkalEndpoint(key), 'سلام');
    if (!hasArabic(out)) throw new ProviderError(`${MISHKAL_LABEL} answered without Arabic text.`, 502);
  },
};

/* ---------------------------------------------------- inference endpoint */

const INFERENCE_EXAMPLE = '"https://xyz.endpoints.huggingface.cloud|hf_token" or "http://127.0.0.1:8000/diacritize"';

export function inferenceEndpoint(key: string): Endpoint {
  return parseEndpoint(INFERENCE_LABEL, key, INFERENCE_EXAMPLE);
}

/** The text in one item of an answer: a string, {generated_text}, or a one-item list of those. */
function itemText(x: unknown): string | null {
  if (typeof x === 'string') return x;
  if (Array.isArray(x)) return x.length === 1 ? itemText(x[0]) : null;
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    for (const k of ['generated_text', 'translation_text', 'result', 'text'])
      if (typeof o[k] === 'string') return o[k] as string;
  }
  return null;
}

/** Read the texts out of an answer for `n` inputs; null when the shape is not understood. */
export function inferenceTexts(body: unknown, n: number): string[] | null {
  let list: unknown = body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const o = body as Record<string, unknown>;
    const inner = o.result ?? o.results ?? o.outputs ?? o.generated_text ?? o.text;
    list = Array.isArray(inner) ? inner : n === 1 ? [body] : null;
  }
  if (!Array.isArray(list)) return n === 1 && typeof list === 'string' ? [list] : null;
  // One input may come back as [{generated_text}] or [[{generated_text}]].
  if (n === 1 && list.length !== 1) return null;
  const out = list.map(itemText);
  return out.length === n && out.every((s): s is string => s !== null) ? out : null;
}

/** Servers that took one string at a time (text-generation-inference); remembered per address. */
const oneAtATime = new Set<string>();

/** Byte-level models (ByT5) write two bytes per letter and per mark; leave room for both. */
const maxNewTokens = (inputs: string[]) =>
  Math.min(2048, 16 + Math.ceil(2.5 * Math.max(0, ...inputs.map((s) => Buffer.byteLength(s)))));

async function postInputs(ep: Endpoint, inputs: string | string[], n: number): Promise<string[]> {
  const res = await reach(
    INFERENCE_LABEL,
    ep.base,
    {
      method: 'POST',
      headers: { ...bearer(ep), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        inputs,
        parameters: { max_new_tokens: maxNewTokens(Array.isArray(inputs) ? inputs : [inputs]) },
      }),
    },
    180_000,
  );
  if (!res.ok) throw await serverFailure(INFERENCE_LABEL, res);
  const body = (await res.json().catch(() => {
    throw new ProviderError(`${INFERENCE_LABEL} did not answer with JSON.`, 502);
  })) as unknown;
  const out = inferenceTexts(body, n);
  if (!out)
    throw new ProviderError(
      `${INFERENCE_LABEL} answered in a shape Rawi does not read: expected [{"generated_text": "…"}] for ${n} input${n === 1 ? '' : 's'}.`,
      502,
    );
  return out;
}

/** Diacritize several texts; a list when the server takes one, else one request each. */
export async function inferenceRequest(ep: Endpoint, inputs: string[]): Promise<string[]> {
  if (inputs.length === 1 || oneAtATime.has(ep.base)) {
    const out: string[] = [];
    for (const s of inputs) out.push(...(await postInputs(ep, s, 1)));
    return out;
  }
  try {
    return await postInputs(ep, inputs, inputs.length);
  } catch (e) {
    if (!(e instanceof ProviderError) || (e.status !== 400 && e.status !== 422)) throw e;
    oneAtATime.add(ep.base);
    return inferenceRequest(ep, inputs);
  }
}

export const inferenceKeys: KeyService = {
  id: 'tashkeel-endpoint',
  label: 'Tashkeel endpoint (Hugging Face / custom server)',
  envVar: 'RAWI_TASHKEEL_ENDPOINT',
  keyUrl: 'https://huggingface.co/docs/inference-endpoints/index',
  keyFormat: 'https://xyz.endpoints.huggingface.cloud|hf_token',
  async verifyKey(key) {
    const [out] = await inferenceRequest(inferenceEndpoint(key), ['سلام']);
    if (!out || !hasArabic(out)) throw new ProviderError(`${INFERENCE_LABEL} answered without Arabic text.`, 502);
  },
};
