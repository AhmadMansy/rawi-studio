import { HOUR, hasArabic, TIMEOUT_MS } from './http.ts';
import { type Provider, ProviderError, type SynthResult, type VoiceInfo } from './types.ts';

/* MiniMax speech (international). Checked 2026-12-06: POST /v1/t2a_v2 and /v1/get_voice,
 * Bearer key. Errors come back as HTTP 200 with base_resp.status_code ≠ 0. */
const BASE = 'https://api.minimax.io/v1';

const EMOTIONS = ['happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm', 'fluent', 'whisper'];

type BaseResp = { base_resp?: { status_code: number; status_msg?: string } };

/** Map MiniMax status codes onto the shared error kinds. */
export function minimaxError(code: number, msg = ''): ProviderError {
  const text = `MiniMax ${code}: ${msg}`;
  if ([1004, 2049].includes(code)) return new ProviderError(text, 401, false, { auth: true });
  if ([1008, 2053, 2056, 2067].includes(code)) return new ProviderError(text, 402, true, { retryAfterMs: HOUR });
  if ([1002, 1039].includes(code)) return new ProviderError(text, 429, true, { retryAfterMs: 20_000 });
  if ([2022, 2069].includes(code)) return new ProviderError(text, 404); // model gone: try the next one
  if ([1000, 1001].includes(code)) return new ProviderError(text, 503);
  return new ProviderError(text, 400);
}

async function call(key: string, path: string, body: unknown): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  let json: BaseResp;
  try {
    json = JSON.parse(text) as BaseResp;
  } catch {
    throw new ProviderError(`MiniMax HTTP ${res.status}: ${text.slice(0, 300)}`, res.status || 0, res.status === 429);
  }
  const code = json.base_resp?.status_code ?? (res.ok ? 0 : res.status);
  if (code !== 0) throw minimaxError(code, json.base_resp?.status_msg);
  return json;
}

export const minimax: Provider = {
  id: 'minimax',
  label: 'MiniMax',
  capabilities: ['tts', 'voices', 'speed', 'emotion'],
  defaultModel: 'speech-2.8-hd',
  defaultVoice: '',
  envVar: 'MINIMAX_API_KEY',
  keyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key',
  emotions: EMOTIONS,

  async listModels() {
    return [
      { id: 'speech-2.8-hd', label: 'Speech 2.8 HD', maxChars: 10000 },
      { id: 'speech-2.8-turbo', label: 'Speech 2.8 Turbo', maxChars: 10000 },
      { id: 'speech-2.6-hd', label: 'Speech 2.6 HD', maxChars: 10000 },
      { id: 'speech-2.6-turbo', label: 'Speech 2.6 Turbo', maxChars: 10000 },
      { id: 'speech-02-hd', label: 'Speech 02 HD', maxChars: 10000 },
    ];
  },

  async listVoices(key, search) {
    type V = { voice_id: string; voice_name?: string; description?: string[] };
    const r = (await call(key, '/get_voice', { voice_type: 'all' })) as {
      system_voice?: V[];
      voice_cloning?: V[];
      voice_generation?: V[];
    };
    const map = (v: V, category: string): VoiceInfo => ({
      id: v.voice_id,
      name: v.voice_name ?? v.voice_id,
      description: v.description?.join(' '),
      category,
    });
    const all = [
      ...(r.voice_cloning ?? []).map((v) => map(v, 'cloned')),
      ...(r.voice_generation ?? []).map((v) => map(v, 'designed')),
      ...(r.system_voice ?? []).map((v) => map(v, 'system')),
    ];
    all.sort((a, b) => Number(!/arabic/i.test(a.id)) - Number(!/arabic/i.test(b.id)));
    const q = search?.toLowerCase();
    return q ? all.filter((v) => `${v.id} ${v.name} ${v.description ?? ''}`.toLowerCase().includes(q)) : all;
  },

  async verifyKey(key) {
    await call(key, '/get_voice', { voice_type: 'system' });
  },

  async synthesize(key, req): Promise<SynthResult> {
    if (!req.voice) throw new Error('Choose a MiniMax voice first.');
    const s = req.settings ?? {};
    const voice: Record<string, unknown> = { voice_id: req.voice };
    if (s.speed) voice.speed = Math.min(2, Math.max(0.5, s.speed));
    if (s.emotion) voice.emotion = s.emotion;
    const r = (await call(key, '/t2a_v2', {
      model: req.model,
      text: req.text,
      stream: false,
      voice_setting: voice,
      audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
      language_boost: hasArabic(req.text) ? 'Arabic' : 'auto',
      output_format: 'hex',
    })) as { data?: { audio?: string } | null; extra_info?: { usage_characters?: number } };
    if (!r.data?.audio) throw new ProviderError('MiniMax returned no audio', 0);
    return {
      audio: Buffer.from(r.data.audio, 'hex'),
      mime: 'audio/mpeg',
      ext: 'mp3',
      model: req.model,
      chars: r.extra_info?.usage_characters ?? req.text.length,
    };
  },
};
