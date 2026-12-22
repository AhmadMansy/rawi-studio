import { audioBlob, deadline, missingPermission } from './http.ts';
import type {
  DesignedVoice,
  ModelInfo,
  Provider,
  SoundRequest,
  SynthResult,
  UsageInfo,
  VoiceInfo,
  WordTiming,
} from './types.ts';
import { ProviderError } from './types.ts';

/*
 * ElevenLabs. Voice lab endpoints checked 2026-12-10 against elevenlabs.io/docs/api-reference:
 *  - POST /v1/text-to-voice/design: voice_description, text (100–1000 chars) or auto_generate_text,
 *    model_id eleven_multilingual_ttv_v2 (default) | eleven_ttv_v3, seed → previews[] with
 *    audio_base_64, generated_voice_id, media_type, duration_secs.
 *  - POST /v1/text-to-voice: voice_name, voice_description, generated_voice_id → voice (voice_id, …).
 *  - POST /v1/voices/add (multipart): name, files[], remove_background_noise, description, labels
 *    → voice_id, requires_verification.
 *  - DELETE /v1/voices/{voice_id} → { status: "ok" }.
 *  - POST /v1/sound-generation: text, duration_seconds 0.5–30, prompt_influence 0–1 (default 0.3),
 *    loop, model_id eleven_text_to_sound_v2 (default) | eleven_text_to_sound_v3 → audio bytes.
 *  - POST /v1/music: prompt, music_length_ms 3000–600000, force_instrumental, model_id
 *    music_v1 (default) | music_v2 | music_v2_5 → audio bytes (seed cannot be used with prompt).
 */
const BASE = 'https://api.elevenlabs.io';
const SFX_MODEL = 'eleven_text_to_sound_v2';
const MUSIC_MODEL = 'music_v1';
const DESIGN_MODEL = 'eleven_multilingual_ttv_v2';
const MP3 = 'output_format=mp3_44100_128';

/** Any ElevenLabs request; a failed one becomes a ProviderError (auth / quota / scope). */
async function request(path: string, key: string, init: RequestInit = {}): Promise<Response> {
  const json = typeof init.body === 'string';
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'xi-api-key': key, ...(json ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
    signal: deadline(path.startsWith('/v1/music') ? 600_000 : 180_000, init.signal ?? undefined),
  });
  if (res.ok) return res;
  const text = await res.text();
  // Out of credits comes back as 401/402 "quota_exceeded"; 429 is too many requests at once.
  const outOfCredits = res.status === 402 || /quota_exceeded|insufficient/i.test(text);
  const quota = outOfCredits || res.status === 429;
  // A restricted key without the permission for this endpoint is still good for the others.
  const scope = !quota && missingPermission(text);
  const auth = !quota && !scope && (res.status === 401 || res.status === 403);
  const retryAfterMs = outOfCredits ? 3_600_000 : quota ? 15_000 : undefined;
  let message = text.slice(0, 400);
  try {
    const d = (JSON.parse(text) as { detail?: { status?: string; message?: string } | string }).detail;
    if (typeof d === 'string') message = d;
    else if (d?.message) message = d.status ? `${d.status}: ${d.message}` : d.message;
  } catch {
    /* not JSON */
  }
  throw new ProviderError(`ElevenLabs HTTP ${res.status}: ${message}`, res.status, quota, {
    auth,
    scope,
    retryAfterMs,
  });
}

async function call(path: string, key: string, init: RequestInit = {}): Promise<unknown> {
  return (await request(path, key, init)).json();
}

/** The design endpoint needs 100–1000 characters of preview text: repeat a short line. */
export function designText(text: string): string {
  const t = text.trim();
  if (!t) return t;
  let out = t;
  while (out.length < 100) out = `${out} ${t}`;
  return out.slice(0, 1000);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

async function audioFrom(res: Response, model: string, chars: number): Promise<SynthResult> {
  return { audio: Buffer.from(await res.arrayBuffer()), mime: 'audio/mpeg', ext: 'mp3', model, chars };
}

/** Character alignment → word timings (split on whitespace). */
export function charsToWords(chars: string[], starts: number[], ends: number[]): WordTiming[] {
  const words: WordTiming[] = [];
  let cur: WordTiming | null = null;
  chars.forEach((c, i) => {
    if (/\s/.test(c)) {
      if (cur) words.push(cur);
      cur = null;
      return;
    }
    const s = starts[i] ?? 0;
    const e = ends[i] ?? s;
    if (!cur) cur = { word: c, start: s, end: e };
    else {
      cur.word += c;
      cur.end = e;
    }
  });
  if (cur) words.push(cur);
  return words;
}

/* multilingual_v2 rejects language_code; newer models accept it. */
const acceptsLanguageCode = (model: string) => !/multilingual_v2/.test(model);

export const elevenlabs: Provider = {
  id: 'elevenlabs',
  label: 'ElevenLabs',
  capabilities: [
    'tts',
    'voices',
    'voiceSettings',
    'wordTimestamps',
    'seed',
    'usage',
    'speed',
    'languageCode',
    'voiceDesign',
    'voiceClone',
    'soundEffects',
    'music',
  ],
  defaultModel: 'eleven_v4',
  defaultVoice: '',
  envVar: 'ELEVENLABS_API_KEY',
  keyUrl: 'https://elevenlabs.io/app/settings/api-keys',
  about: {
    sfxModel: SFX_MODEL,
    musicModel: MUSIC_MODEL,
    notes:
      'Cloud service: text, prompts and voice samples are sent to ElevenLabs. Sound effects run 0.5–30 s ' +
      '(eleven_text_to_sound_v3 also available); music runs 3 s–10 min (music_v2 and music_v2_5 also available). ' +
      'Cloned voices may need verification before use.',
  },

  async listModels(key) {
    try {
      const list = (await call('/v1/models', key)) as {
        model_id: string;
        name?: string;
        can_do_text_to_speech?: boolean;
        languages?: { language_id: string }[];
        maximum_text_length_per_request?: number;
      }[];
      return list
        .filter((m) => m.can_do_text_to_speech !== false)
        .map(
          (m): ModelInfo => ({
            id: m.model_id,
            label: m.name ?? m.model_id,
            languages: m.languages?.map((l) => l.language_id),
            maxChars: m.maximum_text_length_per_request,
          }),
        );
    } catch {
      return ['eleven_v4', 'eleven_v4_turbo', 'eleven_v3', 'eleven_multilingual_v2', 'eleven_flash_v2_5'].map((id) => ({
        id,
        label: id,
      }));
    }
  },

  async verifyKey(key) {
    try {
      await call('/v1/user/subscription', key);
    } catch (e) {
      // A restricted key without "user read" permission is still a valid key.
      if (e instanceof ProviderError && /missing_permissions/.test(e.message)) return;
      throw e;
    }
  },

  async listVoices(key, search) {
    const out: VoiceInfo[] = [];
    let token: string | null = null;
    do {
      const q = new URLSearchParams({ page_size: '100' });
      if (search) q.set('search', search);
      if (token) q.set('next_page_token', token);
      const page = (await call(`/v2/voices?${q}`, key)) as {
        voices: {
          voice_id: string;
          name?: string;
          description?: string;
          labels?: Record<string, string>;
          preview_url?: string;
          category?: string;
        }[];
        has_more: boolean;
        next_page_token?: string | null;
      };
      for (const v of page.voices) {
        out.push({
          id: v.voice_id,
          name: v.name ?? v.voice_id,
          description: v.description ?? v.labels?.description,
          gender: v.labels?.gender,
          accent: v.labels?.accent,
          language: v.labels?.language,
          previewUrl: v.preview_url ?? undefined,
          category: v.category,
        });
      }
      token = page.has_more ? (page.next_page_token ?? null) : null;
    } while (token && out.length < 1000);
    return out;
  },

  async synthesize(key, req): Promise<SynthResult> {
    if (!req.voice) throw new ProviderError('Choose an ElevenLabs voice first.');
    const s = req.settings ?? {};
    const body: Record<string, unknown> = {
      text: req.text,
      model_id: req.model,
      voice_settings: {
        ...(s.stability !== undefined ? { stability: s.stability } : {}),
        ...(s.similarity !== undefined ? { similarity_boost: s.similarity } : {}),
        ...(s.styleExaggeration !== undefined ? { style: s.styleExaggeration } : {}),
        ...(s.speakerBoost !== undefined ? { use_speaker_boost: s.speakerBoost } : {}),
        ...(s.speed !== undefined ? { speed: s.speed } : {}),
      },
    };
    if (s.seed !== undefined) body.seed = s.seed;
    if (s.languageCode && acceptsLanguageCode(req.model)) body.language_code = s.languageCode;
    const json = (await call(
      `/v1/text-to-speech/${encodeURIComponent(req.voice)}/with-timestamps?output_format=mp3_44100_128`,
      key,
      { method: 'POST', body: JSON.stringify(body), signal: req.signal },
    )) as {
      audio_base64: string;
      alignment?: {
        characters: string[];
        character_start_times_seconds: number[];
        character_end_times_seconds: number[];
      } | null;
    };
    const a = json.alignment;
    return {
      audio: Buffer.from(json.audio_base64, 'base64'),
      mime: 'audio/mpeg',
      ext: 'mp3',
      model: req.model,
      chars: req.text.length,
      timings: a
        ? charsToWords(a.characters, a.character_start_times_seconds, a.character_end_times_seconds)
        : undefined,
    };
  },

  async usage(key): Promise<UsageInfo> {
    const s = (await call('/v1/user/subscription', key)) as {
      character_count: number;
      character_limit: number;
      next_character_count_reset_unix?: number;
      tier?: string;
    };
    return {
      used: s.character_count,
      limit: s.character_limit,
      unit: 'characters',
      resetsAt: s.next_character_count_reset_unix ? s.next_character_count_reset_unix * 1000 : undefined,
      tier: s.tier,
    };
  },
  async designVoice(key, req): Promise<DesignedVoice[]> {
    const text = designText(req.text ?? '');
    const body: Record<string, unknown> = {
      voice_description: req.description,
      model_id: req.model && /ttv/.test(req.model) ? req.model : DESIGN_MODEL,
    };
    if (text) body.text = text;
    else body.auto_generate_text = true;
    if (req.seed !== undefined) body.seed = req.seed;
    const r = (await call(`/v1/text-to-voice/design?${MP3}`, key, { method: 'POST', body: JSON.stringify(body) })) as {
      previews: { audio_base_64: string; generated_voice_id: string; media_type?: string; duration_secs?: number }[];
    };
    return r.previews.map((p) => ({
      previewId: p.generated_voice_id,
      audio: Buffer.from(p.audio_base_64, 'base64'),
      mime: p.media_type || 'audio/mpeg',
      ext: /wav/.test(p.media_type ?? '') ? 'wav' : 'mp3',
      durationMs: p.duration_secs !== undefined ? Math.round(p.duration_secs * 1000) : undefined,
    }));
  },

  async saveDesignedVoice(key, input): Promise<VoiceInfo> {
    const v = (await call('/v1/text-to-voice', key, {
      method: 'POST',
      body: JSON.stringify({
        voice_name: input.name,
        voice_description: input.description,
        generated_voice_id: input.previewId,
      }),
    })) as { voice_id: string; name?: string; description?: string; preview_url?: string; category?: string };
    return {
      id: v.voice_id,
      name: v.name ?? input.name,
      description: v.description ?? input.description,
      previewUrl: v.preview_url ?? undefined,
      category: v.category ?? 'generated',
    };
  },

  async cloneVoice(key, req): Promise<VoiceInfo> {
    if (!req.files.length) throw new ProviderError('Add at least one recording to clone a voice.', 400);
    const form = new FormData();
    form.append('name', req.name);
    for (const f of req.files) form.append('files', audioBlob(f.data, f.mime), f.name);
    if (req.description) form.append('description', req.description);
    if (req.removeNoise !== undefined) form.append('remove_background_noise', String(req.removeNoise));
    if (req.language) form.append('labels', JSON.stringify({ language: req.language }));
    const r = (await call('/v1/voices/add', key, { method: 'POST', body: form })) as {
      voice_id: string;
      requires_verification?: boolean;
    };
    return {
      id: r.voice_id,
      name: req.name,
      description: r.requires_verification ? 'Needs verification in ElevenLabs before use' : req.description,
      language: req.language,
      category: 'cloned',
    };
  },

  async deleteVoice(key, voiceId) {
    await call(`/v1/voices/${encodeURIComponent(voiceId)}`, key, { method: 'DELETE' });
  },

  async soundEffect(key, req: SoundRequest): Promise<SynthResult> {
    const model = req.model || SFX_MODEL;
    const body: Record<string, unknown> = { text: req.prompt, model_id: model };
    if (req.durationSeconds) body.duration_seconds = clamp(req.durationSeconds, 0.5, 30);
    if (req.promptInfluence !== undefined) body.prompt_influence = clamp(req.promptInfluence, 0, 1);
    if (req.loop) body.loop = true;
    const res = await request(`/v1/sound-generation?${MP3}`, key, {
      method: 'POST',
      body: JSON.stringify(body),
      signal: req.signal,
    });
    return audioFrom(res, model, req.prompt.length);
  },

  async music(key, req: SoundRequest): Promise<SynthResult> {
    const model = req.model || MUSIC_MODEL;
    const body: Record<string, unknown> = { prompt: req.prompt, model_id: model };
    if (req.durationSeconds) body.music_length_ms = Math.round(clamp(req.durationSeconds, 3, 600) * 1000);
    if (req.instrumental) body.force_instrumental = true;
    const res = await request(`/v1/music?${MP3}`, key, {
      method: 'POST',
      body: JSON.stringify(body),
      signal: req.signal,
    });
    return audioFrom(res, model, req.prompt.length);
  },
};
