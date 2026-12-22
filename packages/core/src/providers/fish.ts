import { randomUUID } from 'node:crypto';
import { audioBlob, deadline, failure, getJson, hasArabic, TIMEOUT_MS } from './http.ts';
import { type DesignedVoice, type Provider, ProviderError, type SynthResult, type VoiceInfo } from './types.ts';

/* Fish Audio. Checked 2026-12-06: POST /v1/tts (JSON body, model in a header),
 * GET /model to list voice models (their _id is the reference_id). Bearer key.
 * Voice lab checked 2026-12-10 (docs.fish.audio):
 *  - POST /model (multipart): type=tts, title, train_mode=fast, voices (1–20 files), texts,
 *    description, visibility (private), enhance_audio_quality, voice_design_signatures → 201 { _id, … }.
 *  - DELETE /model/{id}.
 *  - POST /v1/voice-design (JSON only, header model: voice-design-1): instruction 1–2000 chars,
 *    reference_text (the API reference says ≤ 150 chars, the guide says 300: we send ≤ 150),
 *    language, n 1–4, seed → candidates[] { id, audio_base64 (WAV), duration_ms }. The call is
 *    stateless, so the candidates are kept here (in memory) until one is saved as a model. */
const BASE = 'https://api.fish.audio';
const DESIGN_MODEL = 'voice-design-1';

const headers = (key: string, json = true): Record<string, string> => ({
  Authorization: `Bearer ${key}`,
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

type Candidate = { audio: Buffer; text?: string; signature?: string };
/** Designed candidates waiting to be saved (newest last; the oldest are dropped). */
const designed = new Map<string, Candidate>();
const KEEP = 32;

const PREVIEW_AR = 'مرحبًا، هذا صوت جديد صُمِّم من وصف مكتوب.';
const PREVIEW_EN = 'Hello! This is a new voice, designed from a written description.';

type FishModel = { _id: string; title: string; description?: string; languages?: string[]; tags?: string[] };

export const fish: Provider = {
  id: 'fish',
  label: 'Fish Audio',
  capabilities: ['tts', 'voices', 'speed', 'languageCode', 'voiceClone', 'voiceDesign'],
  defaultModel: 's3-pro',
  defaultVoice: '',
  envVar: 'FISH_API_KEY',
  keyUrl: 'https://fish.audio/app/api-keys',
  about: {
    notes:
      'Cloud service: text and voice samples are sent to Fish Audio. Cloned and designed voices are ' +
      'created as private models of your account.',
  },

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
      signal: deadline(TIMEOUT_MS, req.signal),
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
  async cloneVoice(key, req): Promise<VoiceInfo> {
    if (!req.files.length) throw new ProviderError('Add at least one recording to clone a voice.', 400);
    return createModel(key, {
      title: req.name,
      description: req.description,
      voices: req.files.slice(0, 20).map((f) => ({ data: f.data, mime: f.mime, name: f.name })),
      // `texts` pairs with `voices` one to one, so a single transcript fits only a single recording.
      texts: req.transcript && req.files.length === 1 ? [req.transcript] : undefined,
      enhance: req.removeNoise,
    });
  },

  async designVoice(key, req): Promise<DesignedVoice[]> {
    const arabic = req.language ? req.language.startsWith('ar') : hasArabic(`${req.text ?? ''}${req.description}`);
    const body: Record<string, unknown> = {
      instruction: req.description.slice(0, 2000),
      reference_text: (req.text?.trim() || (arabic ? PREVIEW_AR : PREVIEW_EN)).slice(0, 150),
      n: 3,
    };
    if (req.language) body.language = req.language;
    if (req.seed !== undefined) body.seed = req.seed;
    const res = await fetch(`${BASE}/v1/voice-design`, {
      method: 'POST',
      headers: { ...headers(key), model: DESIGN_MODEL },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw await failure('Fish Audio', res);
    const r = (await res.json()) as {
      candidates: {
        index?: number;
        audio_base64: string;
        duration_ms?: number;
        text?: string | null;
        signature?: string;
      }[];
    };
    return [...r.candidates]
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((c) => {
        const previewId = randomUUID();
        const audio = Buffer.from(c.audio_base64, 'base64');
        designed.set(previewId, { audio, text: c.text ?? (body.reference_text as string), signature: c.signature });
        while (designed.size > KEEP) designed.delete(designed.keys().next().value as string);
        const text = c.text ?? (body.reference_text as string);
        return {
          previewId,
          audio,
          mime: 'audio/wav',
          ext: 'wav',
          durationMs: c.duration_ms,
          state: { text, ...(c.signature ? { signature: c.signature } : {}) },
        };
      });
  },

  async saveDesignedVoice(key, input): Promise<VoiceInfo> {
    // In memory while this process lives; otherwise from the preview Rawi kept (CLI, after a restart).
    const kept = input.preview
      ? {
          audio: input.preview.audio,
          text: typeof input.state?.text === 'string' ? input.state.text : undefined,
          signature: typeof input.state?.signature === 'string' ? input.state.signature : undefined,
        }
      : undefined;
    const c = designed.get(input.previewId) ?? kept;
    if (!c) throw new ProviderError('This designed voice is no longer available. Design it again, then save.', 400);
    const v = await createModel(key, {
      title: input.name,
      description: input.description,
      voices: [{ data: c.audio, mime: 'audio/wav', name: 'designed.wav' }],
      texts: c.text ? [c.text] : undefined,
      signatures: c.signature ? [c.signature] : undefined,
    });
    designed.delete(input.previewId);
    return v;
  },

  async deleteVoice(key, voiceId) {
    const res = await fetch(`${BASE}/model/${encodeURIComponent(voiceId)}`, {
      method: 'DELETE',
      headers: headers(key),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw await failure('Fish Audio', res);
  },
};

/** POST /model: a private voice model from recordings. */
async function createModel(
  key: string,
  m: {
    title: string;
    description?: string;
    voices: { data: Buffer; mime: string; name: string }[];
    texts?: string[];
    signatures?: string[];
    enhance?: boolean;
  },
): Promise<VoiceInfo> {
  const form = new FormData();
  form.append('type', 'tts');
  form.append('title', m.title);
  form.append('train_mode', 'fast');
  form.append('visibility', 'private');
  for (const v of m.voices) form.append('voices', audioBlob(v.data, v.mime), v.name);
  for (const t of m.texts ?? []) form.append('texts', t);
  for (const sig of m.signatures ?? []) form.append('voice_design_signatures', sig);
  if (m.description) form.append('description', m.description);
  if (m.enhance !== undefined) form.append('enhance_audio_quality', String(m.enhance));
  const res = await fetch(`${BASE}/model`, {
    method: 'POST',
    headers: headers(key, false),
    body: form,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw await failure('Fish Audio', res);
  const r = (await res.json()) as FishModel;
  return {
    id: r._id,
    name: r.title ?? m.title,
    description: r.description ?? m.description,
    language: r.languages?.join(', '),
    category: 'mine',
  };
}
