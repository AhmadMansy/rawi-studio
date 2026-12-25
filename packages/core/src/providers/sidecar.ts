import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { processAudio } from '../audio.ts';
import { findQuran, quranAvailable } from '../quran.ts';
import {
  ensureSidecar,
  installedSidecarEngines,
  SIDECAR_ENGINES,
  type SidecarTarget,
  sidecarStatus,
  sidecarTarget,
  startSidecar,
} from '../sidecar.ts';
import { deadline, failure, hasArabic } from './http.ts';
import type { LocalApp, LocalAppStatus } from './local-app.ts';
import { longPost } from './long-post.ts';
import { type AudioInput, type Provider, ProviderError, type SynthResult, type VoiceInfo } from './types.ts';

/*
 * Local models: open TTS models run by Rawi's own Python sidecar (packages/sidecar, managed by
 * core/sidecar.ts). No key, no account, nothing leaves the computer. Model = engine id, voice = a sidecar
 * voice id ("chatterbox:default", "kokoro:af_heart" or a cloned "clone-…"). Checked 2026-12-10:
 *  - chatterbox: Resemble AI Chatterbox Multilingual (chatterbox-tts), MIT code and weights, 23 languages
 *    incl. Arabic, zero-shot cloning from one reference clip; its output carries a Perth watermark.
 *  - silma: SILMA AI SILMA TTS v1 (silma-tts 1.0.5), MIT code, Apache-2.0 weights, Arabic (MSA) and English;
 *    clones from a reference clip of at most 8 s plus its transcript; adds tashkeel (CATT) to text that has none.
 *    Lines with a Quran passage are sent with `tashkeel: false` (CLAUDE.md: never auto-diacritize Quran text).
 *  - kokoro: hexgrad Kokoro-82M (kokoro), Apache-2.0, built-in voices, no Arabic, no cloning.
 * Sidecar errors: 4xx = this request (bad voice, language), 5xx = the engine failed, 503 = not installed.
 */

const LABEL = 'Local models';

/** The first use of an engine downloads its model (up to several GB). */
export const SIDECAR_WAIT_MS = 3_600_000;

export const sidecarApp: LocalApp = {
  name: LABEL,
  downloadPage: 'https://github.com/resemble-ai/chatterbox',

  async status(): Promise<LocalAppStatus> {
    const s = await sidecarStatus();
    const loaded = s.engines.filter((e) => e.loaded).map((e) => e.label);
    const detail =
      s.state === 'ready'
        ? [s.device, loaded.length ? loaded.join(', ') : undefined].filter(Boolean).join(' · ')
        : s.state === 'missing' && !s.python
          ? 'Python 3.10+ or uv not found'
          : undefined;
    return { state: s.state, version: s.version, detail, canLaunch: s.state !== 'missing' };
  },

  launch() {
    if (!installedSidecarEngines().length && !process.env.RAWI_SIDECAR_URL) return false;
    startSidecar().catch(() => {}); // status() shows how it went
    return true;
  },

  latestInstaller: async () => null,
};

/** A Quran passage in the line (when the Quran text is downloaded). */
function hasQuran(text: string): boolean {
  try {
    return hasArabic(text) && quranAvailable() && findQuran(text).length > 0;
  } catch {
    return false;
  }
}

const authHeader = (t: SidecarTarget) => ({ Authorization: `Bearer ${t.token}` });

async function target(): Promise<SidecarTarget> {
  try {
    return await ensureSidecar();
  } catch (e) {
    throw new ProviderError(e instanceof Error ? e.message : String(e), 400);
  }
}

async function call(p: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<Response> {
  const t = await target();
  let res: Response;
  try {
    const headers = { ...authHeader(t), ...(init.body ? { 'Content-Type': 'application/json' } : {}) };
    const signal = deadline(timeoutMs, init.signal ?? undefined);
    // fetch gives up after five minutes without an answer; a model may take longer to download.
    res =
      timeoutMs > 300_000 && typeof init.body === 'string'
        ? await longPost(`${t.url}${p}`, headers, init.body, signal)
        : await fetch(`${t.url}${p}`, { ...init, headers, signal });
  } catch (e) {
    // Status 0: transient, so the engine retries (and the next call starts the server again).
    const why =
      e instanceof Error && ['TimeoutError', 'AbortError'].includes(e.name)
        ? 'did not answer in time'
        : 'is not reachable';
    throw new ProviderError(`${LABEL}: the local model server ${why} (${t.url}).`, 0);
  }
  if (res.ok) return res;
  // Nothing here is about a key: never rest the (stand-in) local key because of this server's answer.
  const err = await failure(LABEL, res, () => ({ quota: false, auth: false, scope: false }));
  if (res.status === 401)
    err.message = `${LABEL}: the local model server refused Rawi's token. Stop and start it again (Settings → Local models).`;
  // An engine failure is the same on every retry (a crash, out of memory): report it, do not retry for minutes.
  if (res.status >= 500 && res.status !== 503) err.status = 422;
  throw err;
}

type SidecarVoice = { id: string; name?: string; engine?: string; language?: string | null; kind?: string };

const engineLabel = (id?: string) => SIDECAR_ENGINES.find((e) => e.id === id)?.label ?? id ?? '';

function toVoiceInfo(v: SidecarVoice): VoiceInfo {
  const cloned = v.kind === 'clone';
  return {
    id: v.id,
    name: v.name ?? v.id,
    language: v.language ?? undefined,
    category: cloned ? 'cloned' : 'built-in',
    description: cloned ? 'Cloned voice: use it with Chatterbox or SILMA' : engineLabel(v.engine),
  };
}

/** A sample as WAV (the sidecar reads WAV only): other formats go through ffmpeg first. */
async function asWav(f: AudioInput): Promise<Buffer> {
  const head = f.data.subarray(0, 12).toString('latin1');
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE') return f.data;
  const tmp = path.join(
    os.tmpdir(),
    `rawi-sidecar-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    fs.writeFileSync(`${tmp}.in`, f.data);
    await processAudio(`${tmp}.in`, `${tmp}.wav`, { format: 'wav', mono: true, sampleRate: 24000 });
    return fs.readFileSync(`${tmp}.wav`);
  } finally {
    fs.rmSync(`${tmp}.in`, { force: true });
    fs.rmSync(`${tmp}.wav`, { force: true });
  }
}

export const sidecar: Provider = {
  id: 'sidecar',
  label: 'Local models (offline, free)',
  // Speed: Kokoro natively, Chatterbox by time-stretching. voiceSettings: Chatterbox's knobs (see synthesize).
  capabilities: ['tts', 'voices', 'voiceClone', 'languageCode', 'seed', 'speed', 'voiceSettings'],
  defaultModel: 'chatterbox',
  defaultVoice: '',
  needsKey: false,
  local: sidecarApp,
  about: {
    local: true,
    notes:
      'Runs open models on this computer in a Python process managed by Rawi; text and audio never leave it. ' +
      'Chatterbox Multilingual (Resemble AI, chatterbox-tts 0.1.7): MIT code and weights, commercial use allowed, ' +
      '23 languages incl. Arabic, clones a voice from a 5–10 s sample; its audio always carries an inaudible Perth ' +
      'watermark, and the project is archived since August 2026 (it works, but gets no fixes). ' +
      'SILMA TTS (SILMA AI, silma-tts 1.0.5): MIT code, Apache-2.0 weights, commercial use allowed, Arabic (MSA) ' +
      'and English, adds its own tashkeel to text without any; clones from a sample of at most 8 s and needs its ' +
      'transcript; its built-in voice is the reference voice SILMA released for commercial use. ' +
      'Kokoro 82M (hexgrad): Apache-2.0, fast built-in voices, no Arabic, no cloning. ' +
      'Models download once (several GB) into the Rawi data folder.',
  },

  async listModels() {
    const installed = new Set(installedSidecarEngines());
    const external = Boolean(sidecarTarget() && process.env.RAWI_SIDECAR_URL);
    return SIDECAR_ENGINES.filter(
      (e) => (external || installed.has(e.id)) && !e.tool && (!e.test || installed.has(e.id)),
    ).map((e) => ({ id: e.id, label: e.label, languages: e.languages, note: e.license }));
  },

  async listVoices(_key, search) {
    const r = (await (await call('/voices')).json()) as { voices?: SidecarVoice[] };
    const all = (r.voices ?? []).map(toVoiceInfo);
    const q = search?.toLowerCase();
    return q ? all.filter((v) => `${v.id} ${v.name}`.toLowerCase().includes(q)) : all;
  },

  async verifyKey() {
    await call('/health');
  },

  async synthesize(_key, req): Promise<SynthResult> {
    const s = req.settings ?? {};
    const engine = req.model || 'chatterbox';
    const res = await call(
      '/synthesize',
      {
        method: 'POST',
        signal: req.signal,
        body: JSON.stringify({
          text: req.text,
          engine,
          voice: req.voice || undefined,
          language: s.languageCode || (hasArabic(req.text) ? 'ar' : undefined),
          speed: s.speed,
          seed: s.seed,
          // Chatterbox knobs from the shared 0–1 sliders (each slider's middle is Chatterbox's default):
          // style → exaggeration 0.25–1.25 (0.5), stability → temperature 1.2–0.4 (0.8),
          // similarity → cfg_weight 0–1 (0.5; lower is slower and more deliberate).
          exaggeration: s.styleExaggeration === undefined ? undefined : 0.25 + s.styleExaggeration,
          temperature: s.stability === undefined ? undefined : 1.2 - 0.8 * s.stability,
          cfg_weight: s.similarity,
          // SILMA diacritizes bare Arabic itself: never a line that holds Quran text.
          tashkeel: engine === 'silma' && hasQuran(req.text) ? false : undefined,
        }),
      },
      SIDECAR_WAIT_MS, // the first call loads the model (and may download it); CPU generation is slow
    );
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new ProviderError(`${LABEL} returned no audio`, 0);
    return { audio, mime: 'audio/wav', ext: 'wav', model: engine, chars: req.text.length };
  },

  async cloneVoice(_key, req) {
    // One reference clip: the longest recording (Chatterbox conditions on about 10 seconds).
    const best = [...req.files].sort((a, b) => b.data.length - a.data.length)[0];
    if (!best) throw new ProviderError('Add a recording to clone.', 400);
    const wav = await asWav(best);
    const res = await call(
      '/clone',
      {
        method: 'POST',
        body: JSON.stringify({
          name: req.name,
          language: req.language,
          filename: best.name,
          // Not used by Chatterbox; SILMA needs it (the words spoken in the sample).
          transcript: req.transcript || undefined,
          audio_base64: wav.toString('base64'),
        }),
      },
      120_000,
    );
    return toVoiceInfo({ ...((await res.json()) as SidecarVoice), kind: 'clone' });
  },

  async deleteVoice(_key, voiceId) {
    await call(`/voices/${encodeURIComponent(voiceId)}`, { method: 'DELETE' });
  },
};
