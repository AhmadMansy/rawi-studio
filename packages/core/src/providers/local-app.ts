import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Local engines are separate apps (Voxarium today). When one is missing or not running,
 * the studio says so and helps: start it, open its download page, or fetch its installer
 * from the latest GitHub release (checked against SHA256SUMS.txt when the release has one).
 */

export type LocalAppState =
  /** Running and its API answers. */
  | 'ready'
  /** Running and its API is on, but its engine does not answer (still starting, or stuck). */
  | 'starting'
  /** Running, but its local API is switched off. */
  | 'apiOff'
  /** Installed (we know how to start it) but not running. */
  | 'stopped'
  /** Not found on this computer. */
  | 'missing';

export interface LocalAppStatus {
  state: LocalAppState;
  version?: string;
  /** Extra detail, e.g. the active model or why the API did not answer. */
  detail?: string;
  canLaunch: boolean;
}

export interface Installer {
  version: string;
  name: string;
  url: string;
  size: number;
  /** From the release's SHA256SUMS.txt, when it has one. */
  sha256?: string;
}

export interface LocalApp {
  name: string;
  /** Page to open when there is no installer for this system. */
  downloadPage: string;
  status(): Promise<LocalAppStatus>;
  /** Start the app (in the background, or with its window when `show`). False when we do not know how. */
  launch(show?: boolean): boolean;
  /** Installer for this system from the latest release, or null. */
  latestInstaller(): Promise<Installer | null>;
}

/** Start a program detached from this process. */
export function launchDetached(command: string, args: string[]): boolean {
  if (!fs.existsSync(command)) return false;
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  child.unref();
  return true;
}

/** True when a process with this id exists. */
export function processAlive(pid: number | null | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Which release asset fits this computer. */
export function pickAsset<T extends { name: string }>(
  assets: T[],
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): T | undefined {
  const by = (re: RegExp) => assets.filter((a) => re.test(a.name) && !/\.blockmap$/i.test(a.name));
  if (platform === 'win32') {
    // Releases may ship one installer per architecture (…-win-x64.exe, …-win-arm64.exe).
    const exes = by(/\.exe$/i);
    return (
      (arch === 'arm64' ? exes.find((a) => /arm64/i.test(a.name)) : exes.find((a) => !/arm64/i.test(a.name))) ?? exes[0]
    );
  }
  if (platform === 'darwin') {
    const dmgs = by(/\.dmg$/i);
    return dmgs.find((a) => (arch === 'arm64' ? /arm64/i : /x64|intel/i).test(a.name)) ?? dmgs[0];
  }
  return by(/\.AppImage$/i)[0] ?? by(/\.deb$/i)[0];
}

/** Latest GitHub release of owner/repo → installer for this computer. Null when there is none. */
export async function githubInstaller(repo: string): Promise<Installer | null> {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'rawi-studio' };
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers,
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 404) return null; // no release yet
  if (!res.ok) throw new Error(`GitHub HTTP ${res.status} while looking for the latest release`);
  const rel = (await res.json()) as {
    tag_name: string;
    assets: { name: string; browser_download_url: string; size: number }[];
  };
  const asset = pickAsset(rel.assets);
  if (!asset) return null;
  let sha256: string | undefined;
  const sums = rel.assets.find((a) => /^SHA256SUMS(\.txt)?$/i.test(a.name));
  if (sums) {
    const text = await (
      await fetch(sums.browser_download_url, { headers, signal: AbortSignal.timeout(20_000) })
    ).text();
    sha256 = parseSums(text)[asset.name];
  }
  return {
    version: rel.tag_name.replace(/^v/, ''),
    name: asset.name,
    url: asset.browser_download_url,
    size: asset.size,
    sha256,
  };
}

/** "hash  file" lines (sha256sum format, optional * before the name). */
export function parseSums(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m?.[1] && m[2]) out[m[2].trim()] = m[1].toLowerCase();
  }
  return out;
}

/** Download an installer into `dir`, verifying its SHA-256 when known. Returns the file path. */
export async function downloadInstaller(
  inst: Installer,
  dir: string,
  onProgress?: (done: number, total: number) => void,
): Promise<string> {
  const res = await fetch(inst.url, { headers: { 'User-Agent': 'rawi-studio' } });
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, path.basename(inst.name));
  const part = `${file}.part`;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(part);
  let done = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      done += chunk.length;
      if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
      onProgress?.(done, inst.size);
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw e;
  }
  const got = hash.digest('hex');
  if (inst.sha256 && got !== inst.sha256) {
    fs.rmSync(part, { force: true });
    throw new Error(`The download does not match the published checksum (${inst.name}). Nothing was kept.`);
  }
  fs.renameSync(part, file);
  return file;
}
