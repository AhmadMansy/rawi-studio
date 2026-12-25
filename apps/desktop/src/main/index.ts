import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { RunningServer } from '@rawi/cli/server';
import * as core from '@rawi/core';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, protocol, shell } from 'electron';
import * as updater from './updater.ts';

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
    about: p.about ?? null,
  }));
type ProviderSummary = ReturnType<typeof providerSummaries>[number];

/* Everything the renderer may call. Keys can be set or removed but never read back. */
const api = {
  appInfo: () => ({
    version: app.getVersion(),
    dataDir: core.dataDir(),
    cliPath: path.resolve(here, '../../../../packages/cli/src/cli.ts'),
    mcpEntry: path.join(here, 'mcp-server.js'),
    execPath: process.execPath,
    packaged: app.isPackaged,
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
      keyFormat: s.keyFormat,
      keyUrl: s.keyUrl,
      emotions: [],
      local: null,
      about: null,
    })),

  /* Tashkeel: engines, word-by-word choices, Quran spans. */
  tashkeelEngines: () => core.listTashkeelEngines(),
  sttEngines: () => core.listSttEngines(),
  checkTakes: (jobId: string, id: string, o: Omit<core.CheckOptions, 'source' | 'onProgress'>) =>
    core.checkTakes(id, {
      ...o,
      source: 'ui',
      onProgress: (done, total, last) => toWindow('rawi:progress', { jobId, done, total, last }),
    }),
  reviewQueue: (id: string, filter?: 'all' | 'flagged' | 'unchecked') => core.reviewQueue(id, filter),

  /* Crowd validation (crowd.ts): publish to a volunteer page and read the votes back. */
  crowdStatus: (id: string) => core.crowdStatus(id),
  setCrowdLink: (id: string, input: core.CrowdLinkInput) => core.setCrowdLink(id, input),
  removeCrowdLink: (id: string) => core.removeCrowdLink(id),
  publishCrowd: (jobId: string, id: string) =>
    core.publishCrowd(id, {
      onProgress: (done, total) => toWindow('rawi:progress', { jobId, done, total, last: { key: '' } }),
    }),
  pullCrowd: (id: string, approve: boolean) => core.pullCrowd(id, { approveVerified: approve }),
  applyCrowdText: (id: string, key: string) => core.applyCrowdText(id, key),
  waveform: (takeId: string, points?: number) => core.waveform(takeId, points),
  lineTashkeel: (lineId: string) => core.lineTashkeel(lineId),
  runTashkeel: async (jobId: string, id: string, o: Omit<core.TashkeelRunOptions, 'source' | 'onProgress'>) =>
    core.runTashkeel(id, {
      ...o,
      source: 'ui',
      onProgress: (done, total) => toWindow('rawi:progress', { jobId, done, total, last: { key: '' } }),
    }),
  editTashkeelWords: (lineId: string, edits: core.WordEdit[]) => core.editTashkeelWords(lineId, edits),
  applyCandidate: (lineId: string, engine: string) => core.applyCandidate(lineId, engine),
  clearTashkeel: (lineId: string) => core.clearTashkeel(lineId),
  localModelStatus: () => core.localModelStatus(),
  downloadLocalModel: (jobId: string) =>
    core.downloadLocalModel((done, total) => toWindow('rawi:progress', { jobId, done, total, last: { key: '' } })),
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
      toWindow('rawi:progress', { jobId, done, total, last: { key: inst.name } });
    });
    downloaded.add(file);
    return { file, version: inst.version, verified: Boolean(inst.sha256) };
  },
  runInstaller: (file: string) => {
    if (!downloaded.has(file)) throw new Error('Only installers downloaded by Rawi Studio can be opened here.');
    return shell.openPath(file);
  },

  /* Local models (Python sidecar, core/sidecar.ts): install engines, start, stop. */
  sidecarStatus: (disk?: boolean) => core.sidecarStatus({ disk }),
  /** Install lines arrive as 'rawi:progress' with jobId `sidecar:<engine>` (last.key = the line). */
  sidecarInstall: async (engine: string) => {
    const jobId = `sidecar:${engine}`;
    let n = 0;
    await core.installSidecarEngine(engine, {
      onLine: (line) => toWindow('rawi:progress', { jobId, done: ++n, total: 0, last: { key: line } }),
    });
    return core.sidecarStatus({ disk: true });
  },
  sidecarStart: async () => {
    await core.startSidecar();
    return core.sidecarStatus();
  },
  sidecarStop: async () => {
    await core.stopSidecar();
    return core.sidecarStatus();
  },
  sidecarRemove: async () => {
    await core.removeSidecar();
    return core.sidecarStatus({ disk: true });
  },
  sidecarLog: () => core.sidecarLog(40),

  /* Models that run inside the app (core/models.ts). Accepting a licence is only ever a click of the user. */
  audioModels: () => core.audioModels(),
  acceptModelTerms: (id: string) => core.acceptModelTerms(id),
  /** Progress arrives as 'rawi:progress' with jobId `model:<id>`. */
  downloadAudioModel: async (id: string) => {
    let last = 0;
    await core.downloadModel(id, {
      onProgress: (done, total) => {
        if (Date.now() - last < 200 && done < total) return;
        last = Date.now();
        toWindow('rawi:progress', { jobId: `model:${id}`, done, total, last: { key: '' } });
      },
    });
  },
  cancelAudioModel: (id: string) => core.cancelModelDownload(id),
  removeAudioModel: (id: string) => core.removeModel(id),

  /* What they do for takes, lines and sounds (voice-tools.ts, sounds.ts). */
  denoiseTake: (takeId: string, strength?: number) => core.denoiseTake(takeId, { strength, source: 'ui' }),
  convertVoice: (o: Omit<core.ConvertRequest, 'source' | 'audio'>) => core.convertVoice({ ...o, source: 'ui' }),
  guessDialect: (takeId: string) => core.guessDialect(takeId),
  checkRecitation: (takeId: string) => core.checkRecitation(takeId),
  rankTakes: (id: string, o?: { keys?: string[]; approve?: boolean }) => core.rankTakes(id, o),
  searchLines: (id: string, query: string) => core.searchLines(id, query, { limit: 50 }),
  similarLines: (id: string) => core.similarLines(id),
  suggestSounds: (id: string, o: { keys?: string[]; music?: boolean }) =>
    core.suggestSounds(id, { ...o, source: 'ui' }),
  addSounds: (id: string, ideas: core.SoundIdea[]) => core.addSounds(id, ideas),
  searchSounds: async (jobId: string, query: string) => {
    const found = await core.searchSounds(query, {
      source: 'ui',
      onProgress: (done, total) => toWindow('rawi:progress', { jobId, done, total, last: { key: '' } }),
    });
    return found.map((f) => {
      const name = createHash('sha256').update(f.file).digest('hex').slice(0, 24) + path.extname(f.file);
      previews.set(name, f.file);
      return { ...f, url: `rawi-audio://preview/${encodeURIComponent(name)}` };
    });
  },
  applySound: (lineId: string, file: string) => core.useSound(lineId, file, 'ui'),
  whoseSound: (file: string) => core.whoseSound(file),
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
  usageReport: (days?: number) => core.usageReport(days),
  billing: () =>
    core.PROVIDERS.map((p) => ({
      id: p.id,
      label: p.label,
      unit: p.billing?.unit ?? (p.about?.local || p.local ? ('free' as const) : ('characters' as const)),
      requestQuota: Boolean(p.billing?.requestQuota),
      hasPrice: Boolean(p.billing?.price),
      hasKey: core.hasKey(p.id),
    })),

  /* Version history, find and replace, project files. */
  listRevisions: (id: string, o?: { limit?: number; before?: number }) => core.listRevisions(id, o),
  revisionChanges: (id: string, rev: string) => core.revisionChanges(id, rev),
  undo: (id: string) => core.undoLast(id),
  redo: (id: string) => core.redoLast(id),
  undoRevision: (id: string, rev: string) => core.undoRevision(id, rev),
  undoState: (id: string) => core.undoState(id),
  restoreTo: (id: string, historyId: number) => core.restoreTo(id, historyId),
  lineVersions: (lineId: string) => core.lineVersions(lineId),
  restoreLine: (lineId: string, version: number) => core.restoreLine(lineId, version),
  listCheckpoints: (id: string) => core.listCheckpoints(id),
  createCheckpoint: (id: string, name: string) => core.createCheckpoint(id, name),
  deleteCheckpoint: (id: string, checkpoint: string) => core.deleteCheckpoint(id, checkpoint),
  restoreCheckpoint: (id: string, checkpoint: string) => core.restoreCheckpoint(id, checkpoint),
  compareCheckpoint: (id: string, checkpoint: string) => {
    const c = core.getCheckpoint(id, checkpoint);
    return { keys: core.changedKeysSince(id, c.historyId), changes: core.changesSince(id, c.historyId, 500) };
  },
  planReplace: (id: string, o: core.ReplaceOptions) => core.planReplace(id, o),
  replaceInLines: (id: string, o: core.ReplaceOptions) => core.replaceInLines(id, o),
  saveBundle: async (id: string, takes: NonNullable<core.BundleOptions['takes']>) => {
    const name = core.getProject(id).name.replace(/[<>:"/\\|?*]/g, '_');
    const r = await dialog.showSaveDialog(win as BrowserWindow, {
      defaultPath: `${name}.rawi`,
      filters: [{ name: 'Rawi Studio', extensions: ['rawi'] }],
    });
    return r.canceled || !r.filePath ? null : core.exportBundle(id, r.filePath, { takes });
  },
  openBundle: async () => {
    const r = await dialog.showOpenDialog(win as BrowserWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Rawi Studio', extensions: ['rawi'] }],
    });
    const file = r.filePaths[0];
    if (r.canceled || !file) return null;
    const b = core.importBundle(file);
    return { id: b.project.id, name: b.project.name, lines: b.lines, takes: b.takes };
  },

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
  spliceTakes: (req: core.SpliceRequest) => core.spliceTakes({ ...req, source: 'ui' }),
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
    const month = core.usageReport(1).month;
    return {
      toGenerate: e.toGenerate,
      cached: e.cached,
      chars: e.chars,
      requests: e.requests,
      cost: e.cost,
      byProvider: e.byProvider,
      /** Largest group of lines sharing a request. */
      sharedBy: Math.max(0, ...e.batches.map((b) => b.length)),
      /** Whether a cheaper tier exists for a voice in this run. */
      economyAvailable: e.items.some(
        (i) => !i.cachedTakeId && core.provider(i.voicing.provider).billing?.flex?.(i.voicing.model),
      ),
      quotas: Object.keys(e.byProvider).flatMap((id) => {
        const limit = core.getAppSettings()['quota.requestsPerDay'][id];
        return limit ? [{ provider: id, limit, used: core.requestsToday(id) }] : [];
      }),
      month,
    };
  },
  generate: async (jobId: string, id: string, o: core.SelectOptions & { autoApprove?: boolean }) => {
    const ac = new AbortController();
    running.set(jobId, ac);
    try {
      const r = await core.generate(id, {
        ...o,
        source: 'ui',
        signal: ac.signal,
        onProgress: (done, total, last) => toWindow('rawi:progress', { jobId, done, total, last }),
      });
      return r.results;
    } finally {
      running.delete(jobId);
      if (ac.signal.aborted) toWindow('rawi:progress', { jobId, done: 0, total: 0, last: { key: '' }, ended: true });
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
  pickFile: async (kind: 'audio' | 'media' | 'book' | 'any', multi = false) => {
    const filters: Record<string, { name: string; extensions: string[] }[]> = {
      audio: [{ name: 'Audio', extensions: ['wav', 'mp3', 'm4a', 'ogg', 'opus', 'flac', 'webm', 'aif', 'aiff'] }],
      media: [
        {
          name: 'Audio or video',
          extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi', 'wav', 'mp3', 'm4a', 'ogg', 'flac'],
        },
      ],
      book: [{ name: 'Books', extensions: ['epub', 'md', 'markdown', 'txt'] }],
      any: [],
    };
    const r = await dialog.showOpenDialog(win as BrowserWindow, {
      properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: filters[kind],
    });
    return r.canceled ? [] : r.filePaths;
  },
  pickSaveFile: async (name: string, ext: string) => {
    const r = await dialog.showSaveDialog(win as BrowserWindow, {
      defaultPath: name,
      filters: [{ name: ext, extensions: [ext] }],
    });
    return r.canceled ? null : (r.filePath ?? null);
  },

  /* Line kinds, cues and recordings. */
  addRecordedTake: (lineId: string, data: Uint8Array, ext: string, approve: boolean) =>
    core.addAudioTake(lineId, Buffer.from(data), { ext, approve, source: 'ui', provider: 'recorded' }),
  addFileTake: (lineId: string, file: string, approve: boolean) =>
    core.addAudioTake(lineId, fs.readFileSync(file), {
      ext: path.extname(file).slice(1),
      approve,
      source: 'ui',
      provider: 'imported',
    }),

  /* Voice lab: design, clone, sound effects and music generators. */
  voiceLabProviders: () => core.voiceLabProviders(),
  designVoice: async (provider: string, req: { description: string; text?: string; language?: string }) => {
    const previews = await core.designVoice(provider, req);
    return previews.map((p) => {
      const name = path.basename(p.file);
      previews_.set(name, p.file);
      return { ...p, url: `rawi-audio://preview/${encodeURIComponent(name)}` };
    });
  },
  previewSound: async (kind: 'sfx' | 'music', v: core.Voicing, prompt: string) => {
    const r = await core.previewSound(kind, v, prompt);
    const name = path.basename(r.file);
    previews.set(name, r.file);
    return `rawi-audio://preview/${encodeURIComponent(name)}`;
  },
  saveDesignedVoice: (provider: string, input: { previewId: string; name: string; description: string }) =>
    core.saveDesignedVoice(provider, input),
  cloneVoice: (
    provider: string,
    input: Omit<core.CloneInput, 'files'> & { files: (string | { data: Uint8Array; name: string; mime: string })[] },
  ) =>
    core.cloneVoice(provider, {
      ...input,
      files: input.files.map((f) =>
        typeof f === 'string' ? f : { data: Buffer.from(f.data), name: f.name, mime: f.mime },
      ),
    }),

  /* Translate, dub, assemble, books. */
  translationEngines: () => core.listTranslationEngines(),
  translateProject: (jobId: string, id: string, o: Omit<core.TranslateOptions, 'source' | 'onProgress'>) =>
    core.translateProject(id, {
      ...o,
      source: 'ui',
      onProgress: (done, total) => toWindow('rawi:progress', { jobId, done, total, last: { key: '' } }),
    }),
  /** Progress: total 100, last.key = the step (listen, speakers, voices). */
  transcribeToLines: async (
    jobId: string,
    id: string,
    file: string,
    o: Omit<core.TranscribeOptions, 'source' | 'signal' | 'onProgress'>,
  ) => {
    const ac = new AbortController();
    running.set(jobId, ac);
    try {
      return await core.transcribeToLines(id, file, {
        ...o,
        source: 'ui',
        signal: ac.signal,
        onProgress: (step, share) =>
          toWindow('rawi:progress', { jobId, done: Math.round(share * 100), total: 100, last: { key: step } }),
      });
    } finally {
      running.delete(jobId);
    }
  },
  useBackground: (jobId: string, id: string, file: string) =>
    core.useBackground(id, file, {
      onProgress: (share) =>
        toWindow('rawi:progress', { jobId, done: Math.round(share * 100), total: 100, last: { key: 'voices' } }),
    }),
  assembleProject: (id: string, o: Partial<core.AssembleProfile> & { keys?: string[] }) => core.assembleProject(id, o),
  muxVideo: (video: string, audio: string) => core.muxVideo(video, audio, audio.replace(/\.[^.]+$/, '.dubbed.mp4')),
  importBook: (id: string, file: string) => {
    if (/\.epub$/i.test(file)) {
      const b = core.epubLines(fs.readFileSync(file));
      return { title: b.title, parsed: b.lines.length, ...core.upsertLines(id, b.lines) };
    }
    const format = /\.(md|markdown)$/i.test(file) ? 'markdown' : 'book';
    return { title: path.basename(file), ...core.importScript(id, fs.readFileSync(file, 'utf8'), { format }) };
  },

  /* Connect: local API server, MCP clients, webhooks. */
  apiStatus: () => ({
    enabled: core.getAppSettings()['api.enabled'],
    running: Boolean(apiServer),
    url: apiServer?.url ?? null,
    port: core.getAppSettings()['api.port'],
    error: apiError,
  }),
  setApiEnabled: async (on: boolean, port?: number) => {
    core.setAppSettings({ 'api.enabled': on, ...(port ? { 'api.port': port } : {}) });
    await restartApi();
    return api.apiStatus();
  },
  /** The token is shown on the Connect page so the user can paste it into a tool. */
  apiToken: () => core.apiToken(),
  rotateApiToken: () => core.rotateApiToken(),
  mcpClients: () => {
    const found = new Set(core.detectMcpClients());
    const spec = mcpSpec(false);
    return core.MCP_CLIENTS.map((c) => ({
      id: c.id,
      label: c.label,
      docsUrl: c.docsUrl,
      transports: c.transports,
      format: c.format,
      detected: found.has(c.id),
      installed: core.mcpInstalled(c.id, spec.name),
    }));
  },
  mcpSnippet: (client: string, transport: 'stdio' | 'http') =>
    core.mcpSnippet(client, mcpSpec(transport === 'http'), transport),
  installMcp: async (client: string, transport: 'stdio' | 'http') => {
    if (client === 'claude-code') return claudeCodeMcp('add', transport);
    return core.installMcp(client, mcpSpec(transport === 'http'), transport);
  },
  uninstallMcp: async (client: string) => {
    if (client === 'claude-code') return Boolean(await claudeCodeMcp('remove'));
    return core.uninstallMcp(client, 'rawi-studio');
  },
  webhookEvents: () => core.WEBHOOK_EVENTS,
  listWebhooks: () => core.listWebhooks(),
  addWebhook: (input: { url: string; events?: string[] }) => core.addWebhook(input),
  updateWebhook: (id: string, patch: { url?: string; events?: string[]; enabled?: boolean }) =>
    core.updateWebhook(id, patch),
  removeWebhook: (id: string) => core.removeWebhook(id),
  testWebhook: (id: string) => core.testWebhook(id),
  webhookDeliveries: (id: string) => core.webhookDeliveries(id),
  setTheme: (theme: 'system' | 'light' | 'dark') => {
    nativeTheme.themeSource = theme;
    core.setAppSettings({ theme });
  },

  /* App updates (updater.ts): status changes also arrive as 'rawi:update' events. */
  updateStatus: () => updater.status(),
  checkForUpdates: () => updater.check(),
  downloadUpdate: () => updater.download(),
  installUpdate: () => updater.install(),
  setUpdateSettings: (patch: Partial<Pick<core.UpdateSettings, 'auto' | 'channel'>>) => updater.setSettings(patch),

  reveal: (p: string) => shell.showItemInFolder(p),
  openFolder: (p: string) => shell.openPath(p),
  openUrl: (url: string) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
  },
};

export type Api = typeof api;

/* ------------------------------------------------------------ Claude Code (CLI) */

/** The `claude` CLI: apps started from the Dock do not get the shell's PATH, so look in the usual places too. */
function claudeCli(): string | null {
  const home = app.getPath('home');
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const dirs = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, 'AppData', 'Roaming', 'npm'),
  ];
  for (const d of dirs) for (const n of names) if (d && fs.existsSync(path.join(d, n))) return path.join(d, n);
  return null;
}

/** Claude Code is configured by its own command (`claude mcp add/remove`), not by a file we edit. */
async function claudeCodeMcp(action: 'add' | 'remove', transport: 'stdio' | 'http' = 'stdio'): Promise<string> {
  const cli = claudeCli();
  if (!cli)
    throw new Error(
      'The claude command was not found. Install Claude Code, or copy the command and run it in a terminal.',
    );
  const { execFile } = await import('node:child_process');
  const run = (args: string[]) =>
    new Promise<void>((resolve, reject) =>
      execFile(cli, args, { windowsHide: true, timeout: 30_000 }, (e, _out, err) =>
        e
          ? reject(
              new Error(
                String(err || e.message)
                  .trim()
                  .slice(0, 400),
              ),
            )
          : resolve(),
      ),
    );
  // Replace any earlier entry, so switching transport works.
  await run(['mcp', 'remove', '--scope', 'user', 'rawi-studio']).catch(() => {});
  if (action === 'remove') return 'removed';
  const spec = mcpSpec(transport === 'http');
  const args =
    transport === 'http'
      ? [
          'mcp',
          'add',
          '--transport',
          'http',
          '--scope',
          'user',
          'rawi-studio',
          spec.http.url,
          '--header',
          `Authorization: Bearer ${core.apiToken()}`,
        ]
      : [
          'mcp',
          'add',
          '--env',
          'ELECTRON_RUN_AS_NODE=1',
          '--transport',
          'stdio',
          '--scope',
          'user',
          'rawi-studio',
          '--',
          spec.stdio.command,
          ...spec.stdio.args,
        ];
  await run(args);
  return path.join(app.getPath('home'), '.claude.json');
}

/* ------------------------------------------------------------ local API server */

let apiServer: RunningServer | null = null;
let apiError: string | null = null;
const previews_ = previews;

async function restartApi() {
  if (apiServer) {
    await apiServer.close();
    apiServer = null;
  }
  apiError = null;
  if (!core.getAppSettings()['api.enabled']) return;
  try {
    const { startServer } = await import('@rawi/cli/server');
    apiServer = await startServer({});
  } catch (e) {
    apiError = e instanceof Error ? e.message : String(e);
  }
}

/**
 * How MCP clients start Rawi: this app's own binary in Node mode running the bundled MCP entry, so no
 * separate Node.js is needed; or the HTTP endpoint of the running app with the API token.
 */
/** Send to the window if it is still open: on macOS jobs keep running after it is closed. */
function toWindow(channel: string, payload: unknown) {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload);
}

function mcpSpec(http: boolean) {
  const entry = path.join(here, 'mcp-server.js');
  const port = core.getAppSettings()['api.port'];
  return {
    name: 'rawi-studio',
    stdio: { command: process.execPath, args: [entry], env: { ELECTRON_RUN_AS_NODE: '1' } },
    http: { url: `http://127.0.0.1:${port}/mcp`, ...(http ? { token: core.apiToken() } : {}) },
  };
}

ipcMain.handle('rawi', async (_e, method: keyof Api, args: unknown[]) => {
  const fn = api[method] as ((...a: unknown[]) => unknown) | undefined;
  if (!fn) throw new Error(`Unknown method ${String(method)}`);
  return core.withHistory({ source: 'ui', action: method }, () => fn(...args));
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
  nativeTheme.themeSource = core.getAppSettings().theme;
  restartApi();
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
  updater.initUpdater((s) => {
    toWindow('rawi:update', s);
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// The local API keeps serving while the app runs (on macOS, also with no window open).
app.on('before-quit', () => {
  apiServer?.close();
  apiServer = null;
  // Only the local model server this app started (one the CLI left running keeps going).
  core.stopSidecar({ ownOnly: true }).catch(() => {});
});

app.on('window-all-closed', () => {
  for (const ac of running.values()) ac.abort();
  core.closeDb();
  if (process.platform !== 'darwin') app.quit();
});
