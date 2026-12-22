import { randomBytes } from 'node:crypto';
import { audioBlob, deadline, HOUR, hasArabic, sniffAudio, TIMEOUT_MS } from './http.ts';
import { type DesignedVoice, type Provider, ProviderError, type SynthResult, type VoiceInfo } from './types.ts';

/* MiniMax speech (international). Checked 2026-12-06: POST /v1/t2a_v2 and /v1/get_voice,
 * Bearer key. Errors come back as HTTP 200 with base_resp.status_code ≠ 0.
 * Voice lab checked 2026-12-10 (platform.minimax.io/docs/api-reference):
 *  - POST /v1/files/upload (multipart: purpose=voice_clone, file: mp3/m4a/wav, 10 s–5 min, ≤ 20 MB)
 *    → file.file_id, an int64 that can exceed 2^53, so it is read from the raw text.
 *  - POST /v1/voice_clone: file_id, voice_id (8–256 chars, starts with a letter, [A-Za-z0-9_-],
 *    not ending in - or _), need_noise_reduction, language_boost. A cloned voice that is not used
 *    within 7 days is deleted.
 *  - POST /v1/voice_design: prompt, preview_text (≤ 500 chars, required, billed) → voice_id,
 *    trial_audio (hex). The voice exists as soon as it is designed: "saving" only names it here.
 *  - POST /v1/delete_voice: voice_type voice_cloning | voice_generation, voice_id. */
const BASE = 'https://api.minimax.io/v1';

const EMOTIONS = ['happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm', 'fluent', 'whisper'];

type BaseResp = { base_resp?: { status_code: number; status_msg?: string } };

/** Map MiniMax status codes onto the shared error kinds. */
export function minimaxError(code: number, msg = ''): ProviderError {
  const text = `MiniMax ${code}: ${msg}`;
  if ([1004, 2049, 401, 403].includes(code)) return new ProviderError(text, 401, false, { auth: true });
  if ([1008, 2053, 2056, 2067].includes(code)) return new ProviderError(text, 402, true, { retryAfterMs: HOUR });
  if ([1002, 1039, 429].includes(code)) return new ProviderError(text, 429, true, { retryAfterMs: 20_000 });
  // 2038: the account may not clone yet (verification): the key is fine for everything else.
  if (code === 2038) return new ProviderError(text, 403, false, { scope: true });
  if ([2022, 2069].includes(code)) return new ProviderError(text, 404); // model gone: try the next one
  if ([1000, 1001].includes(code)) return new ProviderError(text, 503);
  return new ProviderError(text, 400);
}

async function call(key: string, path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
  const text = await checked(
    await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: deadline(TIMEOUT_MS, signal),
    }),
  );
  return JSON.parse(text);
}

/** The text of a MiniMax reply; base_resp.status_code ≠ 0 is an error even with HTTP 200. */
async function checked(res: Response): Promise<string> {
  const text = await res.text();
  let json: BaseResp;
  try {
    json = JSON.parse(text) as BaseResp;
  } catch {
    throw new ProviderError(`MiniMax HTTP ${res.status}: ${text.slice(0, 300)}`, res.status || 0, res.status === 429, {
      auth: res.status === 401 || res.status === 403,
    });
  }
  const code = json.base_resp?.status_code ?? (res.ok ? 0 : res.status);
  if (code !== 0) throw minimaxError(code, json.base_resp?.status_msg);
  return text;
}

/** ISO 639-1 → MiniMax language_boost name (the languages in its enum that Rawi users need most). */
const BOOST: Record<string, string> = {
  ar: 'Arabic',
  en: 'English',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
  tr: 'Turkish',
  fa: 'Persian',
  he: 'Hebrew',
  hi: 'Hindi',
  id: 'Indonesian',
  ms: 'Malay',
  ru: 'Russian',
  zh: 'Chinese',
  ja: 'Japanese',
  ko: 'Korean',
};

/** A voice_id MiniMax accepts: starts with a letter, 8+ chars, ends with a letter or digit. */
export function newVoiceId(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '')
    .slice(0, 24);
  return `rawi${slug}${randomBytes(4).toString('hex')}`;
}

const PREVIEW_AR = 'مرحبًا، هذا صوت جديد صُمِّم من وصف مكتوب. أتمنى أن يعجبك.';
const PREVIEW_EN = 'Hello! This is a new voice, designed from a written description. I hope you like how it sounds.';

export const minimax: Provider = {
  id: 'minimax',
  label: 'MiniMax',
  capabilities: ['tts', 'voices', 'speed', 'emotion', 'voiceClone', 'voiceDesign'],
  defaultModel: 'speech-2.8-hd',
  defaultVoice: '',
  envVar: 'MINIMAX_API_KEY',
  keyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key',
  emotions: EMOTIONS,
  about: {
    notes:
      'Cloud service: text and voice samples are sent to MiniMax. Cloning uses one recording (the first, ' +
      '10 s–5 min); a cloned voice not used within 7 days is deleted by MiniMax. Designed voices are created ' +
      'right away (the preview line is billed).',
  },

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
    const r = (await call(
      key,
      '/t2a_v2',
      {
        model: req.model,
        text: req.text,
        stream: false,
        voice_setting: voice,
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
        language_boost: hasArabic(req.text) ? 'Arabic' : 'auto',
        output_format: 'hex',
      },
      req.signal,
    )) as { data?: { audio?: string } | null; extra_info?: { usage_characters?: number } };
    if (!r.data?.audio) throw new ProviderError('MiniMax returned no audio', 0);
    return {
      audio: Buffer.from(r.data.audio, 'hex'),
      mime: 'audio/mpeg',
      ext: 'mp3',
      model: req.model,
      chars: r.extra_info?.usage_characters ?? req.text.length,
    };
  },
  async cloneVoice(key, req): Promise<VoiceInfo> {
    const clip = req.files[0];
    if (!clip) throw new ProviderError('Add a recording to clone a voice.', 400);
    const form = new FormData();
    form.append('purpose', 'voice_clone');
    form.append('file', audioBlob(clip.data, clip.mime), clip.name);
    const up = await checked(
      await fetch(`${BASE}/files/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    );
    const fileId = up.match(/"file_id"\s*:\s*"?(\d+)/)?.[1];
    if (!fileId) throw new ProviderError('MiniMax did not return a file id for the recording', 0);
    const voiceId = newVoiceId(req.name);
    const rest: Record<string, unknown> = { voice_id: voiceId, need_noise_reduction: req.removeNoise ?? false };
    const boost = req.language ? BOOST[req.language.slice(0, 2).toLowerCase()] : undefined;
    if (boost) rest.language_boost = boost;
    // file_id goes in as written: JSON.parse/stringify would round an int64 past 2^53.
    await call(key, '/voice_clone', `{"file_id":${fileId},${JSON.stringify(rest).slice(1)}`);
    return { id: voiceId, name: req.name, description: req.description, language: req.language, category: 'cloned' };
  },

  async designVoice(key, req): Promise<DesignedVoice[]> {
    const arabic = req.language ? req.language.startsWith('ar') : hasArabic(`${req.text ?? ''}${req.description}`);
    const preview = (req.text?.trim() || (arabic ? PREVIEW_AR : PREVIEW_EN)).slice(0, 500);
    const r = (await call(key, '/voice_design', { prompt: req.description, preview_text: preview })) as {
      voice_id?: string;
      trial_audio?: string;
    };
    if (!r.voice_id || !r.trial_audio) throw new ProviderError('MiniMax returned no designed voice', 0);
    const audio = Buffer.from(r.trial_audio, 'hex');
    return [{ previewId: r.voice_id, audio, ...sniffAudio(audio) }];
  },

  async saveDesignedVoice(_key, input): Promise<VoiceInfo> {
    // MiniMax keeps the voice from the design call; there is no separate save or rename.
    return { id: input.previewId, name: input.name, description: input.description, category: 'designed' };
  },

  async deleteVoice(key, voiceId) {
    const first = voiceId.startsWith('ttv-') ? 'voice_generation' : 'voice_cloning';
    try {
      await call(key, '/delete_voice', { voice_type: first, voice_id: voiceId });
    } catch (e) {
      // 2013 = invalid input: the voice is of the other kind.
      if (!(e instanceof ProviderError) || !/^MiniMax 2013:/.test(e.message)) throw e;
      const other = first === 'voice_cloning' ? 'voice_generation' : 'voice_cloning';
      await call(key, '/delete_voice', { voice_type: other, voice_id: voiceId });
    }
  },
};
