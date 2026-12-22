import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deadline, errorMessage, failure } from './http.ts';
import { githubInstaller, type LocalApp, type LocalAppStatus, launchDetached, processAlive } from './local-app.ts';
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

const REPO = 'AhmadMansy/voxarium';

type Discovery = {
  enabled?: boolean;
  url?: string | null;
  token?: string | null;
  pid?: number | null;
  version?: string;
  launch?: { command: string; args?: string[] };
};

/** What Voxarium last wrote about itself (kept after it quits, with enabled: false). */
function readDiscovery(): Discovery | null {
  try {
    return JSON.parse(
      fs.readFileSync(
        path.join(process.env.VOXARIUM_DATA_DIR ?? path.join(appDataDir(), 'Voxarium'), 'api.json'),
        'utf8',
      ),
    ) as Discovery;
  } catch {
    return null;
  }
}

/* Where the installers put the app when it has never run (so there is no api.json yet). */
function installedExe(): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Voxarium', 'Voxarium.exe'),
          path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Voxarium', 'Voxarium.exe'),
        ]
      : process.platform === 'darwin'
        ? [
            // RAWI_APPS_ROOT replaces the Applications folders (tests).
            ...(process.env.RAWI_APPS_ROOT
              ? [path.join(process.env.RAWI_APPS_ROOT, 'Voxarium.app/Contents/MacOS/Voxarium')]
              : [
                  '/Applications/Voxarium.app/Contents/MacOS/Voxarium',
                  path.join(os.homedir(), 'Applications/Voxarium.app/Contents/MacOS/Voxarium'),
                ]),
          ]
        : ['/opt/Voxarium/voxarium', '/usr/bin/voxarium'];
  return candidates.find((c) => c && fs.existsSync(c)) ?? null;
}

function launchInfo(): { command: string; args: string[] } | null {
  const d = readDiscovery();
  if (d?.launch?.command && fs.existsSync(d.launch.command))
    return { command: d.launch.command, args: d.launch.args ?? [] };
  const exe = installedExe();
  return exe ? { command: exe, args: ['--hidden'] } : null;
}

/** The API answered (ok or with an error status) or did not answer at all. */
async function health(
  url: string,
  token: string,
): Promise<{ ok: true; version?: string; model?: string } | { ok: false; reached: boolean; error: string }> {
  try {
    const res = await fetch(`${url}/v1/health`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000), // its own engine check can take 15 s
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, reached: true, error: `HTTP ${res.status}: ${errorMessage(text)}` };
    const j = JSON.parse(text) as { version?: string; activeModel?: { name?: string } };
    return { ok: true, version: j.version, model: j.activeModel?.name };
  } catch (e) {
    return { ok: false, reached: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export const voxariumApp: LocalApp = {
  name: 'Voxarium',
  downloadPage: `https://github.com/${REPO}/releases`,

  async status(): Promise<LocalAppStatus> {
    const canLaunch = Boolean(launchInfo());
    const d = readDiscovery();
    const url = process.env.VOXARIUM_API_URL?.replace(/\/$/, '') ?? (d?.enabled !== false ? d?.url : null);
    const token = process.env.VOXARIUM_API_TOKEN ?? d?.token ?? '';
    if (url) {
      const h = await health(url, token);
      if (h.ok) return { state: 'ready', version: h.version ?? d?.version, detail: h.model, canLaunch };
      // The API answered but its engine did not, or the app is up and still loading.
      if (h.reached || processAlive(d?.pid))
        return { state: 'starting', version: d?.version, detail: h.error, canLaunch };
    }
    if (d && processAlive(d.pid)) return { state: 'apiOff', version: d.version, canLaunch };
    return { state: canLaunch ? 'stopped' : 'missing', version: d?.version, canLaunch };
  },

  launch(show = false) {
    const l = launchInfo();
    if (!l) return false;
    return launchDetached(l.command, show ? l.args.filter((a) => a !== '--hidden') : l.args);
  },

  latestInstaller: () => githubInstaller(REPO),
};

export function voxariumTarget(): { url: string; token: string } {
  if (process.env.VOXARIUM_API_URL)
    return { url: process.env.VOXARIUM_API_URL.replace(/\/$/, ''), token: process.env.VOXARIUM_API_TOKEN ?? '' };
  const j = readDiscovery();
  if (j && j.enabled !== false && j.url) return { url: j.url.replace(/\/$/, ''), token: j.token ?? '' };
  if (!j && !installedExe())
    throw new ProviderError(
      `Voxarium is not installed. Download it from https://github.com/${REPO}/releases (Settings → Providers → Voxarium).`,
      400,
    );
  throw new ProviderError(
    'Voxarium is not running or its local API is off. Open Voxarium → Integrations and turn on the API.',
    400,
  );
}

async function call(p: string, body?: unknown, timeoutMs = 30_000, signal?: AbortSignal): Promise<unknown> {
  const t = voxariumTarget();
  let res: Response;
  try {
    res = await fetch(`${t.url}${p}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${t.token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: deadline(timeoutMs, signal),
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
  local: voxariumApp,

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
      req.signal,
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
