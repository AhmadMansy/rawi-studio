import { deadline, failure, getJson, HOUR, TIMEOUT_MS } from './http.ts';
import type { ModelInfo, Provider, SynthResult, VoiceInfo } from './types.ts';

/* OpenAI Speech API. Checked 2026-12-06: POST /v1/audio/speech; all four models are
 * marked for shutdown on 2027-01-06 (successor gpt-realtime-2.1-mini is Realtime-only). */
const BASE = 'https://api.openai.com/v1';
const NOTE = 'Scheduled to shut down on 2027-01-06';

const MODELS: ModelInfo[] = [
  { id: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS (follows style instructions)', maxChars: 4096, note: NOTE },
  { id: 'gpt-4o-mini-tts-2025-12-15', label: 'GPT-4o mini TTS 2025-12-15', maxChars: 4096, note: NOTE },
  { id: 'tts-1-hd', label: 'TTS-1 HD', maxChars: 4096, note: NOTE },
  { id: 'tts-1', label: 'TTS-1', maxChars: 4096, note: NOTE },
];

/* tts-1 / tts-1-hd only have the first nine. marin and cedar are the best quality. */
const VOICES: [string, string][] = [
  ['marin', 'Best quality'],
  ['cedar', 'Best quality'],
  ['alloy', ''],
  ['ash', ''],
  ['coral', ''],
  ['echo', ''],
  ['fable', ''],
  ['nova', ''],
  ['onyx', ''],
  ['sage', ''],
  ['shimmer', ''],
  ['ballad', 'gpt-4o-mini-tts only'],
  ['verse', 'gpt-4o-mini-tts only'],
];

const QUOTA_CODES = /insufficient_quota|credit_balance_exhausted|spend_limit_exceeded|usage_limit_exceeded/;

const headers = (key: string) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });

export const openai: Provider = {
  id: 'openai',
  label: 'OpenAI',
  capabilities: ['tts', 'voices', 'styleInstructions', 'speed'],
  defaultModel: 'gpt-4o-mini-tts',
  defaultVoice: 'marin',
  envVar: 'OPENAI_API_KEY',
  keyUrl: 'https://platform.openai.com/api-keys',

  async listModels() {
    return MODELS;
  },

  async listVoices(_key, search) {
    const all: VoiceInfo[] = VOICES.map(([id, d]) => ({
      id,
      name: id[0]?.toUpperCase() + id.slice(1),
      description: d || undefined,
      language: 'multilingual',
    }));
    const q = search?.toLowerCase();
    return q ? all.filter((v) => `${v.id} ${v.description ?? ''}`.includes(q)) : all;
  },

  async verifyKey(key) {
    await getJson('OpenAI', `${BASE}/models`, headers(key));
  },

  async synthesize(key, req): Promise<SynthResult> {
    const body: Record<string, unknown> = {
      model: req.model,
      input: req.text,
      voice: req.voice,
      response_format: 'mp3',
    };
    if (req.style && !req.model.startsWith('tts-1')) body.instructions = req.style;
    if (req.settings?.speed) body.speed = Math.min(4, Math.max(0.25, req.settings.speed));
    const res = await fetch(`${BASE}/audio/speech`, {
      method: 'POST',
      headers: headers(key),
      body: JSON.stringify(body),
      signal: deadline(TIMEOUT_MS, req.signal),
    });
    if (!res.ok)
      throw await failure('OpenAI', res, (status, text) =>
        status === 429 && QUOTA_CODES.test(text) ? { quota: true, retryAfterMs: HOUR } : undefined,
      );
    return {
      audio: Buffer.from(await res.arrayBuffer()),
      mime: 'audio/mpeg',
      ext: 'mp3',
      model: req.model,
      chars: req.text.length,
    };
  },
};
