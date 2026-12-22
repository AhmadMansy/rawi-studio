import { deadline, failure, sniffAudio, TIMEOUT_MS } from './http.ts';
import {
  type ModelInfo,
  type Provider,
  ProviderError,
  type SynthRequest,
  type SynthResult,
  type VoiceInfo,
} from './types.ts';

/*
 * Any server that speaks OpenAI's speech API: POST {base}/audio/speech with model, input, voice,
 * response_format, speed and instructions. Local engines use this shape (VoiceStudio, Kokoro-FastAPI,
 * LocalAI, Speaches…), and so do some clouds. Checked 2026-12-10:
 *  - OpenAI: POST /v1/audio/speech (see openai.ts).
 *  - VoiceStudio 0.5/0.6 (voicestudio.sh/docs/local-api, its OpenAPI and backend/api/routers/
 *    openai_compat.py): GET /v1/models (OpenAI list), GET /v1/audio/voices → { voices: [{ id,
 *    voice_id, name, type, language }], engines }; on localhost any Bearer value is accepted.
 *  - Kokoro-FastAPI (remsky/Kokoro-FastAPI, api/src/routers/openai_compatible.py): GET /v1/models,
 *    GET /v1/audio/voices → { voices: [{ id, name }] } (plain strings with ?legacy=true).
 *  Other servers may have no voice listing: then the voice is typed by hand (empty list here).
 *
 * The "key" holds the endpoint: `https://host:port/v1`, or `https://host:port/v1|apiKey` when the
 * server wants a key. ("|" because URLs contain ":", which splitKey uses.)
 */

export interface Endpoint {
  base: string;
  apiKey: string;
}

/** `url` or `url|apiKey` → base URL without the trailing slash, and the key (may be empty). */
export function parseEndpoint(
  label: string,
  key: string,
  example = '"http://127.0.0.1:8880/v1", or "https://host/v1|apiKey" when it needs a key',
): Endpoint {
  const i = key.indexOf('|');
  const url = (i < 0 ? key : key.slice(0, i)).trim().replace(/\/+$/, '');
  const apiKey = i < 0 ? '' : key.slice(i + 1).trim();
  let ok = false;
  try {
    const u = new URL(url);
    ok = (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.host);
  } catch {
    ok = false;
  }
  if (!ok) throw new ProviderError(`${label}: write the endpoint as ${example}.`, 400, false, { auth: true });
  return { base: url, apiKey };
}

const authHeaders = (ep: Endpoint, json = false): Record<string, string> => ({
  ...(ep.apiKey ? { Authorization: `Bearer ${ep.apiKey}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

/** fetch, with "cannot reach the server" as a clear error that is not about the key. */
export async function reach(label: string, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: deadline(timeoutMs, init.signal ?? undefined) });
  } catch (e) {
    const why = e instanceof Error && e.name === 'TimeoutError' ? 'it did not answer in time' : 'is it running?';
    throw new ProviderError(`Cannot reach ${label} at ${new URL(url).origin} (${why})`, 503);
  }
}

/** A failed answer from a self-hosted server: 404/409/422/503 are about the model or input, not the key. */
export function serverFailure(label: string, res: Response): Promise<ProviderError> {
  return failure(label, res, (status) =>
    status === 404 || status === 409 || status === 422 || status === 503 ? { quota: false, auth: false } : undefined,
  );
}

async function getJson(label: string, ep: Endpoint, path: string): Promise<unknown> {
  const res = await reach(label, `${ep.base}${path}`, { headers: authHeaders(ep) }, 30_000);
  if (!res.ok) throw await serverFailure(label, res);
  return res.json();
}

/** GET {base}/models, speech models only where the server says which are which. */
export async function listSpeechModels(label: string, ep: Endpoint): Promise<ModelInfo[]> {
  const r = (await getJson(label, ep, '/models')) as {
    data?: { id: string; voicestudio?: { kind?: string } }[];
  };
  return (r.data ?? [])
    .filter((m) => m.voicestudio?.kind !== 'stt' && !/whisper|transcri|\bstt\b|embed/i.test(m.id))
    .map((m) => ({ id: m.id, label: m.id }));
}

type VoiceEntry =
  | string
  | { id?: string; voice_id?: string; name?: string; language?: string; description?: string; type?: string };

/** GET {base}/audio/voices (VoiceStudio, Kokoro-FastAPI): strings or objects. */
export async function listServerVoices(label: string, ep: Endpoint, search?: string): Promise<VoiceInfo[]> {
  const r = (await getJson(label, ep, '/audio/voices')) as { voices?: VoiceEntry[] } | VoiceEntry[];
  const list = Array.isArray(r) ? r : (r.voices ?? []);
  const all: VoiceInfo[] = [];
  for (const v of list) {
    if (typeof v === 'string') all.push({ id: v, name: v });
    else {
      const id = v.id ?? v.voice_id;
      if (!id) continue;
      all.push({
        id,
        name: v.name ?? id,
        language: v.language ?? undefined,
        description: v.description,
        category: v.type === 'profile' ? 'mine' : v.type,
      });
    }
  }
  const q = search?.toLowerCase();
  return q ? all.filter((v) => `${v.id} ${v.name}`.toLowerCase().includes(q)) : all;
}

/** POST {base}/audio/speech in OpenAI's shape, plus any server-specific fields in `extra`. */
export async function speech(
  label: string,
  ep: Endpoint,
  req: SynthRequest,
  opts: { format?: string; extra?: Record<string, unknown>; timeoutMs?: number } = {},
): Promise<SynthResult> {
  const body: Record<string, unknown> = {
    model: req.model,
    input: req.text,
    voice: req.voice,
    response_format: opts.format ?? 'mp3',
  };
  if (req.style) body.instructions = req.style;
  if (req.settings?.speed) body.speed = Math.min(4, Math.max(0.25, req.settings.speed));
  Object.assign(body, opts.extra);
  const res = await reach(
    label,
    `${ep.base}/audio/speech`,
    { method: 'POST', headers: authHeaders(ep, true), body: JSON.stringify(body), signal: req.signal },
    opts.timeoutMs ?? TIMEOUT_MS,
  );
  if (!res.ok) throw await serverFailure(label, res);
  const audio = Buffer.from(await res.arrayBuffer());
  // A server may fall back to another format (VoiceStudio sends WAV when it has no encoder).
  return {
    audio,
    ...sniffAudio(audio, res.headers.get('content-type') ?? ''),
    model: req.model,
    chars: req.text.length,
  };
}

const LABEL = 'OpenAI-compatible endpoint';

export const openaiCompatible: Provider = {
  id: 'openai-compatible',
  label: LABEL,
  capabilities: ['tts', 'voices', 'styleInstructions', 'speed'],
  defaultModel: 'tts-1',
  defaultVoice: 'alloy',
  keyFormat: 'http://host:port/v1 or https://host/v1|apiKey',
  envVar: 'OPENAI_COMPATIBLE_TTS_URL',
  about: {
    configurableEndpoint: true,
    notes:
      'Text goes to the address you enter. An address on this computer (127.0.0.1, localhost) keeps it ' +
      'local, for example VoiceStudio (http://127.0.0.1:3900/v1) or Kokoro-FastAPI (http://127.0.0.1:8880/v1); ' +
      'any other address is a server elsewhere. Voices are listed when the server has GET /audio/voices; ' +
      'otherwise type the voice name.',
  },

  async listModels(key) {
    try {
      return await listSpeechModels(LABEL, parseEndpoint(LABEL, key));
    } catch {
      return [];
    }
  },

  async listVoices(key, search) {
    try {
      return await listServerVoices(LABEL, parseEndpoint(LABEL, key), search);
    } catch {
      return [];
    }
  },

  async verifyKey(key) {
    const ep = parseEndpoint(LABEL, key);
    try {
      await getJson(LABEL, ep, '/models');
    } catch (e) {
      // Some servers have no model list: any answer on the voices route proves the address.
      if (e instanceof ProviderError && e.status === 404) await getJson(LABEL, ep, '/audio/voices');
      else throw e;
    }
  },

  async synthesize(key, req) {
    if (!req.voice) throw new ProviderError('Choose or type a voice first.', 400);
    return speech(LABEL, parseEndpoint(LABEL, key), req);
  },
};
