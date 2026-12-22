import { deadline, googleFailure, TIMEOUT_MS } from './http.ts';
import type { Provider, SynthResult, VoiceInfo } from './types.ts';

/* Google Cloud Text-to-Speech (a different service from Gemini). Checked 2026-12-06:
 * POST /v1/text:synthesize, GET /v1/voices; an API key works (x-goog-api-key) once the
 * "Cloud Text-to-Speech API" is enabled in the key's project. Input ≤ 5000 bytes.
 * Arabic is ar-XA; Chirp 3 HD voices are named <locale>-Chirp3-HD-<Star>. */
const BASE = 'https://texttospeech.googleapis.com/v1';

const langOf = (voice: string) => voice.split('-').slice(0, 2).join('-');

async function call(key: string, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: deadline(TIMEOUT_MS, signal),
  });
  if (!res.ok) throw await googleFailure('Google Cloud TTS', res);
  return res.json();
}

export const googleCloud: Provider = {
  id: 'google-cloud',
  label: 'Google Cloud TTS',
  capabilities: ['tts', 'voices', 'speed'],
  defaultModel: 'default',
  defaultVoice: '',
  envVar: 'GOOGLE_TTS_API_KEY',
  keyUrl: 'https://console.cloud.google.com/apis/library/texttospeech.googleapis.com',

  async listModels() {
    return [
      {
        id: 'default',
        label: 'Voice decides (Chirp 3 HD, Neural2, WaveNet, Standard)',
        maxChars: 2000,
        note: 'Up to 5000 bytes per request',
      },
    ];
  },

  async listVoices(key, search) {
    const code = search && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(search) ? search : undefined;
    const r = (await call(key, `/voices${code ? `?languageCode=${encodeURIComponent(code)}` : ''}`)) as {
      voices?: { name: string; languageCodes?: string[]; ssmlGender?: string; naturalSampleRateHertz?: number }[];
    };
    const all: VoiceInfo[] = (r.voices ?? []).map((v) => ({
      id: v.name,
      name: v.name,
      gender: v.ssmlGender?.toLowerCase(),
      language: v.languageCodes?.[0],
      category: /Chirp3-HD/.test(v.name)
        ? 'Chirp 3 HD'
        : (v.name.match(/-(Neural2|Wavenet|Standard|Studio|News|Polyglot)-/)?.[1] ?? undefined),
    }));
    all.sort(
      (a, b) =>
        Number(!a.language?.startsWith('ar')) - Number(!b.language?.startsWith('ar')) ||
        Number(a.category !== 'Chirp 3 HD') - Number(b.category !== 'Chirp 3 HD'),
    );
    const q = !code && search ? search.toLowerCase() : '';
    return q ? all.filter((v) => v.id.toLowerCase().includes(q)) : all;
  },

  async verifyKey(key) {
    await call(key, '/voices?languageCode=ar-XA');
  },

  async synthesize(key, req): Promise<SynthResult> {
    if (!req.voice) throw new Error('Choose a Google Cloud voice first.');
    const audioConfig: Record<string, unknown> = { audioEncoding: 'LINEAR16' };
    if (req.settings?.speed) audioConfig.speakingRate = Math.min(2, Math.max(0.25, req.settings.speed));
    const r = (await call(
      key,
      '/text:synthesize',
      {
        input: { text: req.text },
        voice: { languageCode: req.settings?.languageCode || langOf(req.voice), name: req.voice },
        audioConfig,
      },
      req.signal,
    )) as { audioContent?: string };
    if (!r.audioContent) throw new Error('Google Cloud TTS returned no audio');
    return {
      audio: Buffer.from(r.audioContent, 'base64'), // LINEAR16 comes with a WAV header
      mime: 'audio/wav',
      ext: 'wav',
      model: req.model,
      chars: req.text.length,
    };
  },
};
