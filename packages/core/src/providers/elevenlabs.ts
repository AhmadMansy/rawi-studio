import { missingPermission } from './http.ts';
import type { ModelInfo, Provider, SynthResult, UsageInfo, VoiceInfo, WordTiming } from './types.ts';
import { ProviderError } from './types.ts';

const BASE = 'https://api.elevenlabs.io';

async function call(path: string, key: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'xi-api-key': key, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(180_000),
  });
  if (res.ok) return res.json();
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
  capabilities: ['tts', 'voices', 'voiceSettings', 'wordTimestamps', 'seed', 'usage', 'speed', 'languageCode'],
  defaultModel: 'eleven_v4',
  defaultVoice: '',
  envVar: 'ELEVENLABS_API_KEY',
  keyUrl: 'https://elevenlabs.io/app/settings/api-keys',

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
      { method: 'POST', body: JSON.stringify(body) },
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
};
