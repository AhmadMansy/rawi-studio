import { failure, getJson, hasArabic, TIMEOUT_MS } from './http.ts';
import type { Provider, SynthResult, VoiceInfo } from './types.ts';

/* Fish Audio. Checked 2026-12-06: POST /v1/tts (JSON body, model in a header),
 * GET /model to list voice models (their _id is the reference_id). Bearer key. */
const BASE = 'https://api.fish.audio';

const headers = (key: string) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });

type FishModel = { _id: string; title: string; description?: string; languages?: string[]; tags?: string[] };

export const fish: Provider = {
  id: 'fish',
  label: 'Fish Audio',
  capabilities: ['tts', 'voices', 'speed', 'languageCode'],
  defaultModel: 's3-pro',
  defaultVoice: '',
  envVar: 'FISH_API_KEY',
  keyUrl: 'https://fish.audio/app/api-keys',

  async listModels() {
    return [
      { id: 's3-pro', label: 'S3 Pro' },
      { id: 's3-pro-free', label: 'S3 Pro (free developer tier)' },
      { id: 's2.1-pro', label: 'S2.1 Pro' },
      { id: 's2-pro', label: 'S2 Pro' },
      { id: 'drama-3', label: 'Drama 3' },
      { id: 's1', label: 'S1' },
    ];
  },

  /* Your own voices first, then public ones (best first, or matching the search). */
  async listVoices(key, search) {
    const map = (m: FishModel, mine: boolean): VoiceInfo => ({
      id: m._id,
      name: m.title,
      description: m.description?.slice(0, 160),
      language: m.languages?.join(', '),
      category: mine ? 'mine' : 'public',
    });
    const mine = (await getJson('Fish Audio', `${BASE}/model?self=true&page_size=100`, headers(key))) as {
      items: FishModel[];
    };
    const q = new URLSearchParams({ page_size: '100', sort_by: 'score' });
    if (search) q.set('title', search);
    const pub = (await getJson('Fish Audio', `${BASE}/model?${q}`, headers(key))) as { items: FishModel[] };
    const all = [...mine.items.map((m) => map(m, true)), ...pub.items.map((m) => map(m, false))];
    return all.sort((a, b) => Number(!/\bar\b/.test(a.language ?? '')) - Number(!/\bar\b/.test(b.language ?? '')));
  },

  async verifyKey(key) {
    await getJson('Fish Audio', `${BASE}/model?self=true&page_size=1`, headers(key));
  },

  async synthesize(key, req): Promise<SynthResult> {
    if (!req.voice) throw new Error('Choose a Fish Audio voice first.');
    const s = req.settings ?? {};
    const body: Record<string, unknown> = {
      text: req.text,
      reference_id: req.voice,
      format: 'mp3',
      mp3_bitrate: 128,
      latency: 'normal',
      language: s.languageCode || (hasArabic(req.text) ? 'ar' : undefined),
    };
    if (s.speed) body.prosody = { speed: Math.min(2, Math.max(0.5, s.speed)) };
    const res = await fetch(`${BASE}/v1/tts`, {
      method: 'POST',
      headers: { ...headers(key), model: req.model },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw await failure('Fish Audio', res);
    return {
      audio: Buffer.from(await res.arrayBuffer()),
      mime: 'audio/mpeg',
      ext: 'mp3',
      model: req.model,
      chars: req.text.length,
    };
  },
};
