import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadInstaller, parseSums, pickAsset } from '../src/providers/local-app.ts';
import { voxariumApp } from '../src/providers/voxarium.ts';

let tmp = '';
const saved = {
  APPDATA: process.env.APPDATA,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
  ProgramFiles: process.env.ProgramFiles,
  RAWI_APPS_ROOT: process.env.RAWI_APPS_ROOT,
};

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-local-'));
  // Point every place Voxarium could be at an empty folder.
  process.env.APPDATA = path.join(tmp, 'roaming');
  process.env.LOCALAPPDATA = path.join(tmp, 'local');
  process.env.ProgramFiles = path.join(tmp, 'pf');
  // macOS: not the real /Applications (Voxarium may be installed on the machine running the tests).
  process.env.RAWI_APPS_ROOT = path.join(tmp, 'apps');
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

const writeDiscovery = (d: unknown) => {
  fs.mkdirSync(path.join(tmp, 'roaming', 'Voxarium'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'roaming', 'Voxarium', 'api.json'), JSON.stringify(d));
};

describe('local apps', () => {
  it('picks the installer for each system', () => {
    const assets = [
      { name: 'Voxarium Setup 1.2.0.exe' },
      { name: 'Voxarium Setup 1.2.0.exe.blockmap' },
      { name: 'Voxarium-1.2.0-arm64.dmg' },
      { name: 'Voxarium-1.2.0-x64.dmg' },
      { name: 'Voxarium-1.2.0.AppImage' },
      { name: 'SHA256SUMS.txt' },
    ];
    expect(pickAsset(assets, 'win32')?.name).toBe('Voxarium Setup 1.2.0.exe');
    expect(pickAsset(assets, 'darwin', 'arm64')?.name).toBe('Voxarium-1.2.0-arm64.dmg');
    expect(pickAsset(assets, 'darwin', 'x64')?.name).toBe('Voxarium-1.2.0-x64.dmg');
    expect(pickAsset(assets, 'linux')?.name).toBe('Voxarium-1.2.0.AppImage');
    expect(parseSums(`${'a'.repeat(64)}  Voxarium Setup 1.2.0.exe\n${'b'.repeat(64)} *x.dmg`)).toEqual({
      'Voxarium Setup 1.2.0.exe': 'a'.repeat(64),
      'x.dmg': 'b'.repeat(64),
    });
  });

  it('keeps a download only when its checksum matches', async () => {
    const bytes = Buffer.from('installer bytes');
    vi.stubGlobal('fetch', async () => new Response(bytes));
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const inst = { version: '1.2.0', name: 'Setup.exe', url: 'https://x/Setup.exe', size: bytes.length };
    const ok = await downloadInstaller({ ...inst, sha256 }, tmp);
    expect(fs.readFileSync(ok)).toEqual(bytes);
    fs.rmSync(ok);
    await expect(downloadInstaller({ ...inst, sha256: '0'.repeat(64) }, tmp)).rejects.toThrow(/checksum/);
    expect(fs.readdirSync(tmp).filter((f) => f.startsWith('Setup'))).toEqual([]);
  });

  it('tells missing, stopped, API off and ready apart', async () => {
    expect((await voxariumApp.status()).state).toBe('missing');

    // Installed but never run: the installer's default location.
    const exe = path.join(tmp, 'local', 'Programs', 'Voxarium', 'Voxarium.exe');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, '');
    const installedState = (await voxariumApp.status()).state;
    expect(installedState).toBe(process.platform === 'win32' ? 'stopped' : 'missing');

    // Ran before and quit: api.json keeps the launch command.
    writeDiscovery({ enabled: false, url: null, pid: null, launch: { command: exe, args: ['--hidden'] } });
    expect(await voxariumApp.status()).toMatchObject({ state: 'stopped', canLaunch: true });

    // Running (this test process stands in for it) with the API off.
    writeDiscovery({ enabled: false, url: null, pid: process.pid, launch: { command: exe } });
    expect((await voxariumApp.status()).state).toBe('apiOff');

    // API on, but its engine times out (what a stuck or loading engine looks like).
    writeDiscovery({ enabled: true, url: 'http://127.0.0.1:7849', token: 't', pid: process.pid });
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('{"error":{"message":"The engine did not answer \\"status\\" in time."}}', { status: 504 }),
    );
    expect(await voxariumApp.status()).toMatchObject({
      state: 'starting',
      detail: expect.stringMatching(/engine did not answer/),
    });

    // Running with the API on.
    writeDiscovery({ enabled: true, url: 'http://127.0.0.1:7849', token: 't', pid: process.pid });
    vi.stubGlobal(
      'fetch',
      async () => new Response(JSON.stringify({ ok: true, version: '1.0.0', activeModel: { name: 'Kokoro' } })),
    );
    expect(await voxariumApp.status()).toMatchObject({ state: 'ready', version: '1.0.0', detail: 'Kokoro' });
  });
});
