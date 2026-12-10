import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { audioBlob, errorMessage } from './http.ts';
import { githubInstaller, type LocalApp, type LocalAppStatus, launchDetached } from './local-app.ts';
import {
  type Endpoint,
  listServerVoices,
  listSpeechModels,
  reach,
  serverFailure,
  speech,
} from './openai-compatible.ts';
import { type DesignedVoice, type Provider, ProviderError, type VoiceInfo } from './types.ts';

/*
 * VoiceStudio (voicestudio.sh, formerly OmniVoice Studio): open-source local voice studio (AGPL-3.0).
 * Its local API listens on http://127.0.0.1:3900 while the app runs; RAWI_VOICESTUDIO_URL overrides
 * it (and RAWI_VOICESTUDIO_KEY gives the Bearer key a remote install needs; localhost needs none).
 * Checked 2026-12-10 against voicestudio.sh/docs (local-api, authentication, text-to-speech, voices),
 * its OpenAPI document (API 0.5.0) and the source (debpalash/VoiceStudio, backend/api/routers):
 *  - GET /health → { status, device, version }.
 *  - POST /v1/audio/speech: OpenAI shape plus language, instruct, seed (model tts-1 = the engine
 *    selected in the app, or an engine id; voice = default, a profile id or an engine preset;
 *    input ≤ 4096 chars). The answer is audio; it can be WAV when an encoder is missing.
 *  - GET /v1/models, GET /v1/audio/voices (OpenAI aliases + saved profiles).
 *  - POST /profiles (multipart): name, ref_audio, ref_text, language (default "Auto"), seed,
 *    kind clone | design, vd_states (JSON of design picks), instruct → the profile record (id, …).
 *  - DELETE /profiles/{id}.
 *  - POST /design/describe { description } → { attrs, instruct, matched, unmatched }.
 * Voice design here: describe → render candidates with that instruct and a few seeds through the
 * speech route → save the chosen seed as a design profile (VoiceStudio re-renders it the same way).
 * Installers: GitHub releases of debpalash/VoiceStudio, with SHA256SUMS.txt.
 */

const REPO = 'debpalash/VoiceStudio';
const LABEL = 'VoiceStudio';
const DESIGN_SEEDS = [42, 7, 1234];

/** The app's address without /v1. */
export function voicestudioRoot(): string {
  return (process.env.RAWI_VOICESTUDIO_URL ?? 'http://127.0.0.1:3900').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

const endpoint = (): Endpoint => ({
  base: `${voicestudioRoot()}/v1`,
  apiKey: process.env.RAWI_VOICESTUDIO_KEY || 'local',
});

const auth = () => ({ Authorization: `Bearer ${endpoint().apiKey}` });

/* Where the installers put the app (electron-builder defaults). */
function installedExe(): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'VoiceStudio', 'VoiceStudio.exe'),
          path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'VoiceStudio', 'VoiceStudio.exe'),
        ]
      : process.platform === 'darwin'
        ? [
            // RAWI_APPS_ROOT replaces the Applications folders (tests).
            ...(process.env.RAWI_APPS_ROOT
              ? [path.join(process.env.RAWI_APPS_ROOT, 'VoiceStudio.app/Contents/MacOS/VoiceStudio')]
              : [
                  '/Applications/VoiceStudio.app/Contents/MacOS/VoiceStudio',
                  path.join(os.homedir(), 'Applications/VoiceStudio.app/Contents/MacOS/VoiceStudio'),
                ]),
          ]
        : ['/opt/VoiceStudio/voicestudio', '/usr/bin/voicestudio'];
  return candidates.find((c) => c && fs.existsSync(c)) ?? null;
}

export const voicestudioApp: LocalApp = {
  name: 'VoiceStudio',
  downloadPage: 'https://voicestudio.sh/download',

  async status(): Promise<LocalAppStatus> {
    const canLaunch = Boolean(installedExe());
    try {
      const res = await fetch(`${voicestudioRoot()}/health`, { headers: auth(), signal: AbortSignal.timeout(10_000) });
      const text = await res.text();
      if (!res.ok) return { state: 'starting', detail: `HTTP ${res.status}: ${errorMessage(text)}`, canLaunch };
      const j = JSON.parse(text) as { status?: string; version?: string; device?: string };
      return { state: 'ready', version: j.version, detail: j.device, canLaunch };
    } catch {
      return { state: canLaunch ? 'stopped' : 'missing', canLaunch };
    }
  },

  launch() {
    const exe = installedExe();
    return exe ? launchDetached(exe, []) : false;
  },

  latestInstaller: () => githubInstaller(REPO),
};

async function post(p: string, init: RequestInit, timeoutMs = 120_000): Promise<unknown> {
  const res = await reach(
    LABEL,
    `${voicestudioRoot()}${p}`,
    { method: 'POST', ...init, headers: { ...auth(), ...(init.headers ?? {}) } },
    timeoutMs,
  );
  if (!res.ok) throw await serverFailure(LABEL, res);
  return res.json();
}

type Profile = { id: string; name?: string; language?: string | null };

const profileVoice = (p: Profile, fallbackName: string, category: string): VoiceInfo => ({
  id: p.id,
  name: p.name ?? fallbackName,
  language: p.language && p.language !== 'Auto' ? p.language : undefined,
  category,
});

/** What a design preview needs to be saved again as the same voice. */
type DesignState = { attrs: Record<string, string>; instruct: string; seed: number; language?: string; text: string };
const encodeState = (s: DesignState) => Buffer.from(JSON.stringify(s)).toString('base64url');
function decodeState(id: string): DesignState {
  try {
    return JSON.parse(Buffer.from(id, 'base64url').toString('utf8')) as DesignState;
  } catch {
    throw new ProviderError('This designed voice is no longer available. Design it again, then save.', 400);
  }
}

const PREVIEW_AR = 'مرحبًا، هذا صوت جديد صُمِّم من وصف مكتوب.';
const PREVIEW_EN = 'Hello! This is a new voice, designed from a written description.';

export const voicestudio: Provider = {
  id: 'voicestudio',
  label: 'VoiceStudio (local)',
  capabilities: ['tts', 'voices', 'styleInstructions', 'speed', 'languageCode', 'seed', 'voiceClone', 'voiceDesign'],
  defaultModel: 'tts-1',
  defaultVoice: 'default',
  needsKey: false,
  local: voicestudioApp,
  about: {
    local: true,
    notes:
      'Runs in the VoiceStudio app on this computer: text and recordings stay on it. Model "tts-1" uses the ' +
      'engine selected in VoiceStudio; engine licences vary (see voicestudio.sh/library). Set ' +
      'RAWI_VOICESTUDIO_URL to use another address.',
  },

  async listModels() {
    return listSpeechModels(LABEL, endpoint());
  },

  async listVoices(_key, search) {
    return listServerVoices(LABEL, endpoint(), search);
  },

  async verifyKey() {
    const s = await voicestudioApp.status();
    if (s.state !== 'ready')
      throw new ProviderError(
        s.state === 'missing'
          ? 'VoiceStudio is not installed. Download it from https://voicestudio.sh/download.'
          : `VoiceStudio is not answering at ${voicestudioRoot()}. Open the app.`,
        503,
      );
  },

  async synthesize(_key, req) {
    const s = req.settings ?? {};
    const extra: Record<string, unknown> = {};
    if (req.style) extra.instruct = req.style;
    if (s.languageCode) extra.language = s.languageCode;
    if (s.seed !== undefined) extra.seed = s.seed;
    return speech(
      LABEL,
      endpoint(),
      { ...req, voice: req.voice || 'default', style: undefined },
      { format: 'wav', extra, timeoutMs: 900_000 }, // big local models can take minutes
    );
  },

  async cloneVoice(_key, req) {
    const clip = req.files[0];
    if (!clip) throw new ProviderError('Add a recording to clone a voice.', 400);
    const form = new FormData();
    form.append('name', req.name);
    form.append('kind', 'clone');
    form.append('ref_audio', audioBlob(clip.data, clip.mime), clip.name);
    form.append('language', req.language || 'Auto');
    // The app transcribes the reference itself when ref_text is empty.
    if (req.transcript) form.append('ref_text', req.transcript);
    const p = (await post('/profiles', { body: form }, 600_000)) as Profile;
    return { ...profileVoice(p, req.name, 'cloned'), description: req.description };
  },

  async designVoice(_key, req): Promise<DesignedVoice[]> {
    const d = (await post('/design/describe', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: req.description.slice(0, 2000) }),
    })) as { attrs?: Record<string, string>; instruct?: string };
    const instruct = d.instruct ?? '';
    const arabic = req.language?.startsWith('ar') ?? /[\u0600-\u06ff]/.test(req.text ?? req.description);
    const text = req.text?.trim() || (arabic ? PREVIEW_AR : PREVIEW_EN);
    const seeds = req.seed !== undefined ? [req.seed] : DESIGN_SEEDS;
    const out: DesignedVoice[] = [];
    for (const seed of seeds) {
      const extra: Record<string, unknown> = { instruct, seed };
      if (req.language) extra.language = req.language;
      const r = await speech(
        LABEL,
        endpoint(),
        { text, model: req.model || 'omnivoice', voice: 'default' },
        { format: 'wav', extra, timeoutMs: 900_000 },
      );
      out.push({
        previewId: encodeState({ attrs: d.attrs ?? {}, instruct, seed, language: req.language, text }),
        audio: r.audio,
        mime: r.mime,
        ext: r.ext,
      });
    }
    return out;
  },

  async saveDesignedVoice(_key, input) {
    const s = decodeState(input.previewId);
    const form = new FormData();
    form.append('name', input.name);
    form.append('kind', 'design');
    form.append('vd_states', JSON.stringify(s.attrs));
    form.append('instruct', s.instruct);
    form.append('seed', String(s.seed));
    form.append('ref_text', s.text);
    form.append('language', s.language || 'Auto');
    const p = (await post('/profiles', { body: form }, 600_000)) as Profile;
    return { ...profileVoice(p, input.name, 'designed'), description: input.description };
  },

  async deleteVoice(_key, voiceId) {
    const res = await reach(
      LABEL,
      `${voicestudioRoot()}/profiles/${encodeURIComponent(voiceId)}`,
      { method: 'DELETE', headers: auth() },
      60_000,
    );
    if (!res.ok) throw await serverFailure(LABEL, res);
  },
};
