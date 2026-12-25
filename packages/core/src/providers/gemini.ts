import { pcmToWav } from '../audio.ts';
import { deadline, googleFailure } from './http.ts';
import { longPost } from './long-post.ts';
import {
  type ModelInfo,
  type Provider,
  type ProviderBilling,
  ProviderError,
  type ServiceTier,
  type SynthResult,
  type TokenPrice,
  type VoiceInfo,
} from './types.ts';

/*
 * Gemini TTS. Two request shapes exist:
 *  - generateContent (the 2.5 / 3.1 preview models)
 *  - the Interactions API (the 3.8 models, per the 2026 docs)
 * We try the shape we last saw work for a model and fall back to the other on 400/404.
 *
 * Billing (docs checked 2026-12-25): by token, input text and output audio at 25 tokens a second, with no
 * charge per request. The daily quota does count requests (RPD, reset at midnight Pacific time), so
 * putting several lines in one request does not lower the price but makes the quota last longer. The 3.8
 * models also run on the flex tier: half price, best effort, answers may take 1–15 minutes, 503 when full.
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

/* USD per million tokens (standard tier; flex is half). The 3.8 models double on 2027-01-01. */
const PRICES: Record<string, { from: string; price: TokenPrice }[]> = {
  'gemini-3.8-flash-tts': [
    { from: '2027-01-01', price: { input: 1, output: 18 } },
    { from: '', price: { input: 0.5, output: 9 } },
  ],
  'gemini-3.8-flash-lite-tts': [
    { from: '2027-01-01', price: { input: 1, output: 12 } },
    { from: '', price: { input: 0.5, output: 6 } },
  ],
  'gemini-3.1-flash-tts-preview': [{ from: '', price: { input: 1, output: 20 } }],
  'gemini-2.5-flash-preview-tts': [{ from: '', price: { input: 0.5, output: 10 } }],
  'gemini-2.5-pro-preview-tts': [{ from: '', price: { input: 1, output: 20 } }],
};

const is38 = (model: string) => /^gemini-3\.8/.test(model);

const billing: ProviderBilling = {
  unit: 'tokens',
  requestQuota: true,
  quotaZone: 'America/Los_Angeles',
  audioTokensPerSecond: 25,
  flex: is38,
  price(model, tier, at) {
    const day = at.toISOString().slice(0, 10);
    const p = PRICES[model]?.find((x) => day >= x.from)?.price;
    if (!p) return null;
    return tier === 'flex' ? { input: p.input / 2, output: p.output / 2 } : p;
  },
  // 3.8 reads the text word for word and has pause tags; the older models follow a written direction.
  lineBreak: (model) =>
    is38(model)
      ? { text: '\n<long pause>\n' }
      : { text: '\n\n', style: 'Stay silent for about two seconds between paragraphs' },
};

type Shape = 'generateContent' | 'interactions';
const shapeFor = new Map<string, Shape>();
const preferred = (model: string): Shape => shapeFor.get(model) ?? (is38(model) ? 'interactions' : 'generateContent');

const FLEX_TIMEOUT_MS = 16 * 60_000;

async function post(
  url: string,
  key: string,
  body: unknown,
  signal: AbortSignal | undefined,
  tier: ServiceTier,
): Promise<unknown> {
  const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': key };
  const res =
    tier === 'flex'
      ? await longPost(url, headers, JSON.stringify(body), deadline(FLEX_TIMEOUT_MS, signal))
      : await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: deadline(180_000, signal),
        });
  if (res.ok) return res.json();
  throw await googleFailure('Gemini', res);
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

/** Token counts and the tier that served the request, in either response shape. */
function readUsage(json: unknown, asked: ServiceTier): Pick<SynthResult, 'tokens' | 'tier'> {
  const o = json as {
    usage?: { total_input_tokens?: number; total_output_tokens?: number };
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    service_tier?: string;
    serviceTier?: string;
  };
  const input = o.usage?.total_input_tokens ?? o.usageMetadata?.promptTokenCount;
  const output = o.usage?.total_output_tokens ?? o.usageMetadata?.candidatesTokenCount;
  const served = (o.service_tier ?? o.serviceTier)?.toLowerCase();
  return {
    ...(output ? { tokens: { input: input ?? 0, output } } : {}),
    tier: served ? (served === 'flex' ? 'flex' : 'standard') : asked,
  };
}

export const gemini: Provider = {
  id: 'gemini',
  label: 'Google Gemini',
  capabilities: ['tts', 'voices', 'styleInstructions', 'multiSpeaker'],
  defaultModel: 'gemini-3.8-flash-tts',
  defaultVoice: 'Leda',
  envVar: 'GEMINI_API_KEY',
  keyUrl: 'https://aistudio.google.com/apikey',
  billing,

  async listModels() {
    return MODELS;
  },

  async verifyKey(key) {
    const res = await fetch(`${BASE}/models?pageSize=1`, {
      headers: { 'x-goog-api-key': key },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw await googleFailure('Gemini', res);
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
    const tier: ServiceTier = req.tier === 'flex' && is38(req.model) ? 'flex' : 'standard';
    let lastErr: unknown;
    for (const shape of order) {
      try {
        let json: unknown;
        if (shape === 'generateContent') {
          const prompt = req.style ? `${req.style.replace(/[:\s]+$/, '')}:\n${req.text}` : req.text;
          json = await post(
            `${BASE}/models/${req.model}:generateContent`,
            key,
            {
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: req.voice } } },
              },
              ...(tier === 'flex' ? { serviceTier: 'flex' } : {}),
            },
            req.signal,
            tier,
          );
        } else {
          json = await post(
            `${BASE}/interactions`,
            key,
            {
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
              ...(tier === 'flex' ? { service_tier: 'flex' } : {}),
            },
            req.signal,
            tier,
          );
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
          ...readUsage(json, tier),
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
