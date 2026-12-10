/*
 * App updates through electron-updater and GitHub releases (see docs/RELEASING.md).
 *
 * - Only in a packaged app. The release repo comes from app-update.yml, which electron-builder writes into the
 *   app's resources from the publish config (electron-builder.ts), so the repo is set in one place.
 * - "auto" mode downloads in the background and installs on restart (or on quit).
 * - "manual" mode only says that a version is out and opens its release page: macOS builds without a
 *   Developer ID signature (Squirrel.Mac refuses to install into them), an app run from a disk image or a
 *   translocated folder, and Linux builds other than the AppImage.
 * - Checks by itself at most once a day, a little after start, unless turned off. Beta releases only when
 *   the beta channel is on.
 *
 * - Testing: RAWI_UPDATE_URL=<folder served over HTTP with latest*.yml and the installers> uses that feed
 *   (electron-updater's generic provider) and the automatic mode, whatever the signature, so an update can be
 *   tried end to end without a GitHub release (docs/RELEASING.md). On macOS Squirrel still refuses to install
 *   into an ad-hoc signed app; check and download work.
 *
 * Checked 2026-12-10 against electron-updater 6.8.11 as installed (AppUpdater, MacUpdater, GitHubProvider): the
 * CommonJS default export, allowPrerelease with the GitHub releases feed, isPackaged, APPIMAGE on Linux.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as core from '@rawi/core';
import { app, net } from 'electron';
import type { AppUpdater, ProgressInfo, UpdateInfo } from 'electron-updater';

export type UpdateState = 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error';
export type UpdateMode = 'auto' | 'manual' | 'off';
/** Why updates are manual or off. */
export type UpdateReason = 'dev' | 'notConfigured' | 'unsigned' | 'readOnly' | 'notAppImage';

export interface UpdateStatus {
  version: string;
  mode: UpdateMode;
  reason: UpdateReason | null;
  state: UpdateState;
  available: { version: string; url: string; date?: string } | null;
  progress: { percent: number; transferred: number; total: number; bytesPerSecond: number } | null;
  error: string | null;
  settings: core.UpdateSettings;
}

const DAY = 24 * 60 * 60 * 1000;
const FIRST_CHECK_DELAY = 20_000;

let send: (s: UpdateStatus) => void = () => {};
let updater: AppUpdater | null = null;
let repo: { owner: string; repo: string } | null = null;
let mode: UpdateMode = 'off';
let reason: UpdateReason | null = null;
let state: UpdateState = 'idle';
let available: UpdateStatus['available'] = null;
let progress: UpdateStatus['progress'] = null;
let error: string | null = null;
let checking: Promise<UpdateStatus> | null = null;

export function updateSettings(): core.UpdateSettings {
  return { ...core.DEFAULT_APP_SETTINGS.updates, ...core.getAppSettings().updates };
}

export function status(): UpdateStatus {
  return {
    version: app.getVersion(),
    mode,
    reason,
    state,
    available,
    progress,
    error,
    settings: updateSettings(),
  };
}

const emit = () => send(status());
const set = (patch: { state?: UpdateState; error?: string | null }) => {
  if (patch.state) state = patch.state;
  if (patch.error !== undefined) error = patch.error;
  emit();
};

/** First line of an error, without the stack or the release feed electron-updater sometimes appends. */
const shortError = (e: unknown) =>
  String(e instanceof Error ? e.message : e)
    .split('\n')[0]
    ?.trim()
    .slice(0, 240) || 'Update failed';

/** Test feed (see the header); never set in normal use. */
const testFeed = () => process.env.RAWI_UPDATE_URL?.trim() || null;

const releaseUrl = (version: string) =>
  testFeed() ?? (repo ? `https://github.com/${repo.owner}/${repo.repo}/releases/tag/v${version}` : '');

/** owner / repo of the GitHub publish config electron-builder wrote next to the app. */
function readRepo(): { owner: string; repo: string } | null {
  try {
    const yml = fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8');
    const field = (k: string) => yml.match(new RegExp(`^${k}:\\s*['"]?([^'"\\s]+)`, 'm'))?.[1];
    const provider = field('provider');
    const owner = field('owner');
    const name = field('repo');
    return provider === 'github' && owner && name ? { owner, repo: name } : null;
  } catch {
    return null;
  }
}

/** True for a Developer ID signature; false for ad-hoc ("-") or unsigned builds. */
function macDeveloperIdSigned(bundle: string): Promise<boolean> {
  return new Promise((resolve) =>
    execFile('/usr/bin/codesign', ['-dv', '--verbose=2', bundle], { timeout: 10_000 }, (e, out, err) =>
      resolve(!e && /Authority=Developer ID Application:/.test(`${out}${err}`)),
    ),
  );
}

async function detectMode(): Promise<{ mode: UpdateMode; reason: UpdateReason | null }> {
  if (!app.isPackaged) return { mode: 'off', reason: 'dev' };
  if (testFeed()) return { mode: 'auto', reason: null };
  repo = readRepo();
  if (!repo) return { mode: 'off', reason: 'notConfigured' };
  if (process.platform === 'darwin') {
    const bundle = path.resolve(process.execPath, '../../..');
    if (bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/'))
      return { mode: 'manual', reason: 'readOnly' };
    if (!(await macDeveloperIdSigned(bundle))) return { mode: 'manual', reason: 'unsigned' };
  }
  if (process.platform === 'linux' && !process.env.APPIMAGE) return { mode: 'manual', reason: 'notAppImage' };
  return { mode: 'auto', reason: null };
}

async function loadUpdater(): Promise<AppUpdater> {
  // electron-updater is CommonJS: take autoUpdater from the default export.
  const mod = await import('electron-updater');
  const cjs = (mod as unknown as { default?: typeof mod }).default;
  const u = cjs?.autoUpdater ?? mod.autoUpdater;
  const feed = testFeed();
  if (feed) u.setFeedURL({ provider: 'generic', url: feed });
  u.autoDownload = false;
  u.autoInstallOnAppQuit = true;
  u.allowDowngrade = false;
  u.logger = { info: () => {}, warn: (m) => console.warn('[updater]', m), error: (m) => console.error('[updater]', m) };

  u.on('checking-for-update', () => set({ state: 'checking', error: null }));
  u.on('update-available', (info: UpdateInfo) => {
    available = { version: info.version, url: releaseUrl(info.version), date: info.releaseDate };
    set({ state: 'available' });
  });
  u.on('update-not-available', () => {
    available = null;
    set({ state: 'none' });
  });
  u.on('download-progress', (p: ProgressInfo) => {
    progress = { percent: p.percent, transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond };
    state = 'downloading';
    emit();
  });
  u.on('update-downloaded', (info: UpdateInfo) => {
    available = { version: info.version, url: releaseUrl(info.version), date: info.releaseDate };
    progress = null;
    set({ state: 'ready' });
  });
  u.on('error', (e: Error) => {
    progress = null;
    set({ state: available && state === 'downloading' ? 'available' : 'error', error: shortError(e) });
  });
  return u;
}

/* ------------------------------------------------------------ manual mode: GitHub releases API */

/** Compares x.y.z[-pre.n] versions; returns >0 when a is newer. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [main = '', pre] = v.replace(/^v/, '').split('+')[0]?.split(/-(.*)/s) ?? [];
    return { nums: main.split('.').map((n) => Number.parseInt(n, 10) || 0), pre: pre ? pre.split('.') : [] };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d;
  }
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length; // a release beats its prereleases
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

async function manualCheck(): Promise<void> {
  if (!repo) return;
  const beta = updateSettings().channel === 'beta';
  const res = await net.fetch(`https://api.github.com/repos/${repo.owner}/${repo.repo}/releases?per_page=20`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'RawiStudio-updater' },
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const list = (await res.json()) as {
    tag_name: string;
    html_url: string;
    draft: boolean;
    prerelease: boolean;
    published_at?: string;
  }[];
  const current = app.getVersion();
  const best = list
    .filter((r) => !r.draft && (beta || !r.prerelease))
    .filter((r) => compareVersions(r.tag_name, current) > 0)
    .sort((a, b) => compareVersions(b.tag_name, a.tag_name))[0];
  available = best ? { version: best.tag_name.replace(/^v/, ''), url: best.html_url, date: best.published_at } : null;
  set({ state: best ? 'available' : 'none', error: null });
}

/* ------------------------------------------------------------ public API (IPC methods in index.ts) */

export async function check(): Promise<UpdateStatus> {
  if (mode === 'off') return status();
  if (state === 'downloading' || state === 'ready') return status();
  if (checking) return checking;
  checking = (async () => {
    core.setAppSettings({ updates: { ...updateSettings(), lastCheck: Date.now() } });
    try {
      if (mode === 'manual') {
        set({ state: 'checking', error: null });
        await manualCheck();
      } else {
        updater ??= await loadUpdater();
        updater.allowPrerelease = updateSettings().channel === 'beta';
        await updater.checkForUpdates();
        if (state === 'available' && updateSettings().auto) void download();
      }
    } catch (e) {
      set({ state: 'error', error: shortError(e) });
    }
    return status();
  })().finally(() => {
    checking = null;
  });
  return checking;
}

export async function download(): Promise<UpdateStatus> {
  if (mode !== 'auto' || !updater || state !== 'available') return status();
  progress = { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 };
  set({ state: 'downloading', error: null });
  try {
    await updater.downloadUpdate();
  } catch (e) {
    progress = null;
    set({ state: 'available', error: shortError(e) });
  }
  return status();
}

/** Quits, installs the downloaded version and starts it again. */
export function install(): void {
  if (mode !== 'auto' || !updater || state !== 'ready') return;
  // Windows: silent NSIS install, then run the app again. macOS / Linux ignore the arguments.
  setImmediate(() => updater?.quitAndInstall(true, true));
}

export function setSettings(patch: Partial<Pick<core.UpdateSettings, 'auto' | 'channel'>>): UpdateStatus {
  const prev = updateSettings();
  const next: core.UpdateSettings = { ...prev };
  if (typeof patch.auto === 'boolean') next.auto = patch.auto;
  if (patch.channel === 'stable' || patch.channel === 'beta') next.channel = patch.channel;
  // A new channel means a new answer: let the next check run now.
  if (next.channel !== prev.channel) {
    delete next.lastCheck;
    if (state === 'none' || state === 'available' || state === 'error') {
      available = null;
      state = 'idle';
    }
  }
  core.setAppSettings({ updates: next });
  emit();
  return status();
}

function autoCheckIfDue() {
  const s = updateSettings();
  if (!s.auto || mode === 'off') return;
  if (s.lastCheck && Date.now() - s.lastCheck < DAY) return;
  void check();
}

/** Called once when the app is ready. `sendStatus` forwards every change to the renderer. */
export async function initUpdater(sendStatus: (s: UpdateStatus) => void): Promise<void> {
  send = sendStatus;
  const m = await detectMode();
  mode = m.mode;
  reason = m.reason;
  emit();
  if (mode === 'off') return;
  setTimeout(autoCheckIfDue, FIRST_CHECK_DELAY);
  // The app may stay open for days: look again every few hours (still at most once a day).
  setInterval(autoCheckIfDue, 4 * 60 * 60 * 1000);
}
