import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { failure } from './http.ts';
import { type Provider, ProviderError, type SynthResult, type VoiceInfo } from './types.ts';

/*
 * Voxarium: the local, offline TTS studio (separate app). Its local API listens on
 * 127.0.0.1 and writes its address and token to %APPDATA%\Voxarium\api.json while it
 * runs, so no key is needed here. VOXARIUM_API_URL / VOXARIUM_API_TOKEN override it.
 */

function appDataDir(): string {
  if (process.env.APPDATA) return process.env.APPDATA;
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support');
  return process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config');
}

export function voxariumTarget(): { url: string; token: string } {
  if (process.env.VOXARIUM_API_URL)
    return { url: process.env.VOXARIUM_API_URL.replace(/\/$/, ''), token: process.env.VOXARIUM_API_TOKEN ?? '' };
  try {
    const j = JSON.parse(fs.readFileSync(path.join(appDataDir(), 'Voxarium', 'api.json'), 'utf8')) as {
      enabled?: boolean;
      url?: string;
      token?: string;
    };
    if (j.enabled !== false && j.url) return { url: j.url.replace(/\/$/, ''), token: j.token ?? '' };
  } catch {
    /* not installed or not running */
  }
  throw new ProviderError(
    'Voxarium is not running or its local API is off. Open Voxarium → Integrations and turn on the API.',
    400,
  );
}

async function call(p: string, body?: unknown, timeoutMs = 30_000): Promise<unknown> {
  const t = voxariumTarget();
  let res: Response;
  try {
    res = await fetch(`${t.url}${p}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${t.token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new ProviderError(`Cannot reach Voxarium at ${t.url}. Is it running?`, 400);
  }
  if (!res.ok)
    throw await failure('Voxarium', res, (status) =>
      // 409 = model not installed, 503 = engine not running: not a key problem.
      status === 409 || status === 503 ? { quota: false, auth: false } : undefined,
    );
  return res.json();
}

const ACTIVE = 'active';

export const voxarium: Provider = {
  id: 'voxarium',
  label: 'Voxarium (local, offline)',
  capabilities: ['tts', 'voices', 'styleInstructions', 'speed', 'languageCode', 'seed'],
  defaultModel: ACTIVE,
  defaultVoice: '',
  needsKey: false,

  async listModels() {
    const r = (await call('/v1/models')) as {
      data: {
        id: string;
        name?: string;
        active?: boolean;
        installed?: boolean;
        runnable?: boolean;
        languages?: string[];
      }[];
    };
    return [
      { id: ACTIVE, label: 'The model active in Voxarium' },
      ...r.data
        .filter((m) => m.installed)
        .map((m) => ({
          id: m.id,
          label: `${m.name ?? m.id}${m.active ? ' (active)' : ''}`,
          languages: m.languages,
          note: m.runnable === false ? 'Installed but not runnable here' : undefined,
        })),
    ];
  },

  async listVoices(_key, search) {
    const r = (await call('/v1/voices', undefined, 120_000)) as {
      voices?: { id: string; name?: string; language?: string; default?: boolean }[];
    };
    const all: VoiceInfo[] = (r.voices ?? []).map((v) => ({
      id: v.id,
      name: `${v.name ?? v.id}${v.default ? ' ★' : ''}`,
      language: v.language,
    }));
    const q = search?.toLowerCase();
    return q ? all.filter((v) => `${v.id} ${v.name}`.toLowerCase().includes(q)) : all;
  },

  async verifyKey() {
    await call('/v1/health');
  },

  async synthesize(_key, req): Promise<SynthResult> {
    const s = req.settings ?? {};
    const r = (await call(
      '/v1/speak',
      {
        text: req.text,
        model: req.model && req.model !== ACTIVE ? req.model : undefined,
        voice: req.voice || undefined,
        language: s.languageCode || undefined,
        speed: s.speed,
        seed: s.seed,
        instruction: req.style || undefined,
        format: 'wav',
        save: false,
        play: false,
      },
      900_000, // big local models can take minutes
    )) as { audio_base64?: string; model?: string };
    if (!r.audio_base64) throw new ProviderError('Voxarium returned no audio', 0);
    return {
      audio: Buffer.from(r.audio_base64, 'base64'),
      mime: 'audio/wav',
      ext: 'wav',
      model: r.model ?? req.model,
      chars: req.text.length,
    };
  },
};
