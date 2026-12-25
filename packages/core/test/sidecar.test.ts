import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROVIDERS } from '../src/providers/index.ts';
import { sidecar } from '../src/providers/sidecar.ts';
import { ProviderError } from '../src/providers/types.ts';
import { downloadQuran, resetQuranCache } from '../src/quran.ts';
import {
  findPython,
  installedSidecarEngines,
  installSidecarEngine,
  SIDECAR_ENGINES,
  sidecarScriptDir,
  sidecarStatus,
  startSidecar,
  stopSidecar,
  venvPython,
} from '../src/sidecar.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-sidecar-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';

const ENV = ['RAWI_SIDECAR_URL', 'RAWI_SIDECAR_TOKEN', 'RAWI_SIDECAR_PYTHON', 'RAWI_SIDECAR_UV'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

beforeEach(() => {
  for (const k of ENV) delete process.env[k];
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** 16-bit mono PCM WAV of a tone. */
function wav(seconds: number, rate = 24000): Buffer {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 180 * i) / rate)), 44 + i * 2);
  return b;
}

// Long requests go through node:http; here they reach the stubbed fetch like the others.
vi.mock('../src/providers/long-post.ts', () => ({
  longPost: (url: string, headers: Record<string, string>, body: string, signal: AbortSignal) =>
    fetch(url, { method: 'POST', headers, body, signal }),
}));

type Call = { url: string; init: RequestInit };
function mockFetch(reply: (c: Call) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const c = { url: String(url), init };
    calls.push(c);
    return reply(c);
  });
  return calls;
}

const external = () => {
  process.env.RAWI_SIDECAR_URL = 'http://127.0.0.1:47123/';
  process.env.RAWI_SIDECAR_TOKEN = 'secret-token-123456';
};
const header = (c: Call, h: string) => (c.init.headers as Record<string, string>)[h];

describe('sidecar provider (mocked server)', () => {
  it('is registered as a keyless local engine that can clone', () => {
    const p = PROVIDERS.find((x) => x.id === 'sidecar');
    expect(p).toBe(sidecar);
    expect(sidecar.needsKey).toBe(false);
    expect(sidecar.capabilities).toEqual(expect.arrayContaining(['tts', 'voices', 'voiceClone']));
    expect(sidecar.about?.local).toBe(true);
    expect(sidecar.about?.notes).toMatch(/MIT/);
    expect(sidecar.about?.notes).toMatch(/SILMA/);
    expect(sidecar.local?.name).toBeTruthy();
  });

  it('synthesizes with the token, the engine and Arabic detected', async () => {
    external();
    const audio = wav(0.2);
    const calls = mockFetch(() => new Response(new Uint8Array(audio), { headers: { 'Content-Type': 'audio/wav' } }));
    const r = await sidecar.synthesize('', {
      text: 'مرحبا بكم',
      model: 'chatterbox',
      voice: 'clone-0123abcd',
      settings: { seed: 7, styleExaggeration: 0.5, stability: 0.5, similarity: 0.3, speed: 1.1 },
    });
    expect(r.mime).toBe('audio/wav');
    expect(r.audio.equals(audio)).toBe(true);
    expect(r.chars).toBe(9);
    const c = calls[0] as Call;
    expect(c.url).toBe('http://127.0.0.1:47123/synthesize');
    expect(c.init.method).toBe('POST');
    expect(header(c, 'Authorization')).toBe('Bearer secret-token-123456');
    const body = JSON.parse(String(c.init.body));
    expect(body).toMatchObject({
      text: 'مرحبا بكم',
      engine: 'chatterbox',
      voice: 'clone-0123abcd',
      language: 'ar',
      seed: 7,
      speed: 1.1,
      exaggeration: 0.75,
      cfg_weight: 0.3,
    });
    expect(body.temperature).toBeCloseTo(0.8);
  });

  it('lists voices and clones from a WAV sample', async () => {
    external();
    const calls = mockFetch((c) => {
      if (c.url.endsWith('/voices'))
        return Response.json({
          voices: [
            { id: 'chatterbox:default', name: 'Chatterbox default voice', engine: 'chatterbox', kind: 'builtin' },
            { id: 'clone-aa11bb22', name: 'Huda', language: 'ar', kind: 'clone' },
          ],
        });
      if (c.url.endsWith('/clone')) return Response.json({ id: 'clone-cc33dd44', name: 'Omar', language: 'ar' });
      return Response.json({ ok: true });
    });
    const voices = await sidecar.listVoices('');
    expect(voices.map((v) => v.category)).toEqual(['built-in', 'cloned']);
    expect(await sidecar.listVoices('', 'huda')).toHaveLength(1);

    const sample = wav(4);
    const v = await sidecar.cloneVoice?.('', {
      name: 'Omar',
      language: 'ar',
      transcript: 'السلام عليكم',
      files: [
        { data: wav(1), mime: 'audio/wav', name: 'short.wav' },
        { data: sample, mime: 'audio/wav', name: 'long.wav' },
      ],
    });
    expect(v).toMatchObject({ id: 'clone-cc33dd44', name: 'Omar', category: 'cloned' });
    const clone = calls.find((c) => c.url.endsWith('/clone')) as Call;
    const body = JSON.parse(String(clone.init.body));
    expect(body).toMatchObject({ name: 'Omar', language: 'ar', filename: 'long.wav', transcript: 'السلام عليكم' });
    expect(Buffer.from(body.audio_base64, 'base64').equals(sample)).toBe(true);
    expect(header(clone, 'Authorization')).toBe('Bearer secret-token-123456');

    await sidecar.deleteVoice?.('', 'clone-cc33dd44');
    const del = calls.at(-1) as Call;
    expect(del.url).toBe('http://127.0.0.1:47123/voices/clone-cc33dd44');
    expect(del.init.method).toBe('DELETE');
  });

  it('has SILMA as a commercial Arabic engine whose requirement files ship with the script', () => {
    const silma = SIDECAR_ENGINES.find((e) => e.id === 'silma');
    expect(silma).toMatchObject({ arabic: true, clone: true, commercial: true, languages: ['ar', 'en'] });
    expect(silma?.license).toMatch(/Apache-2\.0/);
    for (const f of [silma?.requirements, silma?.noDeps]) {
      expect(f).toBeTruthy();
      expect(fs.existsSync(path.join(sidecarScriptDir(), f as string))).toBe(true);
    }
    // pynini (via nemo_text_processing) has wheels for Linux x86_64 only: never installed.
    const reqs = ['requirements', 'noDeps'].map((k) =>
      fs.readFileSync(path.join(sidecarScriptDir(), silma?.[k as 'noDeps'] as string), 'utf8'),
    );
    expect(reqs.join('\n')).not.toMatch(/^\s*(pynini|nemo[-_]text[-_]processing|onnxruntime-gpu)\b/m);
    expect(reqs[1]).toMatch(/^silma-tts==/m);
    // Shares one environment with Chatterbox, which pins torch/torchaudio (noted in its requirements file).
    const torch = reqs[0]?.match(/^torch==(\S+)/m)?.[1];
    const chatterbox = fs.readFileSync(path.join(sidecarScriptDir(), 'requirements-chatterbox.txt'), 'utf8');
    expect(chatterbox).toContain(`torch/torchaudio ${torch}`);
    expect(reqs[0]).toContain(`torchaudio==${torch}`);
  });

  it('asks SILMA not to add tashkeel to a line that holds Quran text', async () => {
    external();
    const bodies: Record<string, unknown>[] = [];
    mockFetch((c) => {
      bodies.push(JSON.parse(String(c.init.body)));
      return new Response(new Uint8Array(wav(0.1)), { headers: { 'Content-Type': 'audio/wav' } });
    });
    const say = (text: string, model = 'silma') => sidecar.synthesize('', { text, model, voice: 'silma:commercial' });

    await say('قال الولد: الحمد لله رب العالمين'); // Quran text not downloaded: nothing to check against
    const fatiha = [
      'بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ',
      'ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَٰلَمِينَ',
      'ٱلرَّحْمَٰنِ ٱلرَّحِيمِ',
      'مَٰلِكِ يَوْمِ ٱلدِّينِ',
      'إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ',
      'ٱهْدِنَا ٱلصِّرَٰطَ ٱلْمُسْتَقِيمَ',
      'صِرَٰطَ ٱلَّذِينَ أَنْعَمْتَ عَلَيْهِمْ غَيْرِ ٱلْمَغْضُوبِ عَلَيْهِمْ وَلَا ٱلضَّآلِّينَ',
    ];
    let left = 6236 - fatiha.length;
    const surahs = Array.from({ length: 114 }, (_, i) => {
      const n = i === 0 ? fatiha.length : i === 113 ? left : Math.min(left - (113 - i), 55);
      if (i > 0) left -= n;
      const ayat = i === 0 ? fatiha : Array.from({ length: n }, (_, a) => `ءاية ${i + 1} ${a + 1}`);
      return { number: i + 1, ayahs: ayat.map((text, a) => ({ numberInSurah: a + 1, text })) };
    });
    await downloadQuran(async () => new Response(JSON.stringify({ code: 200, data: { surahs } })));
    try {
      await say('قال الولد: الحمد لله رب العالمين');
      await say('مرحبا بكم في الاستوديو');
      await say('قال الولد: الحمد لله رب العالمين', 'chatterbox');
    } finally {
      fs.rmSync(path.join(tmp, 'quran-uthmani.json'), { force: true });
      resetQuranCache();
    }
    expect(bodies.map((b) => b.engine)).toEqual(['silma', 'silma', 'silma', 'chatterbox']);
    expect(bodies.map((b) => b.tashkeel)).toEqual([undefined, false, undefined, undefined]);
    expect(bodies[0]).toMatchObject({ voice: 'silma:commercial', language: 'ar' });
  });

  it('maps server errors to provider errors that never rest the key', async () => {
    external();
    const req = { text: 'hello', model: 'kokoro', voice: 'kokoro:af_heart' };
    const err = async (status: number, message: string) => {
      mockFetch(() => Response.json({ error: { message } }, { status }));
      return (await sidecar.synthesize('', req).catch((e) => e)) as ProviderError;
    };

    const bad = await err(400, 'Kokoro does not speak ar');
    expect(bad).toBeInstanceOf(ProviderError);
    expect(bad.message).toMatch(/Kokoro does not speak ar/);
    expect([bad.status, bad.auth, bad.quota]).toEqual([400, false, false]);

    const token = await err(401, 'Missing or wrong sidecar token.');
    expect([token.status, token.auth, token.quota]).toEqual([401, false, false]);
    expect(token.message).toMatch(/token/);

    // An engine crash is reported as a request error (no retries for minutes).
    const crash = await err(500, 'RuntimeError: out of memory');
    expect([crash.status, crash.auth, crash.quota]).toEqual([422, false, false]);
    expect(crash.message).toMatch(/out of memory/);

    const missing = await err(503, 'Chatterbox is not installed');
    expect(missing.status).toBe(503);

    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const down = (await sidecar.synthesize('', req).catch((e) => e)) as ProviderError;
    expect(down.status).toBe(0); // transient: retried, and the next call restarts the server
    expect(down.message).toMatch(/not reachable/);
  });
});

/* ------------------------------------------------------------- manager with a fake Python */

const posix = process.platform !== 'win32';

/** A stand-in python: answers the version check, makes venvs, "installs" (fails for a "broken" file). */
function fakePython(version: string): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'fakepy-'));
  const file = path.join(dir, 'python');
  fs.writeFileSync(
    file,
    `#!/bin/sh
case "$2" in *"import silma"*) echo "ModuleNotFoundError: pynini" >&2; exit 1;; esac
if [ "$1" = "-c" ] || [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi
case "$1" in *rawi_sidecar.py) [ "$2" = "--check" ] && exit 0; exit 2;; esac
if [ "$1" = "-m" ] && [ "$2" = "venv" ]; then mkdir -p "$3/bin" && cp "$0" "$3/bin/python"; exit 0; fi
if [ "$1" = "-m" ] && [ "$2" = "pip" ]; then
  for a in "$@"; do last="$a"; done
  case " $* " in *" --no-deps "*) nodeps=" (no deps)";; *) nodeps="";; esac
  echo "Collecting from $(basename "$last")$nodeps"
  case "$last" in *broken*) echo "ERROR: no matching distribution" >&2; exit 1;; esac
  echo "Successfully installed"; exit 0
fi
exit 2
`,
    { mode: 0o755 },
  );
  return file;
}

describe.skipIf(!posix)('sidecar manager (fake python)', () => {
  it('finds Python 3.10+ and refuses older ones', async () => {
    process.env.RAWI_SIDECAR_PYTHON = fakePython('3.11.4');
    expect(await findPython()).toMatchObject({ kind: 'python', version: '3.11.4' });
    process.env.RAWI_SIDECAR_PYTHON = fakePython('3.9.18');
    expect(await findPython()).toBeNull();
    process.env.RAWI_SIDECAR_UV = fakePython('uv 0.9.9');
    expect(await findPython()).toMatchObject({ kind: 'uv' });
  });

  it('makes the venv once, installs engines, and reports them', async () => {
    process.env.RAWI_SIDECAR_PYTHON = fakePython('3.11.4');
    expect(venvPython()).toBe(path.join(tmp, 'sidecar', 'venv', 'bin', 'python'));
    const lines: string[] = [];
    await installSidecarEngine('kokoro', { onLine: (l) => lines.push(l) });
    expect(fs.existsSync(venvPython())).toBe(true);
    expect(lines.join('\n')).toMatch(/Creating the Python environment[\s\S]*requirements-kokoro\.txt[\s\S]*ready/);
    expect(installedSidecarEngines()).toEqual(['kokoro']);

    // Again: the venv is reused, nothing breaks.
    const again: string[] = [];
    await installSidecarEngine('kokoro', { onLine: (l) => again.push(l) });
    expect(again.join('\n')).not.toMatch(/Creating/);

    const s = await sidecarStatus({ disk: true });
    expect(s.state).toBe('stopped');
    expect(s.engines.find((e) => e.id === 'kokoro')?.installed).toBe(true);
    expect(s.engines.find((e) => e.id === 'chatterbox')?.installed).toBe(false);
    expect(s.engines.some((e) => e.id === 'dummy')).toBe(false); // test engine hidden until installed
    expect(s.diskBytes).toBeGreaterThan(0);
    await expect(installSidecarEngine('nope')).rejects.toThrow(/Unknown local model/);
  });

  it('installs SILMA in two steps and checks it through the script', async () => {
    process.env.RAWI_SIDECAR_PYTHON = fakePython('3.11.4');
    const lines: string[] = [];
    await installSidecarEngine('silma', { onLine: (l) => lines.push(l) });
    const log = lines.join('\n');
    expect(log).toMatch(/requirements-silma\.txt\n[\s\S]*requirements-silma-nodeps\.txt \(no deps\)/);
    expect(log).not.toMatch(/requirements-silma\.txt \(no deps\)/);
    // A plain `import silma_tts.api` fails without the script's NeMo stub (the fake python refuses it).
    expect(log).toMatch(/SILMA TTS is ready/);
    expect(installedSidecarEngines()).toEqual(expect.arrayContaining(['kokoro', 'silma']));
  });

  it('keeps the state unchanged when an install fails', async () => {
    process.env.RAWI_SIDECAR_PYTHON = fakePython('3.11.4');
    const dir = fs.mkdtempSync(path.join(tmp, 'scripts-'));
    fs.copyFileSync(path.join(import.meta.dirname, '../../sidecar/rawi_sidecar.py'), path.join(dir, 'rawi_sidecar.py'));
    fs.writeFileSync(path.join(dir, 'requirements-chatterbox.txt'), 'x');
    // The fake pip fails for a requirements file whose path says "broken".
    fs.renameSync(dir, `${dir}-broken`);
    process.env.RAWI_SIDECAR_DIR = `${dir}-broken`;
    try {
      const before = installedSidecarEngines();
      await expect(installSidecarEngine('chatterbox')).rejects.toThrow(/no matching distribution/);
      expect(installedSidecarEngines()).toEqual(before);
    } finally {
      delete process.env.RAWI_SIDECAR_DIR;
    }
  });
});

/* ------------------------------------------------------------- the real script, dummy engine */

function realPython(): string | null {
  for (const p of ['python3', 'python']) {
    try {
      const v = execFileSync(p, ['-c', 'import sys; print(sys.version_info[:2] >= (3, 10))'], {
        encoding: 'utf8',
      }).trim();
      if (v === 'True')
        return execFileSync(p, ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
    } catch {
      /* not here */
    }
  }
  return null;
}
const python = realPython();

describe.skipIf(!python)('sidecar end to end (real Python, dummy engine)', () => {
  it('installs, starts, speaks, clones, deletes and stops', { timeout: 120_000 }, async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-sidecar-e2e-'));
    process.env.RAWI_DATA_DIR = data;
    process.env.RAWI_SIDECAR_PYTHON = python as string;
    try {
      await installSidecarEngine('dummy');
      expect(installedSidecarEngines()).toEqual(['dummy']);
      const t = await startSidecar();
      expect(t.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect((await startSidecar()).url).toBe(t.url); // idempotent
      expect((await sidecarStatus()).state).toBe('ready');

      // Every route needs the token.
      expect((await fetch(`${t.url}/health`)).status).toBe(401);

      const r = await sidecar.synthesize('', { text: 'مرحبا بكم في راوي', model: 'dummy', voice: '' });
      expect(r.audio.subarray(0, 4).toString()).toBe('RIFF');
      expect(r.audio.length).toBeGreaterThan(10_000);

      const v = await sidecar.cloneVoice?.('', {
        name: 'Test voice',
        files: [{ data: wav(4), mime: 'audio/wav', name: 'me.wav' }],
      });
      expect(v?.id).toMatch(/^clone-/);
      expect((await sidecar.listVoices('')).some((x) => x.id === v?.id)).toBe(true);
      const cloned = await sidecar.synthesize('', { text: 'hello there', model: 'dummy', voice: v?.id as string });
      expect(cloned.audio.subarray(0, 4).toString()).toBe('RIFF');

      // Voice conversion: the dummy engine gives the recording back.
      const convert = (headers: Record<string, string>, body: unknown) =>
        fetch(`${t.url}/convert`, { method: 'POST', headers, body: JSON.stringify(body) });
      const auth = { Authorization: `Bearer ${t.token}` };
      const say = wav(1);
      expect((await convert({}, {})).status).toBe(401);
      const same = await convert(auth, { audio_base64: say.toString('base64') });
      expect(Buffer.from(await same.arrayBuffer()).equals(say)).toBe(true);
      expect((await convert(auth, { audio_base64: 'bm90IGF1ZGlv' })).status).toBe(400);

      const short = await sidecar
        .cloneVoice?.('', { name: 'x', files: [{ data: wav(0.5), mime: 'audio/wav', name: 'x.wav' }] })
        .catch((e) => e);
      expect(short).toBeInstanceOf(ProviderError);
      expect((short as ProviderError).status).toBe(400);

      await sidecar.deleteVoice?.('', v?.id as string);
      expect((await sidecar.listVoices('')).some((x) => x.id === v?.id)).toBe(false);

      expect(await stopSidecar()).toBe(true);
      expect((await sidecarStatus()).state).toBe('stopped');
    } finally {
      await stopSidecar();
      process.env.RAWI_DATA_DIR = tmp;
      fs.rmSync(data, { recursive: true, force: true });
    }
  });
});
