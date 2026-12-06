import { pcmToWav } from '../audio.ts';
import { type ModelInfo, type Provider, ProviderError, type SynthResult, type VoiceInfo } from './types.ts';

/*
 * Gemini TTS. Two request shapes exist:
 *  - generateContent (the 2.5 / 3.1 preview models; the shape quran-train's script uses)
 *  - the Interactions API (the 3.8 models, per the 2026 docs)
 * We try the shape we last saw work for a model and fall back to the other on 400/404.
 */
const BASE = 'https://generativelanguage.googleapis.com/v1beta';

const MODELS: ModelInfo[] = [
  { id: 'gemini-3.8-flash-tts', label: 'Gemini 3.8 Flash TTS', note: 'Most expressive' },
  { id: 'gemini-3.8-flash-lite-tts', label: 'Gemini 3.8 Flash-Lite TTS', note: 'Cheaper' },
  { id: 'gemini-3.1-flash-tts-preview', label: 'Gemini 3.1 Flash TTS (preview)' },
  { id: 'gemini-2.5-pro-preview-tts', label: 'Gemini 2.5 Pro TTS (preview)' },
  { id: 'gemini-2.5-flash-preview-tts', label: 'Gemini 2.5 Flash TTS (preview)' },
];

/* The 30 prebuilt voices with Google's one-word descriptions. */
const VOICES: [string, string][] = [
  ['Zephyr', 'Bright'],
  ['Puck', 'Upbeat'],
  ['Charon', 'Informative'],
  ['Kore', 'Firm'],
  ['Fenrir', 'Excitable'],
  ['Leda', 'Youthful'],
  ['Orus', 'Firm'],
  ['Aoede', 'Breezy'],
  ['Callirrhoe', 'Easy-going'],
  ['Autonoe', 'Bright'],
  ['Enceladus', 'Breathy'],
  ['Iapetus', 'Clear'],
  ['Umbriel', 'Easy-going'],
  ['Algieba', 'Smooth'],
  ['Despina', 'Smooth'],
  ['Erinome', 'Clear'],
  ['Algenib', 'Gravelly'],
  ['Rasalgethi', 'Informative'],
  ['Laomedeia', 'Upbeat'],
  ['Achernar', 'Soft'],
  ['Alnilam', 'Firm'],
  ['Schedar', 'Even'],
  ['Gacrux', 'Mature'],
  ['Pulcherrima', 'Forward'],
  ['Achird', 'Friendly'],
  ['Zubenelgenubi', 'Casual'],
  ['Vindemiatrix', 'Gentle'],
  ['Sadachbia', 'Lively'],
  ['Sadaltager', 'Knowledgeable'],
  ['Sulafat', 'Warm'],
];

type Shape = 'generateContent' | 'interactions';
const shapeFor = new Map<string, Shape>();
const preferred = (model: string): Shape =>
  shapeFor.get(model) ?? (/^gemini-3\.8/.test(model) ? 'interactions' : 'generateContent');

async function post(url: string, key: string, body: unknown): Promise<unknown> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  if (res.ok) return res.json();
  throw await geminiError(res);
}

async function geminiError(res: Response): Promise<ProviderError> {
  const text = await res.text();
  const quota = res.status === 429 || /RESOURCE_EXHAUSTED/.test(text);
  const auth =
    !quota &&
    (res.status === 401 ||
      res.status === 403 ||
      /API_KEY_INVALID|API key not valid|API key expired|PERMISSION_DENIED|billing|location is not supported/i.test(
        text,
      ));
  const delay = Number(text.match(/"retryDelay":\s*"(\d+(?:\.\d+)?)s"/)?.[1] ?? Number.NaN);
  let retryAfterMs = Number.isFinite(delay) ? Math.ceil(delay * 1000) : undefined;
  if (quota && /PerDay/i.test(text)) retryAfterMs = Math.max(retryAfterMs ?? 0, 3_600_000);
  let message = text.slice(0, 400);
  try {
    const m = (JSON.parse(text) as { error?: { message?: string } }).error?.message;
    if (m) message = m;
  } catch {
    /* not JSON */
  }
  return new ProviderError(`Gemini HTTP ${res.status}: ${message}`, res.status, quota, {
    auth,
    retryAfterMs,
  });
}

function findAudio(node: unknown): { data: string; mime?: string } | null {
  if (!node || typeof node !== 'object') return null;
  const o = node as Record<string, unknown>;
  if (o.inlineData && typeof o.inlineData === 'object') {
    const d = o.inlineData as { data?: string; mimeType?: string };
    if (d.data) return { data: d.data, mime: d.mimeType };
  }
  if (o.type === 'audio' && typeof o.data === 'string')
    return { data: o.data, mime: o.mime_type as string | undefined };
  for (const v of Object.values(o)) {
    const hit = Array.isArray(v) ? v.map(findAudio).filter(Boolean).at(-1) : findAudio(v);
    if (hit) return hit;
  }
  return null;
}

export const gemini: Provider = {
  id: 'gemini',
  label: 'Google Gemini',
  capabilities: ['tts', 'voices', 'styleInstructions', 'multiSpeaker'],
  defaultModel: 'gemini-3.8-flash-tts',
  defaultVoice: 'Leda',

  async listModels() {
    return MODELS;
  },

  async verifyKey(key) {
    const res = await fetch(`${BASE}/models?pageSize=1`, {
      headers: { 'x-goog-api-key': key },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw await geminiError(res);
  },

  async listVoices(_key, search) {
    const all: VoiceInfo[] = VOICES.map(([name, d]) => ({ id: name, name, description: d, language: 'multilingual' }));
    if (!search) return all;
    const q = search.toLowerCase();
    return all.filter((v) => `${v.name} ${v.description}`.toLowerCase().includes(q));
  },

  async synthesize(key, req): Promise<SynthResult> {
    const order: Shape[] =
      preferred(req.model) === 'interactions'
        ? ['interactions', 'generateContent']
        : ['generateContent', 'interactions'];
    let lastErr: unknown;
    for (const shape of order) {
      try {
        let json: unknown;
        if (shape === 'generateContent') {
          const prompt = req.style ? `${req.style.replace(/[:\s]+$/, '')}:\n${req.text}` : req.text;
          json = await post(`${BASE}/models/${req.model}:generateContent`, key, {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: req.voice } } },
            },
          });
        } else {
          json = await post(`${BASE}/interactions`, key, {
            model: req.model,
            input: [
              {
                type: 'user_input',
                content: [
                  {
                    type: 'text',
                    text: req.text,
                    ...(req.style ? { annotations: [{ type: 'speech_metadata', style: req.style }] } : {}),
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: { speech_config: [{ voice: req.voice }] },
          });
        }
        const audio = findAudio(json);
        if (!audio) throw new ProviderError('Gemini returned no audio', 0);
        shapeFor.set(req.model, shape);
        const buf = Buffer.from(audio.data, 'base64');
        const isWav = buf.subarray(0, 4).toString('ascii') === 'RIFF';
        const rate = Number(audio.mime?.match(/rate=(\d+)/)?.[1] ?? 24000);
        return {
          audio: isWav ? buf : pcmToWav(buf, rate),
          mime: 'audio/wav',
          ext: 'wav',
          model: req.model,
          chars: req.text.length,
        };
      } catch (e) {
        lastErr = e;
        // Only a "wrong endpoint for this model" error is worth retrying with the other shape.
        if (!(e instanceof ProviderError) || e.auth || ![400, 404].includes(e.status)) throw e;
      }
    }
    throw lastErr;
  },
};
