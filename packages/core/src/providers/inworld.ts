import { deadline, failure, getJson, HOUR, TIMEOUT_MS } from './http.ts';
import { type Provider, ProviderError, type SynthResult, type VoiceInfo, type WordTiming } from './types.ts';

/*
 * Inworld TTS. Checked 2026-12-10 (docs.inworld.ai):
 *  - POST https://api.inworld.ai/tts/v1/voice: { text ≤ 2000 UTF-16 units, voiceId, modelId,
 *    audioConfig { audioEncoding MP3, speakingRate 0.5–1.5 }, language (BCP-47), deliveryMode
 *    (inworld-tts-2 only), timestampType WORD } → { audioContent (base64), usage
 *    { processedCharactersCount }, timestampInfo.wordAlignment }.
 *  - GET /voices/v1/voices (Voice API; GET /tts/v1/voices is deprecated): pageSize ≤ 2000,
 *    pageToken → { voices: [{ voiceId, displayName, description, languageCode, source, … }],
 *    nextPageToken }.
 *  - Auth "Authorization: Basic <the Base64 credential copied from the portal>" (not re-encoded).
 *  - Models: inworld-tts-2 (steering with a leading "[instruction]"), inworld-tts-2-flash (no
 *    steering); tts-1 / tts-1-max were discontinued 2026-06-15, tts-1.5 is deprecated.
 *  - Arabic: yes, Tier 1 ("ar", default locale ar-SA), plus regional Arabic codes in lower tiers.
 */
const BASE = 'https://api.inworld.ai';

const headers = (key: string) => ({ Authorization: `Basic ${key}`, 'Content-Type': 'application/json' });

/** gRPC-style errors: RESOURCE_EXHAUSTED (code 8) can come with HTTP 429. */
const classify = (status: number, text: string) =>
  status === 429 || /RESOURCE_EXHAUSTED|"code":\s*8\b/.test(text)
    ? { quota: true, retryAfterMs: /quota|credit|balance|billing/i.test(text) ? HOUR : undefined }
    : undefined;

type IwVoice = {
  voiceId: string;
  displayName?: string;
  description?: string;
  languageCode?: string;
  languages?: string[];
  gender?: string;
  source?: string;
  tags?: string[];
};

export const inworld: Provider = {
  id: 'inworld',
  label: 'Inworld',
  capabilities: ['tts', 'voices', 'styleInstructions', 'speed', 'languageCode', 'wordTimestamps'],
  defaultModel: 'inworld-tts-2',
  defaultVoice: '',
  envVar: 'INWORLD_API_KEY',
  keyUrl: 'https://platform.inworld.ai/',
  about: {
    notes:
      'Cloud service: text is sent to Inworld. Arabic is a Tier 1 language. Style direction works on ' +
      'inworld-tts-2 only.',
  },

  async listModels() {
    return [
      { id: 'inworld-tts-2', label: 'TTS-2 (follows style direction)', maxChars: 2000 },
      { id: 'inworld-tts-2-flash', label: 'TTS-2 Flash (fastest)', maxChars: 2000 },
    ];
  },

  async listVoices(key, search) {
    const out: VoiceInfo[] = [];
    let token = '';
    do {
      const q = new URLSearchParams({ pageSize: '500' });
      if (token) q.set('pageToken', token);
      const page = (await getJson('Inworld', `${BASE}/voices/v1/voices?${q}`, headers(key))) as {
        voices?: IwVoice[];
        nextPageToken?: string;
      };
      for (const v of page.voices ?? [])
        out.push({
          id: v.voiceId,
          name: v.displayName ?? v.voiceId,
          description: v.description,
          gender: v.gender,
          language: v.languageCode ?? v.languages?.[0],
          category: v.source === 'SYSTEM' || !v.source ? 'system' : 'mine',
        });
      token = page.nextPageToken ?? '';
    } while (token && out.length < 5000);
    out.sort((a, b) => Number(!/^ar/i.test(a.language ?? '')) - Number(!/^ar/i.test(b.language ?? '')));
    const q = search?.toLowerCase();
    return q ? out.filter((v) => `${v.id} ${v.name} ${v.description ?? ''}`.toLowerCase().includes(q)) : out;
  },

  async verifyKey(key) {
    await getJson('Inworld', `${BASE}/voices/v1/voices?pageSize=1`, headers(key));
  },

  async synthesize(key, req): Promise<SynthResult> {
    if (!req.voice) throw new ProviderError('Choose an Inworld voice first.', 400);
    const s = req.settings ?? {};
    const steer = req.style && !/flash/.test(req.model) ? `[${req.style.replace(/[[\]]/g, '')}] ` : '';
    const audioConfig: Record<string, unknown> = { audioEncoding: 'MP3' };
    if (s.speed) audioConfig.speakingRate = Math.min(1.5, Math.max(0.5, s.speed));
    const body: Record<string, unknown> = {
      text: `${steer}${req.text}`,
      voiceId: req.voice,
      modelId: req.model,
      audioConfig,
      timestampType: 'WORD',
    };
    if (s.languageCode) body.language = s.languageCode;
    const res = await fetch(`${BASE}/tts/v1/voice`, {
      method: 'POST',
      headers: headers(key),
      body: JSON.stringify(body),
      signal: deadline(TIMEOUT_MS, req.signal),
    });
    if (!res.ok) throw await failure('Inworld', res, classify);
    const r = (await res.json()) as {
      audioContent: string;
      usage?: { processedCharactersCount?: number };
      timestampInfo?: {
        wordAlignment?: { words?: string[]; wordStartTimeSeconds?: number[]; wordEndTimeSeconds?: number[] };
      };
    };
    const w = r.timestampInfo?.wordAlignment;
    const timings: WordTiming[] | undefined = w?.words?.length
      ? w.words.map((word, i) => ({
          word,
          start: w.wordStartTimeSeconds?.[i] ?? 0,
          end: w.wordEndTimeSeconds?.[i] ?? w.wordStartTimeSeconds?.[i] ?? 0,
        }))
      : undefined;
    return {
      audio: Buffer.from(r.audioContent, 'base64'),
      mime: 'audio/mpeg',
      ext: 'mp3',
      model: req.model,
      chars: r.usage?.processedCharactersCount ?? req.text.length,
      timings,
    };
  },
};
