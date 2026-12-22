import { deadline, failure, getJson, TIMEOUT_MS } from './http.ts';
import { type ModelInfo, type Provider, ProviderError, type SynthResult, type VoiceInfo } from './types.ts';

/*
 * Deepgram text-to-speech. Checked 2026-12-10 (developers.deepgram.com):
 *  - Aura-2: POST https://api.deepgram.com/v1/speak?model=aura-2-{voice}-{lang}, JSON { text },
 *    ≤ 2000 characters; query encoding=mp3 (default), speed (not in every language).
 *  - Flux TTS (batch REST): POST /v2/speak?model=flux-{voice}-{lang}, same body and media
 *    settings; speed 0.5–1.5, expressivity −2…2 (beta).
 *  - GET /v1/models → { tts: [{ name, canonical_name, architecture, languages, metadata
 *    { accent, age, tags, sample } }] } lists the voices.
 *  - Auth header "Authorization: Token <key>". Errors: 401 bad key, 402 no credit, 413 text too
 *    long, 429 too many concurrent requests. Usage: response header dg-char-count.
 * The Deepgram "model" is one voice, so here the voice is the full model string and the Rawi
 * model is the family (aura-2 or flux). Arabic: NOT supported (Aura-2: en, es, de, fr, nl, it, ja;
 * Flux: English and 41 other languages, Arabic not among them; only an Arabic-accented English voice).
 */
const BASE = 'https://api.deepgram.com';

const headers = (key: string) => ({ Authorization: `Token ${key}`, 'Content-Type': 'application/json' });

const MODELS: ModelInfo[] = [
  { id: 'aura-2', label: 'Aura-2', languages: ['en', 'es', 'de', 'fr', 'nl', 'it', 'ja'], maxChars: 2000 },
  { id: 'flux', label: 'Flux TTS', note: 'English and 41 other languages; no Arabic' },
];

type DgVoice = {
  name?: string;
  canonical_name?: string;
  architecture?: string;
  languages?: string[];
  metadata?: { accent?: string; age?: string; tags?: string[]; sample?: string };
};

const family = (voice: string) => (voice.startsWith('flux-') ? 'flux' : 'aura-2');

export const deepgram: Provider = {
  id: 'deepgram',
  label: 'Deepgram',
  capabilities: ['tts', 'voices', 'speed'],
  defaultModel: 'aura-2',
  defaultVoice: 'aura-2-thalia-en',
  envVar: 'DEEPGRAM_API_KEY',
  keyUrl: 'https://console.deepgram.com/',
  about: {
    notes:
      'Cloud service: text is sent to Deepgram. No Arabic voices (Aura-2: English, Spanish, German, French, ' +
      'Dutch, Italian, Japanese; Flux TTS adds 41 more languages, not Arabic).',
  },

  async listModels() {
    return MODELS;
  },

  async listVoices(key, search) {
    const r = (await getJson('Deepgram', `${BASE}/v1/models`, headers(key))) as { tts?: DgVoice[] };
    const all: VoiceInfo[] = (r.tts ?? [])
      .filter((v) => v.canonical_name)
      .map((v) => {
        const id = v.canonical_name as string;
        const gender = v.metadata?.tags?.find((t) => /^(masculine|feminine|male|female)$/i.test(t));
        return {
          id,
          name: v.name ? v.name[0]?.toUpperCase() + v.name.slice(1) : id,
          description: v.metadata?.tags?.filter((t) => t !== gender).join(', ') || undefined,
          gender,
          accent: v.metadata?.accent,
          language: v.languages?.[0],
          previewUrl: v.metadata?.sample,
          category: v.architecture ?? family(id),
        };
      });
    const q = search?.toLowerCase();
    return q
      ? all.filter((v) => `${v.id} ${v.name} ${v.accent ?? ''} ${v.description ?? ''}`.toLowerCase().includes(q))
      : all;
  },

  async verifyKey(key) {
    await getJson('Deepgram', `${BASE}/v1/models`, headers(key));
  },

  async synthesize(key, req): Promise<SynthResult> {
    if (!req.voice) throw new ProviderError('Choose a Deepgram voice first.', 400);
    const flux = family(req.voice) === 'flux';
    const q = new URLSearchParams({ model: req.voice, encoding: 'mp3' });
    const speed = req.settings?.speed;
    if (speed && speed !== 1) q.set('speed', String(Math.min(1.5, Math.max(0.5, speed))));
    const res = await fetch(`${BASE}/${flux ? 'v2' : 'v1'}/speak?${q}`, {
      method: 'POST',
      headers: headers(key),
      body: JSON.stringify({ text: req.text }),
      signal: deadline(TIMEOUT_MS, req.signal),
    });
    if (!res.ok) throw await failure('Deepgram', res);
    const chars = Number(res.headers.get('dg-char-count'));
    return {
      audio: Buffer.from(await res.arrayBuffer()),
      mime: 'audio/mpeg',
      ext: 'mp3',
      model: family(req.voice),
      chars: Number.isFinite(chars) && chars > 0 ? chars : req.text.length,
    };
  },
};
