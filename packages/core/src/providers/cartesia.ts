import { failure, getJson, hasArabic, TIMEOUT_MS } from './http.ts';
import type { Provider, SynthResult, VoiceInfo } from './types.ts';

/* Cartesia Sonic. Checked 2026-12-06: POST /tts/bytes, GET /voices, Bearer key and
 * Cartesia-Version 2026-08-14. Arabic ('ar') on sonic-3 and newer; sonic-2 and
 * sonic-turbo were retired on 2026-10-20. */
const BASE = 'https://api.cartesia.ai';
const VERSION = '2026-08-14';

const EMOTIONS = ['neutral', 'calm', 'content', 'happy', 'excited', 'sad', 'angry', 'scared'];

const headers = (key: string) => ({
  Authorization: `Bearer ${key}`,
  'Cartesia-Version': VERSION,
  'Content-Type': 'application/json',
});

export const cartesia: Provider = {
  id: 'cartesia',
  label: 'Cartesia',
  capabilities: ['tts', 'voices', 'speed', 'languageCode', 'emotion'],
  defaultModel: 'sonic-3.6',
  defaultVoice: '',
  envVar: 'CARTESIA_API_KEY',
  keyUrl: 'https://play.cartesia.ai/keys',
  emotions: EMOTIONS,

  async listModels() {
    return [
      { id: 'sonic-3.6', label: 'Sonic 3.6', languages: ['ar', 'en'] },
      { id: 'sonic-3.5', label: 'Sonic 3.5', languages: ['ar', 'en'] },
      { id: 'sonic-3', label: 'Sonic 3', languages: ['ar', 'en'] },
    ];
  },

  async listVoices(key, search) {
    const out: VoiceInfo[] = [];
    let after: string | null = null;
    do {
      const q = new URLSearchParams({ limit: '100' });
      if (search) q.set('q', search);
      if (after) q.set('starting_after', after);
      const page = (await getJson('Cartesia', `${BASE}/voices?${q}`, headers(key))) as {
        data: {
          id: string;
          name: string;
          description?: string;
          gender?: string;
          language?: string;
          accents?: { accent: string; locale?: string }[];
        }[];
        has_more: boolean;
        next_page?: string | null;
      };
      for (const v of page.data)
        out.push({
          id: v.id,
          name: v.name,
          description: v.description,
          gender: v.gender,
          language: v.language,
          accent: v.accents?.map((a) => a.accent).join(', '),
        });
      after = page.has_more ? (page.next_page ?? page.data.at(-1)?.id ?? null) : null;
    } while (after && out.length < 1000);
    out.sort((a, b) => Number(a.language !== 'ar') - Number(b.language !== 'ar'));
    return out;
  },

  async verifyKey(key) {
    await getJson('Cartesia', `${BASE}/voices?limit=1`, headers(key));
  },

  async synthesize(key, req): Promise<SynthResult> {
    if (!req.voice) throw new Error('Choose a Cartesia voice first.');
    const s = req.settings ?? {};
    const generation: Record<string, unknown> = {};
    if (s.speed) generation.speed = Math.min(1.5, Math.max(0.6, s.speed));
    if (s.emotion) generation.emotion = s.emotion;
    const body: Record<string, unknown> = {
      model_id: req.model,
      transcript: req.text,
      voice: { id: req.voice },
      output_format: { container: 'mp3', sample_rate: 44100, bit_rate: 128000 },
      language: s.languageCode || (hasArabic(req.text) ? 'ar' : 'en'),
    };
    if (Object.keys(generation).length) body.generation_config = generation;
    const res = await fetch(`${BASE}/tts/bytes`, {
      method: 'POST',
      headers: headers(key),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw await failure('Cartesia', res);
    return {
      audio: Buffer.from(await res.arrayBuffer()),
      mime: 'audio/mpeg',
      ext: 'mp3',
      model: req.model,
      chars: req.text.length,
    };
  },
};
