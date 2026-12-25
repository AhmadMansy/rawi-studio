import { type ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from './paths.ts';
import { processAlive } from './providers/local-app.ts';

/*
 * Python sidecar: open text-to-speech models (packages/sidecar/rawi_sidecar.py) in a Python process that
 * Rawi installs and runs itself, so voices can be generated and cloned offline and for free.
 *
 *  - Python: `uv` when it is there (it can also fetch a Python), else a python3 ≥ 3.10 on this computer.
 *    RAWI_SIDECAR_UV / RAWI_SIDECAR_PYTHON pick one explicitly.
 *  - Everything lives in <data>/sidecar: venv/ (the engines), models/ (HF_HOME: downloaded weights),
 *    voices/ (cloned reference samples), state.json (installed engines), run.json (pid, port, token of
 *    the running server, so the app and the CLI share it) and sidecar.log.
 *  - The server listens on 127.0.0.1 on a free port and needs a random token on every request.
 *    RAWI_SIDECAR_URL + RAWI_SIDECAR_TOKEN point Rawi at a server started by hand instead.
 * Every step is idempotent: installing twice reuses the venv, starting twice reuses the server.
 */

export interface SidecarEngineInfo {
  id: string;
  label: string;
  /** Short description for Settings. */
  summary: string;
  languages: string[];
  arabic: boolean;
  clone: boolean;
  /** Licence of the code and of the weights. */
  license: string;
  commercial: boolean;
  docs: string;
  /** Rough download size (packages + weights). */
  size: string;
  /** requirements-<id>.txt next to the script; none for the test engine. */
  requirements?: string;
  /**
   * Installed with --no-deps after `requirements`: packages whose declared dependencies cannot install on
   * every platform (their working dependencies are listed in `requirements` instead).
   */
  noDeps?: string;
  /** Python module that is importable once installed. */
  module?: string;
  /** Check the install with `rawi_sidecar.py --check <id>` (the engine needs the script's shims to import). */
  scriptCheck?: boolean;
  /** Not a voice: a helper for takes (hidden from the voice models). */
  tool?: boolean;
  /** Test engine: hidden in the app. */
  test?: boolean;
}

/* Checked 2026-12-10 against the official repositories, PyPI pages and model cards (see the script header). */
export const SIDECAR_ENGINES: SidecarEngineInfo[] = [
  {
    id: 'chatterbox',
    label: 'Chatterbox Multilingual',
    summary: 'Resemble AI. 23 languages including Arabic; clones a voice from a 5–10 second sample.',
    languages: [
      'ar',
      'da',
      'de',
      'el',
      'en',
      'es',
      'fi',
      'fr',
      'he',
      'hi',
      'it',
      'ja',
      'ko',
      'ms',
      'nl',
      'no',
      'pl',
      'pt',
      'ru',
      'sv',
      'sw',
      'tr',
      'zh',
    ],
    arabic: true,
    clone: true,
    license: 'MIT (code and weights); output carries an inaudible Perth watermark',
    commercial: true,
    docs: 'https://github.com/resemble-ai/chatterbox',
    size: '≈ 4 GB',
    requirements: 'requirements-chatterbox.txt',
    module: 'chatterbox',
  },
  {
    id: 'silma',
    label: 'SILMA TTS',
    summary:
      'SILMA AI. Arabic (MSA) and English; adds its own tashkeel to text without it; clones a voice from a 3–8 second sample and its transcript.',
    languages: ['ar', 'en'],
    arabic: true,
    clone: true,
    license: "Apache-2.0 weights, MIT code; built-in voice: SILMA's reference voice for commercial use",
    commercial: true,
    docs: 'https://github.com/SILMA-AI/silma-tts',
    size: '≈ 4 GB',
    requirements: 'requirements-silma.txt',
    noDeps: 'requirements-silma-nodeps.txt',
    module: 'silma_tts',
    scriptCheck: true,
  },
  {
    id: 'kokoro',
    label: 'Kokoro 82M',
    summary:
      'hexgrad. Small and fast, built-in voices for English, Spanish, French, Hindi, Italian, Portuguese. No Arabic, no cloning.',
    languages: ['en', 'en-gb', 'es', 'fr', 'hi', 'it', 'pt'],
    arabic: false,
    clone: false,
    license: 'Apache-2.0 (code and weights)',
    commercial: true,
    docs: 'https://github.com/hexgrad/kokoro',
    size: '≈ 1.5 GB',
    requirements: 'requirements-kokoro.txt',
    module: 'kokoro',
  },
  {
    id: 'dialect',
    label: 'Arabic dialect check',
    summary:
      'HuBERT classifier. Guesses which Arabic a take sounds like (MSA and 17 countries). A hint, not a verdict.',
    languages: ['ar'],
    arabic: true,
    clone: false,
    // Its base, facebook/hubert-base-ls960, is Apache-2.0 too. Classifiers built on Meta's MMS are CC BY-NC.
    license: 'Apache-2.0 (weights: IbrahimAmin/hubert-arabic-spoken-dialect-classifier, checked 2026-12-25)',
    commercial: true,
    docs: 'https://huggingface.co/IbrahimAmin/hubert-arabic-spoken-dialect-classifier',
    size: '≈ 1.5 GB',
    requirements: 'requirements-dialect.txt',
    module: 'transformers',
    tool: true,
  },
  {
    id: 'dummy',
    label: 'Test tone',
    summary: 'A sine tone instead of speech, to test the sidecar without downloading a model.',
    languages: ['ar', 'en'],
    arabic: true,
    clone: true,
    license: 'MIT',
    commercial: true,
    docs: 'https://github.com/AhmadMansy/rawi-studio',
    size: '0',
    test: true,
  },
];

export function sidecarEngine(id: string): SidecarEngineInfo {
  const e = SIDECAR_ENGINES.find((x) => x.id === id);
  if (!e) throw new Error(`Unknown local model "${id}". Known: ${SIDECAR_ENGINES.map((x) => x.id).join(', ')}`);
  return e;
}

/* ------------------------------------------------------------------ paths */

export function sidecarDir(): string {
  const dir = path.join(dataDir(), 'sidecar');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const venvDir = () => path.join(sidecarDir(), 'venv');
const stateFile = () => path.join(sidecarDir(), 'state.json');
const runFile = () => path.join(sidecarDir(), 'run.json');
const logFile = () => path.join(sidecarDir(), 'sidecar.log');

export function venvPython(venv = venvDir()): string {
  return process.platform === 'win32' ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python');
}

/**
 * Folder with rawi_sidecar.py and the requirements files: RAWI_SIDECAR_DIR, the packaged app's resources,
 * or packages/sidecar seen from this file (source) or from the desktop bundle (apps/desktop/out/main).
 */
export function sidecarScriptDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  const candidates = [
    process.env.RAWI_SIDECAR_DIR,
    resources ? path.join(resources, 'sidecar') : undefined,
    path.resolve(here, '../../sidecar'),
    path.resolve(here, '../../../../packages/sidecar'),
  ];
  const dir = candidates.find((d) => d && fs.existsSync(path.join(d, 'rawi_sidecar.py')));
  if (!dir) throw new Error('The local model server (rawi_sidecar.py) is missing from this installation.');
  return dir;
}

/* ------------------------------------------------------------------ state */

interface SidecarState {
  engines: Record<string, { installedAt: string }>;
  /** How the venv was made, e.g. "uv 0.9.2 · Python 3.11.9". */
  python?: string;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function readState(): SidecarState {
  return readJson<SidecarState>(stateFile()) ?? { engines: {} };
}

function writeState(s: SidecarState): void {
  fs.writeFileSync(stateFile(), JSON.stringify(s, null, 2));
}

/** Engines whose install finished (and whose venv is still there). */
export function installedSidecarEngines(): string[] {
  if (!fs.existsSync(venvPython())) return [];
  return Object.keys(readState().engines).filter((id) => SIDECAR_ENGINES.some((e) => e.id === id));
}

/* ------------------------------------------------------------------ Python */

export interface PythonTool {
  kind: 'uv' | 'python';
  command: string;
  /** Extra arguments before ours (the Windows launcher: py -3). */
  args: string[];
  version: string;
}

/** Folders to search besides PATH: apps started from the Dock or Start menu do not get the shell's PATH. */
function searchDirs(): string[] {
  const home = os.homedir();
  const extra =
    process.platform === 'win32'
      ? [
          path.join(home, '.local', 'bin'),
          path.join(home, '.cargo', 'bin'),
          path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps'),
        ]
      : [
          path.join(home, '.local', 'bin'),
          path.join(home, '.cargo', 'bin'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          '/usr/bin',
          '/Library/Frameworks/Python.framework/Versions/Current/bin',
        ];
  return [...(process.env.PATH ?? '').split(path.delimiter), ...extra].filter(Boolean);
}

function which(name: string): string | null {
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name];
  for (const d of searchDirs()) for (const n of names) if (fs.existsSync(path.join(d, n))) return path.join(d, n);
  return null;
}

/** Run a program to the end; resolves with its output and exit code (never rejects on a non-zero exit). */
export function runTool(
  command: string,
  args: string[],
  o: { env?: NodeJS.ProcessEnv; onLine?: (line: string) => void; timeoutMs?: number } = {},
): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    let child: ChildProcess;
    try {
      child = spawn(command, args, { env: o.env ?? process.env, windowsHide: true });
    } catch (e) {
      resolve({ code: -1, out: e instanceof Error ? e.message : String(e) });
      return;
    }
    const timer = o.timeoutMs ? setTimeout(() => child.kill(), o.timeoutMs) : null;
    let partial = '';
    const onData = (b: Buffer) => {
      const s = b.toString('utf8');
      out = (out + s).slice(-20_000);
      if (!o.onLine) return;
      const parts = (partial + s).split(/\r?\n|\r/);
      partial = parts.pop() ?? '';
      for (const p of parts) if (p.trim()) o.onLine(p.trimEnd());
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, out: e.message });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (partial.trim()) o.onLine?.(partial.trimEnd());
      resolve({ code: code ?? -1, out });
    });
  });
}

const MIN_PY: [number, number] = [3, 10];
const PY_VERSION = '-c';
const PY_SNIPPET = 'import sys; print("%d.%d.%d" % sys.version_info[:3])';
/** The Python uv asks for: the newest one the engines' wheels (torch) are published for everywhere. */
export const UV_PYTHON = '3.11';

const okVersion = (v: string) => {
  const [a = 0, b = 0] = v.split('.').map(Number);
  return a > MIN_PY[0] || (a === MIN_PY[0] && b >= MIN_PY[1]);
};

/** uv if present (preferred), else the first python ≥ 3.10. Null when there is neither. */
export async function findPython(): Promise<PythonTool | null> {
  const uv = process.env.RAWI_SIDECAR_UV || (process.env.RAWI_SIDECAR_PYTHON ? null : which('uv'));
  if (uv && fs.existsSync(uv)) {
    const r = await runTool(uv, ['--version'], { timeoutMs: 15_000 });
    if (r.code === 0)
      return {
        kind: 'uv',
        command: uv,
        args: [],
        version:
          r.out
            .trim()
            .replace(/^uv\s+/, '')
            .split(/\s+/)[0] ?? '',
      };
  }
  const candidates: { command: string; args: string[] }[] = [];
  if (process.env.RAWI_SIDECAR_PYTHON) candidates.push({ command: process.env.RAWI_SIDECAR_PYTHON, args: [] });
  else {
    for (const n of ['python3.12', 'python3.11', 'python3.13', 'python3.10', 'python3', 'python']) {
      const p = which(n);
      if (p) candidates.push({ command: p, args: [] });
    }
    if (process.platform === 'win32') {
      const py = which('py');
      if (py) candidates.push({ command: py, args: ['-3'] });
    }
  }
  for (const c of candidates) {
    const r = await runTool(c.command, [...c.args, PY_VERSION, PY_SNIPPET], { timeoutMs: 15_000 });
    const v = r.out.trim().split(/\s+/).pop() ?? '';
    if (r.code === 0 && /^\d+\.\d+\.\d+$/.test(v) && okVersion(v))
      return { kind: 'python', command: c.command, args: c.args, version: v };
  }
  return null;
}

/* ------------------------------------------------------------------ install */

let installing: string | null = null;

export interface InstallOptions {
  /** Each line the installers print (pip / uv progress). */
  onLine?: (line: string) => void;
}

/**
 * Install one engine into <data>/sidecar/venv: make the venv (once), install the engine's requirements,
 * check that it imports. Safe to run again (it repairs or updates). Model weights download on first use.
 */
export async function installSidecarEngine(engineId: string, o: InstallOptions = {}): Promise<void> {
  const engine = sidecarEngine(engineId);
  if (installing) throw new Error(`Already installing ${installing}. Wait for it to finish.`);
  installing = engine.id;
  const say = (line: string) => o.onLine?.(line);
  try {
    const tool = await findPython();
    if (!tool)
      throw new Error(
        'Python 3.10 or newer was not found. Install uv (https://docs.astral.sh/uv/) or Python from python.org, then try again.',
      );
    const py = venvPython();
    const env = { ...process.env, PYTHONNOUSERSITE: '1', VIRTUAL_ENV: venvDir() };
    if (!fs.existsSync(py)) {
      say(`Creating the Python environment (${tool.kind === 'uv' ? `uv ${tool.version}` : `Python ${tool.version}`})…`);
      const r =
        tool.kind === 'uv'
          ? await runTool(tool.command, ['venv', '--python', UV_PYTHON, venvDir()], { onLine: say })
          : await runTool(tool.command, [...tool.args, '-m', 'venv', venvDir()], { onLine: say });
      if (r.code !== 0 || !fs.existsSync(py)) {
        fs.rmSync(venvDir(), { recursive: true, force: true });
        throw new Error(`Could not create the Python environment: ${lastLines(r.out)}`);
      }
    }
    if (engine.requirements) {
      const req = path.join(sidecarScriptDir(), engine.requirements);
      say(`Installing ${engine.label} (${engine.size}). This can take several minutes…`);
      const r =
        tool.kind === 'uv'
          ? await runTool(tool.command, ['pip', 'install', '--python', py, '-r', req], { env, onLine: say })
          : await runTool(py, ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', req], {
              env,
              onLine: say,
            });
      if (r.code !== 0) throw new Error(`Installing ${engine.label} failed: ${lastLines(r.out)}`);
    }
    if (engine.noDeps) {
      const req = path.join(sidecarScriptDir(), engine.noDeps);
      const r =
        tool.kind === 'uv'
          ? await runTool(tool.command, ['pip', 'install', '--python', py, '--no-deps', '-r', req], {
              env,
              onLine: say,
            })
          : await runTool(py, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-deps', '-r', req], {
              env,
              onLine: say,
            });
      if (r.code !== 0) throw new Error(`Installing ${engine.label} failed: ${lastLines(r.out)}`);
    }
    if (engine.module) {
      say(`Checking ${engine.label}…`);
      const args = engine.scriptCheck
        ? [path.join(sidecarScriptDir(), 'rawi_sidecar.py'), '--check', engine.id]
        : ['-c', `import ${engine.module}`];
      const r = await runTool(py, args, { env, timeoutMs: 300_000 });
      if (r.code !== 0) throw new Error(`${engine.label} was installed but does not load: ${lastLines(r.out)}`);
    }
    const s = readState();
    s.engines[engine.id] = { installedAt: new Date().toISOString() };
    s.python = tool.kind === 'uv' ? `uv ${tool.version} · Python ${UV_PYTHON}` : `Python ${tool.version}`;
    writeState(s);
    say(`${engine.label} is ready.`);
    // A running server only knows the engines it was started with.
    if (ownedChild || readRun()) await restartIfRunning();
  } finally {
    installing = null;
  }
}

const lastLines = (out: string) => out.trim().split(/\r?\n/).slice(-6).join('\n');

/** Stop the server and delete the environment and downloaded models. Cloned voices are kept. */
export async function removeSidecar(): Promise<void> {
  if (installing) throw new Error(`Installing ${installing}; wait for it to finish.`);
  await stopSidecar();
  for (const p of [venvDir(), path.join(sidecarDir(), 'models'), stateFile(), logFile()])
    fs.rmSync(p, { recursive: true, force: true });
}

/* ------------------------------------------------------------------ run */

export interface SidecarTarget {
  url: string;
  token: string;
}

interface RunInfo {
  pid: number;
  port: number;
  token: string;
  engines: string[];
  startedAt: string;
}

function readRun(): RunInfo | null {
  const r = readJson<RunInfo>(runFile());
  if (!r) return null;
  if (!processAlive(r.pid)) {
    fs.rmSync(runFile(), { force: true });
    return null;
  }
  return r;
}

/** A server started by hand (RAWI_SIDECAR_URL), which Rawi neither starts nor stops. */
function externalTarget(): SidecarTarget | null {
  const url = process.env.RAWI_SIDECAR_URL?.trim().replace(/\/+$/, '');
  return url ? { url, token: process.env.RAWI_SIDECAR_TOKEN ?? '' } : null;
}

/** Where the running server is, or null. */
export function sidecarTarget(): SidecarTarget | null {
  const ext = externalTarget();
  if (ext) return ext;
  const r = readRun();
  return r ? { url: `http://127.0.0.1:${r.port}`, token: r.token } : null;
}

export interface SidecarHealth {
  ok: boolean;
  version?: string;
  python?: string;
  device?: string;
  busy?: boolean;
  engines?: { id: string; label: string; installed: boolean; loaded: boolean; clone: boolean; languages: string[] }[];
}

export async function sidecarHealth(t: SidecarTarget, timeoutMs = 5000): Promise<SidecarHealth | null> {
  try {
    const res = await fetch(`${t.url}/health`, {
      headers: { Authorization: `Bearer ${t.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok ? ((await res.json()) as SidecarHealth) : null;
  } catch {
    return null;
  }
}

/** The server this process started; it is stopped when this process exits. */
let ownedChild: ChildProcess | null = null;
let starting: Promise<SidecarTarget> | null = null;
let exitHook = false;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

export interface StartOptions {
  /** Keep running after this process exits (CLI `rawi sidecar start`). */
  detached?: boolean;
  /** How long to wait for the server to answer. */
  timeoutMs?: number;
}

/** Start the server with every installed engine, or return the one already running. */
export function startSidecar(o: StartOptions = {}): Promise<SidecarTarget> {
  const ext = externalTarget();
  if (ext) return Promise.resolve(ext);
  starting ??= doStart(o).finally(() => {
    starting = null;
  });
  return starting;
}

async function doStart(o: StartOptions): Promise<SidecarTarget> {
  const engines = installedSidecarEngines();
  const current = readRun();
  if (current) {
    const t = { url: `http://127.0.0.1:${current.port}`, token: current.token };
    const sameEngines = [...current.engines].sort().join() === [...engines].sort().join();
    if (sameEngines && (await sidecarHealth(t))) return t;
    await stopSidecar();
  }
  if (!engines.length) throw new Error('No local model is installed yet. Install one first (Settings → Local models).');
  const port = await freePort();
  const token = crypto.randomBytes(24).toString('hex');
  const log = fs.openSync(logFile(), 'w');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RAWI_SIDECAR_TOKEN: token,
    HF_HOME: path.join(sidecarDir(), 'models'),
    PYTHONUNBUFFERED: '1',
    PYTHONNOUSERSITE: '1',
    PYTORCH_ENABLE_MPS_FALLBACK: '1',
    VIRTUAL_ENV: venvDir(),
  };
  // Not inherited: the server would otherwise talk to itself, or keep the app's Electron mode.
  delete env.RAWI_SIDECAR_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  if (!o.detached) env.RAWI_SIDECAR_PARENT_PID = String(process.pid);
  const child = spawn(
    venvPython(),
    [
      path.join(sidecarScriptDir(), 'rawi_sidecar.py'),
      '--port',
      String(port),
      '--engines',
      engines.join(','),
      '--data',
      sidecarDir(),
    ],
    { env, stdio: ['ignore', log, log], detached: Boolean(o.detached), windowsHide: true },
  );
  fs.closeSync(log);
  let exited: number | null = null;
  child.on('exit', (code) => {
    exited = code ?? -1;
    if (ownedChild === child) ownedChild = null;
  });
  child.on('error', () => {
    exited = -1;
  });
  child.unref();
  if (!child.pid) throw new Error('Could not start the local model server.');
  if (!o.detached) {
    ownedChild = child;
    if (!exitHook) {
      exitHook = true;
      process.once('exit', () => {
        if (ownedChild?.pid) {
          try {
            process.kill(ownedChild.pid);
          } catch {
            /* gone */
          }
          fs.rmSync(runFile(), { force: true });
        }
      });
    }
  }
  const run: RunInfo = { pid: child.pid, port, token, engines, startedAt: new Date().toISOString() };
  fs.writeFileSync(runFile(), JSON.stringify(run), { mode: 0o600 });
  const t = { url: `http://127.0.0.1:${port}`, token };
  const deadline = Date.now() + (o.timeoutMs ?? 60_000);
  while (Date.now() < deadline) {
    if (exited !== null) {
      fs.rmSync(runFile(), { force: true });
      throw new Error(`The local model server stopped at once:\n${sidecarLog(8)}`);
    }
    if (await sidecarHealth(t, 2000)) return t;
    await new Promise((r) => setTimeout(r, 250));
  }
  await stopSidecar();
  throw new Error(`The local model server did not answer in time:\n${sidecarLog(8)}`);
}

/** The server to use: the running one, else start it (when an engine is installed). */
export async function ensureSidecar(): Promise<SidecarTarget> {
  const t = sidecarTarget();
  if (t && (externalTarget() || (await sidecarHealth(t)))) return t;
  return startSidecar();
}

async function restartIfRunning(): Promise<void> {
  const detached = !ownedChild && Boolean(readRun());
  await stopSidecar();
  await startSidecar({ detached });
}

/**
 * Stop the server. `ownOnly`: only one this process started (the app quitting must not stop one the CLI
 * left running). Returns true when something was stopped.
 */
export async function stopSidecar(o: { ownOnly?: boolean } = {}): Promise<boolean> {
  const r = readRun();
  const pid = o.ownOnly ? ownedChild?.pid : (r?.pid ?? ownedChild?.pid);
  if (!pid) return false;
  try {
    process.kill(pid);
  } catch {
    /* already gone */
  }
  for (let i = 0; i < 40 && processAlive(pid); i++) await new Promise((res) => setTimeout(res, 100));
  if (processAlive(pid))
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  if (ownedChild?.pid === pid) ownedChild = null;
  if (!r || r.pid === pid) fs.rmSync(runFile(), { force: true });
  return true;
}

/** The last lines the server wrote (errors from Python or an engine). */
export function sidecarLog(lines = 20): string {
  try {
    return fs.readFileSync(logFile(), 'utf8').trim().split(/\r?\n/).slice(-lines).join('\n');
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ status */

export interface SidecarStatus {
  state: 'ready' | 'starting' | 'stopped' | 'missing';
  /** Python or uv that installs engines; null when neither was found. */
  python: { kind: 'uv' | 'python'; version: string } | null;
  /** How the environment was made, when it exists. */
  environment: string | null;
  engines: (SidecarEngineInfo & { installed: boolean; loaded: boolean })[];
  installing: string | null;
  external: boolean;
  url?: string;
  device?: string;
  version?: string;
  busy?: boolean;
  /** Bytes used by <data>/sidecar (environment, models, voices), when asked for. */
  diskBytes?: number;
  dir: string;
}

let pythonCache: { at: number; tool: PythonTool | null } | null = null;

export async function sidecarStatus(o: { disk?: boolean; includeTest?: boolean } = {}): Promise<SidecarStatus> {
  const installed = new Set(installedSidecarEngines());
  const t = sidecarTarget();
  const h = t ? await sidecarHealth(t) : null;
  if (!pythonCache || Date.now() - pythonCache.at > 60_000) pythonCache = { at: Date.now(), tool: await findPython() };
  const tool = pythonCache.tool;
  const loaded = new Set(h?.engines?.filter((e) => e.loaded).map((e) => e.id));
  const state: SidecarStatus['state'] = h ? 'ready' : t ? 'starting' : installed.size ? 'stopped' : 'missing';
  return {
    state,
    python: tool ? { kind: tool.kind, version: tool.version } : null,
    environment: fs.existsSync(venvPython()) ? (readState().python ?? 'Python') : null,
    engines: SIDECAR_ENGINES.filter((e) => o.includeTest || !e.test || installed.has(e.id)).map((e) => ({
      ...e,
      installed: installed.has(e.id) || Boolean(externalTarget() && h?.engines?.some((x) => x.id === e.id)),
      loaded: loaded.has(e.id),
    })),
    installing,
    external: Boolean(externalTarget()),
    url: t?.url,
    device: h?.device,
    version: h?.version,
    busy: h?.busy,
    diskBytes: o.disk ? await dirSize(sidecarDir()) : undefined,
    dir: sidecarDir(),
  };
}

/** Total size of a folder (does not follow links). */
export async function dirSize(dir: string): Promise<number> {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const sizes = await Promise.all(
    entries.map(async (e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return dirSize(p);
      if (!e.isFile()) return 0;
      try {
        return (await fs.promises.lstat(p)).size;
      } catch {
        return 0;
      }
    }),
  );
  for (const s of sizes) total += s;
  return total;
}
