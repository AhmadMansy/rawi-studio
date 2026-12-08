import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as core from '@rawi/core';
import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron';

const here = path.dirname(fileURLToPath(import.meta.url));

/* Audio is served to the renderer through a private scheme: rawi-audio://take/<id>, rawi-audio://preview/<name>. */
protocol.registerSchemesAsPrivileged([
  { scheme: 'rawi-audio', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

let win: BrowserWindow | null = null;
const running = new Map<string, AbortController>();
const previews = new Map<string, string>();
/** Installers this app downloaded: the only files runInstaller may open. */
const downloaded = new Set<string>();

const localApp = (provider: string) => {
  const l = core.provider(provider).local;
  if (!l) throw new Error(`${provider} is not a local app.`);
  return l;
};

const providerSummaries = () =>
  core.PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    capabilities: p.capabilities,
    defaultModel: p.defaultModel,
    defaultVoice: p.defaultVoice,
    hasKey: core.hasKey(p.id),
    needsKey: p.needsKey !== false,
    keyFormat: p.keyFormat,
    keyUrl: p.keyUrl,
    emotions: p.emotions ?? [],
    local: p.local ? { name: p.local.name, downloadPage: p.local.downloadPage } : null,
  }));
type ProviderSummary = ReturnType<typeof providerSummaries>[number];

/* Everything the renderer may call. Keys can be set or removed but never read back. */
const api = {
  appInfo: () => ({
    version: app.getVersion(),
    dataDir: core.dataDir(),
    cliPath: path.resolve(here, '../../../../packages/cli/src/cli.ts'),
  }),
  providers: providerSummaries,
  /* Keys for other features (Anthropic for Claude tashkeel), shown with the providers' keys. */
  keyServices: (): ProviderSummary[] =>
    core.KEY_SERVICES.map((s) => ({
      id: s.id,
      label: s.label,
      capabilities: [],
      defaultModel: '',
      defaultVoice: '',
      hasKey: core.hasKey(s.id),
      needsKey: true,
      keyFormat: undefined,
      keyUrl: s.keyUrl,
      emotions: [],
      local: null,
    })),

  /* Tashkeel: engines, word-by-word choices, Quran spans. */
  tashkeelEngines: () => core.listTashkeelEngines(),
  sttEngines: () => core.listSttEngines(),
  checkTakes: (jobId: string, id: string, o: Omit<core.CheckOptions, 'source' | 'onProgress'>) =>
    core.checkTakes(id, {
      ...o,
      source: 'ui',
      onProgress: (done, total, last) => win?.webContents.send('rawi:progress', { jobId, done, total, last }),
    }),
  reviewQueue: (id: string, filter?: 'all' | 'flagged' | 'unchecked') => core.reviewQueue(id, filter),

  /* Crowd validation (crowd.ts): publish to a volunteer page and read the votes back. */
  crowdStatus: (id: string) => core.crowdStatus(id),
  setCrowdLink: (id: string, input: core.CrowdLinkInput) => core.setCrowdLink(id, input),
  removeCrowdLink: (id: string) => core.removeCrowdLink(id),
  publishCrowd: (jobId: string, id: string) =>
    core.publishCrowd(id, {
      onProgress: (done, total) => win?.webContents.send('rawi:progress', { jobId, done, total, last: { key: '' } }),
    }),
  pullCrowd: (id: string, approve: boolean) => core.pullCrowd(id, { approveVerified: approve }),
  applyCrowdText: (id: string, key: string) => core.applyCrowdText(id, key),
  waveform: (takeId: string, points?: number) => core.waveform(takeId, points),
  lineTashkeel: (lineId: string) => core.lineTashkeel(lineId),
  runTashkeel: async (jobId: string, id: string, o: Omit<core.TashkeelRunOptions, 'source' | 'onProgress'>) =>
    core.runTashkeel(id, {
      ...o,
      source: 'ui',
      onProgress: (done, total) => win?.webContents.send('rawi:progress', { jobId, done, total, last: { key: '' } }),
    }),
  editTashkeelWords: (lineId: string, edits: core.WordEdit[]) => core.editTashkeelWords(lineId, edits),
  applyCandidate: (lineId: string, engine: string) => core.applyCandidate(lineId, engine),
  clearTashkeel: (lineId: string) => core.clearTashkeel(lineId),
  localModelStatus: () => core.localModelStatus(),
  downloadLocalModel: (jobId: string) =>
    core.downloadLocalModel((done, total) =>
      win?.webContents.send('rawi:progress', { jobId, done, total, last: { key: '' } }),
    ),
  quranAvailable: () => core.quranAvailable(),
  downloadQuran: () => core.downloadQuran(),
  suggestQuranSpans: (id: string, keys?: string[]) => core.suggestQuranSpans(id, keys),
  setQuranSpan: (lineId: string, span: { from: number; to: number; ref: string }) => core.setQuranSpan(lineId, span),
  removeQuranSpan: (lineId: string, from: number) => core.removeQuranSpan(lineId, from),

  /* Local engines (Voxarium): detect, start, download. */
  localStatus: (provider: string) => localApp(provider).status(),
  localLaunch: (provider: string, show?: boolean) => localApp(provider).launch(show),
  localInstaller: (provider: string) => localApp(provider).latestInstaller(),
  localDownload: async (provider: string) => {
    const inst = await localApp(provider).latestInstaller();
    if (!inst) return null;
    const jobId = `download:${provider}`;
    let lastSent = 0;
    const file = await core.downloadInstaller(inst, app.getPath('downloads'), (done, total) => {
      if (Date.now() - lastSent < 200 && done < total) return;
      lastSent = Date.now();
      win?.webContents.send('rawi:progress', { jobId, done, total, last: { key: inst.name } });
    });
    downloaded.add(file);
    return { file, version: inst.version, verified: Boolean(inst.sha256) };
  },
  runInstaller: (file: string) => {
    if (!downloaded.has(file)) throw new Error('Only installers downloaded by Rawi Studio can be opened here.');
    return shell.openPath(file);
  },
  keyStatus: (provider: string) => core.keyStatus(provider),
  addKey: (provider: string, value: string, label?: string) => {
    core.addKey(provider, value, label);
  },
  updateKey: (id: string, patch: { label?: string; enabled?: boolean }) => core.updateKey(id, patch),
  moveKey: (id: string, delta: number) => core.moveKey(id, delta),
  removeKey: (id: string) => core.removeKey(id),
  testKey: (provider: string, id: string) => core.testKey(provider, id),
  /* Without a key, providers with a fixed list still answer; the others return nothing. */
  listModels: (provider: string) => {
    const key = core.getKey(provider);
    return core
      .provider(provider)
      .listModels(key ?? '')
      .catch((e: unknown) => {
        if (key || core.provider(provider).needsKey === false) throw e;
        return [];
      });
  },
  listVoices: (provider: string, search?: string) => {
    const key = core.getKey(provider);
    return core
      .provider(provider)
      .listVoices(key ?? '', search)
      .catch((e: unknown) => {
        if (key || core.provider(provider).needsKey === false) throw e;
        return [];
      });
  },
  providerUsage: (provider: string, keyId?: string) => core.keyUsage(provider, keyId),
  /** Plays a sample; the same voice and text are synthesized once, then reused. */
  previewVoice: async (v: core.Voicing, text: string, projectId?: string) => {
    const r = await core.previewVoice(v, text, projectId);
    const name = path.basename(r.file);
    previews.set(name, r.file);
    return `rawi-audio://preview/${encodeURIComponent(name)}`;
  },

  getAppSettings: () => core.getAppSettings(),
  setAppSettings: (patch: Partial<core.AppSettings>) => core.setAppSettings(patch),
  usageToday: () => ({ all: core.usageToday(), mcp: core.usageToday('mcp') }),
  usageSummary: (days?: number) => core.usageSummary(days),

  listProjects: () => core.listProjects(),
  getProject: (id: string) => core.getProject(id),
  createProject: (input: { name: string; language?: string }) => core.createProject(input),
  updateProject: (id: string, patch: core.ProjectPatch) => core.updateProject(id, patch),
  deleteProject: (id: string) => core.deleteProject(id),
  revision: (id: string) => core.revision(id),

  getLines: (id: string, f?: core.LineFilter) => core.getLines(id, f),
  upsertLines: (id: string, lines: core.LineInput[]) => core.upsertLines(id, lines),
  deleteLines: (id: string, keys: string[]) => core.deleteLines(id, keys),
  previewImport: (content: string, format: core.ImportFormat, mapping: core.FieldMapping, fileName?: string) =>
    core.parseScript(content, format, mapping, fileName),
  importScript: (id: string, content: string, opts: Parameters<typeof core.importScript>[2]) =>
    core.importScript(id, content, opts),
  importAudioFolder: (id: string, dir: string) => core.importAudioFolder(id, dir),

  listTakes: (lineId: string) => core.listTakes(lineId),
  takesForProject: (id: string) => core.takesForProject(id),
  approveTake: (takeId: string) => core.approveTake(takeId),
  unapproveLine: (lineId: string) => core.unapproveLine(lineId),
  deleteTake: (takeId: string) => core.deleteTake(takeId),

  listLexicon: (id?: string) => core.listLexicon(id),
  addLexiconEntry: (e: {
    projectId?: string | null;
    word: string;
    replacement?: string;
    phoneme?: string;
    note?: string;
  }) => core.addLexiconEntry(e),
  listPresets: () => core.listPresets(),
  savePreset: (p: { id?: string; name: string; voicing: core.Voicing; notes?: string | null; tags?: string[] }) =>
    core.savePreset(p),
  deletePreset: (id: string) => core.deletePreset(id),
  applyPreset: (projectId: string, id: string, target: core.PresetTarget) => core.applyPreset(projectId, id, target),
  planProviderSwitch: (projectId: string, to: { provider: string; model?: string }) =>
    core.planProviderSwitch(projectId, to),
  applyProviderSwitch: (projectId: string, to: { provider: string; model?: string; voices?: Record<string, string> }) =>
    core.applyProviderSwitch(projectId, to),
  deleteLexiconEntry: (id: string) => core.deleteLexiconEntry(id),

  estimate: (id: string, o: core.SelectOptions) => {
    const e = core.estimate(id, o);
    return { toGenerate: e.toGenerate, cached: e.cached, chars: e.chars, byProvider: e.byProvider };
  },
  generate: async (jobId: string, id: string, o: core.SelectOptions & { autoApprove?: boolean }) => {
    const ac = new AbortController();
    running.set(jobId, ac);
    try {
      const r = await core.generate(id, {
        ...o,
        source: 'ui',
        signal: ac.signal,
        onProgress: (done, total, last) => win?.webContents.send('rawi:progress', { jobId, done, total, last }),
      });
      return r.results;
    } finally {
      running.delete(jobId);
    }
  },
  cancel: (jobId: string) => running.get(jobId)?.abort(),
  exportProject: async (id: string, o?: Partial<core.ExportProfile>) => {
    const r = await core.exportProject(id, o);
    return { dir: r.dir, written: r.written.length, skipped: r.skipped, manifest: r.manifest };
  },

  pickFolder: async () => {
    const r = await dialog.showOpenDialog(win as BrowserWindow, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  },
  pickTextFile: async () => {
    const r = await dialog.showOpenDialog(win as BrowserWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Scripts', extensions: ['txt', 'csv', 'tsv', 'json', 'yaml', 'yml', 'srt', 'md'] }],
    });
    const file = r.filePaths[0];
    return r.canceled || !file ? null : { name: path.basename(file), content: fs.readFileSync(file, 'utf8') };
  },
  reveal: (p: string) => shell.showItemInFolder(p),
  openFolder: (p: string) => shell.openPath(p),
  openUrl: (url: string) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
  },
};

export type Api = typeof api;

ipcMain.handle('rawi', async (_e, method: keyof Api, args: unknown[]) => {
  const fn = api[method] as ((...a: unknown[]) => unknown) | undefined;
  if (!fn) throw new Error(`Unknown method ${String(method)}`);
  return fn(...args);
});

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 600,
    title: 'Rawi Studio',
    backgroundColor: '#101114',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, '../preload/index.cjs'), sandbox: true, contextIsolation: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(path.join(here, '../renderer/index.html'));
  if (process.env.RAWI_SHOT) captureForQa(win, process.env.RAWI_SHOT);
}

/*
 * QA helper: RAWI_SHOT=<out.png> captures the window after load and quits.
 * RAWI_SHOT_JS runs a snippet first (e.g. clicking a tab) so other screens can be captured.
 */
function captureForQa(w: BrowserWindow, out: string) {
  w.webContents.once('did-finish-load', async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await wait(1500);
    if (process.env.RAWI_SHOT_JS) await w.webContents.executeJavaScript(process.env.RAWI_SHOT_JS).catch(() => {});
    await wait(1200);
    fs.writeFileSync(out, (await w.webContents.capturePage()).toPNG());
    app.quit();
  });
}

app.whenReady().then(() => {
  core.openDb();
  protocol.handle('rawi-audio', (req) => {
    const u = new URL(req.url);
    const id = decodeURIComponent(u.pathname.replace(/^\//, ''));
    let file: string | undefined;
    if (u.host === 'take') file = core.getTake(id).file;
    else if (u.host === 'preview') file = previews.get(id);
    if (!file || !fs.existsSync(file)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString(), { headers: req.headers });
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  for (const ac of running.values()) ac.abort();
  core.closeDb();
  if (process.platform !== 'darwin') app.quit();
});
