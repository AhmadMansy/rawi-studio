import fs from 'node:fs';
import http from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as core from '@rawi/core';
import { createMcpServer } from './mcp.ts';
import { openApi } from './openapi.ts';

/*
 * Local HTTP API, so any tool on this computer can drive Rawi Studio: scripts, game-engine editor
 * plugins, n8n / Zapier / Make (through a tunnel the user sets up), CI jobs, other apps.
 *
 *   GET  /.well-known/rawi-studio      discovery (no token)
 *   GET  /openapi.json                  OpenAPI 3.1 description (no token)
 *   POST /v1/audio/speech               OpenAI-compatible text-to-speech, with Rawi's key rotation
 *   GET  /v1/models, /v1/audio/voices   OpenAI-style listings
 *   /v1/projects/…, /v1/takes/…         REST over projects, lines, takes, export, assemble, translate…
 *   /v1/webhooks                        webhooks (add, list, test, remove)
 *   POST|GET|DELETE /mcp                MCP over Streamable HTTP (stateless)
 *
 * Security: listens on 127.0.0.1 only; every route except discovery needs the token
 * (Authorization: Bearer <token>, or x-api-key); the Host header must be localhost (DNS rebinding);
 * browsers are refused unless their Origin is in Settings → api.allowedOrigins. Requests from the API
 * use source "api" with their own per-call and per-day limits; MCP over HTTP uses the MCP limits.
 * Projects turned off for agents (Project tab) are invisible here too.
 */

export interface ServerOptions {
  port?: number;
  host?: string;
  /** Called for each request (method, path, status, ms). Never receives the token. */
  log?: (line: string) => void;
}

export interface RunningServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_JSON = 10 * 1024 * 1024;
const MAX_AUDIO = 100 * 1024 * 1024;

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, `Body larger than ${Math.round(limit / 1024 / 1024)} MB.`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function json(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const b = await readBody(req, MAX_JSON);
  if (!b.length) return {};
  try {
    const v = JSON.parse(b.toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'Body must be a JSON object.');
  }
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  const data = Buffer.from(JSON.stringify(body, null, 2));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length });
  res.end(data);
}

function sendFile(res: http.ServerResponse, file: string, mime: string) {
  const stat = fs.statSync(file);
  res.writeHead(200, { 'Content-Type': mime, 'Content-Length': stat.size });
  fs.createReadStream(file).pipe(res);
}

/** A project agents and the API may see (the per-project switch in the app). */
function shared(name: string): core.Project {
  let p: core.Project;
  try {
    p = core.getProject(decodeURIComponent(name));
  } catch {
    throw new HttpError(404, `No project "${decodeURIComponent(name)}".`);
  }
  if (!p.mcpEnabled)
    throw new HttpError(403, `Project "${p.name}" is not shared with agents and the API (Project tab).`);
  return p;
}

const list = (v: string | null) =>
  v
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

/* --------------------------------------------------- OpenAI-compatible speech */

const FORMATS: Record<string, { ext: string; mime: string; format?: core.AudioFormat }> = {
  mp3: { ext: 'mp3', mime: 'audio/mpeg', format: 'mp3' },
  opus: { ext: 'ogg', mime: 'audio/ogg', format: 'ogg' },
  aac: { ext: 'm4a', mime: 'audio/mp4', format: 'm4a' },
  wav: { ext: 'wav', mime: 'audio/wav', format: 'wav' },
  flac: { ext: 'flac', mime: 'audio/flac' },
  pcm: { ext: 'pcm', mime: 'audio/pcm' },
};

/**
 * OpenAI's request names a model and a voice. Rawi reads them as:
 *  voice: a voice-library name (full voicing), or "provider:voiceId"
 *  model: "provider/model", a provider id, or anything else (ignored → the voice's own model)
 */
export function voicingFor(model: unknown, voice: unknown): core.Voicing {
  const v = String(voice ?? '').trim();
  const m = String(model ?? '').trim();
  if (!v) throw new HttpError(400, 'Give a voice: a voice-library name or "provider:voiceId".');
  const preset = core.listPresets().find((p) => p.name.toLowerCase() === v.toLowerCase() || p.id === v);
  let out: core.Voicing;
  if (preset) out = { ...preset.voicing };
  else {
    const i = v.indexOf(':');
    if (i < 1) throw new HttpError(400, `Unknown voice "${v}". Use a voice-library name or "provider:voiceId".`);
    const prov = v.slice(0, i);
    try {
      out = { provider: prov, model: core.provider(prov).defaultModel, voice: v.slice(i + 1) };
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  }
  if (m.includes('/')) {
    const [prov, ...rest] = m.split('/');
    if (prov === out.provider) out.model = rest.join('/');
  }
  return out;
}

async function speech(body: Record<string, unknown>): Promise<{ file: string; mime: string; tmp?: string }> {
  const text = String(body.input ?? '');
  const v = voicingFor(body.model, body.voice);
  const settings = { ...(v.settings ?? {}) };
  if (typeof body.speed === 'number') settings.speed = body.speed;
  const voicing: core.Voicing = {
    ...v,
    settings,
    ...(typeof body.instructions === 'string' ? { style: body.instructions } : {}),
  };
  const r = await core.speak(voicing, text, { source: 'api' });
  const want = FORMATS[String(body.response_format ?? 'mp3')];
  if (!want) throw new HttpError(400, `response_format must be one of ${Object.keys(FORMATS).join(', ')}.`);
  if (r.file.endsWith(`.${want.ext}`)) return { file: r.file, mime: want.mime };
  const tmp = `${r.file}.${process.pid}.${Date.now()}.${want.ext}`;
  if (want.format) await core.processAudio(r.file, tmp, { format: want.format, mono: true });
  else if (want.ext === 'pcm') {
    const pcm = await core.decodePcm(r.file, 24000);
    fs.writeFileSync(tmp, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  } else await core.convertAudio(r.file, tmp);
  return { file: tmp, mime: want.mime, tmp };
}

/* ------------------------------------------------------------------- routes */

type Handler = (ctx: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  params: string[];
}) => Promise<unknown> | unknown;

const routes: [string, RegExp, Handler][] = [];
const route = (method: string, pattern: string, h: Handler) =>
  routes.push([method, new RegExp(`^${pattern.replace(/:\w+/g, '([^/]+)')}$`), h]);

route('GET', '/v1/providers', () =>
  core.PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    hasKey: core.hasKey(p.id),
    capabilities: p.capabilities,
    defaultModel: p.defaultModel,
    defaultVoice: p.defaultVoice,
    local: Boolean(p.local || p.about?.local),
  })),
);
route('GET', '/v1/providers/:id/voices', async ({ params, url }) => {
  const prov = core.provider(params[0] as string);
  return prov.listVoices(core.getKey(prov.id) ?? '', url.searchParams.get('search') ?? undefined);
});
route('GET', '/v1/providers/:id/models', async ({ params }) => {
  const prov = core.provider(params[0] as string);
  return prov.listModels(core.getKey(prov.id) ?? '');
});
route('GET', '/v1/models', async () => ({
  object: 'list',
  data: core.PROVIDERS.filter((p) => core.hasKey(p.id)).map((p) => ({
    id: `${p.id}/${p.defaultModel}`,
    object: 'model',
    owned_by: p.id,
    created: 0,
  })),
}));
route('GET', '/v1/audio/voices', () => ({
  voices: core
    .listPresets()
    .map((p) => ({ id: p.name, provider: p.voicing.provider, model: p.voicing.model, tags: p.tags })),
  hint: 'Use a voice-library name, or "provider:voiceId" (see /v1/providers/{id}/voices).',
}));
route('GET', '/v1/library', () => core.listPresets());

// Voice lab (same rules as the MCP voice_lab tool): design is paid, cloning needs the speaker's consent.
route('GET', '/v1/voicelab/providers', () => core.voiceLabProviders());
route('POST', '/v1/voicelab/design', async ({ req }) => {
  const b = await json(req);
  const previews = await core.designVoice(
    String(b.provider ?? ''),
    {
      description: String(b.description ?? ''),
      text: typeof b.text === 'string' ? b.text : undefined,
      language: typeof b.language === 'string' ? b.language : undefined,
    },
    'api',
  );
  return previews.map(({ previewId, mime, durationMs }) => ({ previewId, mime, durationMs }));
});
route('GET', '/v1/voicelab/previews/:id/audio', ({ params, res }) => {
  const p = core.designPreviewFile(decodeURIComponent(params[0] as string));
  sendFile(res, p.file, p.mime);
  return undefined;
});
route('POST', '/v1/voicelab/save', async ({ req }) => {
  const b = await json(req);
  if (!b.previewId || !b.name) throw new HttpError(400, 'Give previewId and name.');
  return core.saveDesignedVoice(String(b.provider ?? ''), {
    previewId: String(b.previewId),
    name: String(b.name),
    description: String(b.description ?? ''),
  });
});
route('POST', '/v1/voicelab/clone', async ({ req }) => {
  const b = await json(req);
  if (b.consent !== true) throw new HttpError(400, "Cloning needs the speaker's consent (consent: true).");
  return core.cloneVoice(
    String(b.provider ?? ''),
    {
      name: String(b.name ?? ''),
      description: typeof b.description === 'string' ? b.description : undefined,
      files: Array.isArray(b.files) ? b.files.map(String) : [],
      language: typeof b.language === 'string' ? b.language : undefined,
      transcript: typeof b.transcript === 'string' ? b.transcript : undefined,
      consent: true,
      consentBy: typeof b.consentBy === 'string' ? b.consentBy : undefined,
    },
    'api',
  );
});

route('GET', '/v1/projects', () => core.listProjects().filter((p) => p.mcpEnabled));
route('POST', '/v1/projects', async ({ req }) => {
  const b = await json(req);
  return core.createProject({
    name: String(b.name ?? ''),
    language: typeof b.language === 'string' ? b.language : undefined,
    settings: b.settings as Partial<core.ProjectSettings> | undefined,
  });
});
route('GET', '/v1/projects/:p', ({ params }) => shared(params[0] as string));
route('PATCH', '/v1/projects/:p', async ({ req, params }) => {
  const p = shared(params[0] as string);
  const b = (await json(req)) as core.ProjectPatch;
  delete b.mcpEnabled; // only the app can share or unshare a project
  return core.updateProject(p.id, b);
});
route('GET', '/v1/projects/:p/lines', ({ params, url }) => {
  const q = url.searchParams;
  return core.getLines(shared(params[0] as string).id, {
    keys: list(q.get('keys')),
    status: list(q.get('status')) as core.LineStatus[] | undefined,
    kind: list(q.get('kind')) as core.LineKind[] | undefined,
    search: q.get('search') ?? undefined,
    limit: Math.min(Number(q.get('limit') ?? 500), 5000),
    offset: Number(q.get('offset') ?? 0),
  });
});
route('POST', '/v1/projects/:p/lines', async ({ req, params }) => {
  const b = await json(req);
  if (!Array.isArray(b.lines)) throw new HttpError(400, 'Give { "lines": [ { "key", "text", … } ] }.');
  return core.upsertLines(shared(params[0] as string).id, b.lines as core.LineInput[]);
});
route('DELETE', '/v1/projects/:p/lines', async ({ req, params }) => {
  const b = await json(req);
  if (!Array.isArray(b.keys)) throw new HttpError(400, 'Give { "keys": [...] }.');
  return { deleted: core.deleteLines(shared(params[0] as string).id, b.keys as string[]) };
});
route('POST', '/v1/projects/:p/import', async ({ req, params }) => {
  const b = await json(req);
  return core.importScript(shared(params[0] as string).id, String(b.content ?? ''), {
    format: b.format as core.ImportFormat | undefined,
    mapping: b.mapping as core.FieldMapping | undefined,
  });
});
route('POST', '/v1/projects/:p/estimate', async ({ req, params }) => {
  const e = core.estimate(shared(params[0] as string).id, (await json(req)) as core.SelectOptions);
  return {
    toGenerate: e.toGenerate,
    cached: e.cached,
    chars: e.chars,
    requests: e.requests,
    cost: e.cost,
    byProvider: e.byProvider,
  };
});
route('POST', '/v1/projects/:p/generate', async ({ req, params }) => {
  const b = (await json(req)) as core.SelectOptions & { autoApprove?: boolean };
  const r = await core.generate(shared(params[0] as string).id, { ...b, source: 'api' });
  return {
    chars: r.estimate.chars,
    requests: r.estimate.requests,
    cost: r.estimate.cost,
    generated: r.results.filter((x) => x.takeId && !x.cached).length,
    reused: r.results.filter((x) => x.cached).length,
    failed: r.results.filter((x) => x.error).length,
    results: r.results,
  };
});
route('GET', '/v1/projects/:p/lines/:key/takes', ({ params }) => {
  const line = core.getLines(shared(params[0] as string).id, { keys: [decodeURIComponent(params[1] as string)] })[0];
  if (!line) throw new HttpError(404, 'No such line.');
  return core
    .listTakes(line.id)
    .map((t) => ({ ...t, approved: t.id === line.approvedTakeId, audio: `/v1/takes/${t.id}/audio` }));
});
route('POST', '/v1/projects/:p/lines/:key/takes', async ({ req, params, url }) => {
  const line = core.getLines(shared(params[0] as string).id, { keys: [decodeURIComponent(params[1] as string)] })[0];
  if (!line) throw new HttpError(404, 'No such line.');
  const type =
    String(req.headers['content-type'] ?? '')
      .split(';')[0]
      ?.trim() ?? '';
  const ext = {
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/ogg': 'ogg',
    'audio/webm': 'webm',
    'audio/mp4': 'm4a',
    'audio/flac': 'flac',
  }[type];
  if (!ext)
    throw new HttpError(
      415,
      'Send the audio as the body with Content-Type audio/mpeg, audio/wav, audio/ogg, audio/webm, audio/mp4 or audio/flac.',
    );
  const data = await readBody(req, MAX_AUDIO);
  return core.addAudioTake(line.id, data, {
    ext,
    source: 'api',
    provider: 'imported',
    approve: url.searchParams.get('approve') === 'true',
  });
});
route('GET', '/v1/takes/:id/audio', ({ params, res }) => {
  const t = core.getTake(params[0] as string);
  shared(core.getLine(t.lineId).projectId);
  sendFile(res, t.file, t.mime);
  return undefined;
});
route('POST', '/v1/takes/:id/approve', ({ params }) => {
  const t = core.getTake(params[0] as string);
  shared(core.getLine(t.lineId).projectId);
  return core.approveTake(t.id);
});
route('POST', '/v1/takes/:id/splice', async ({ req, params }) => {
  const t = core.getTake(params[0] as string);
  shared(core.getLine(t.lineId).projectId);
  const b = (await json(req)) as Omit<core.SpliceRequest, 'baseTakeId' | 'source'>;
  return core.spliceTakes({ ...b, baseTakeId: t.id, source: 'api' });
});
route('POST', '/v1/projects/:p/export', async ({ req, params }) => {
  const b = (await json(req)) as Partial<core.ExportProfile> & { keys?: string[]; preset?: core.ExportPresetId };
  const { preset, ...rest } = b;
  const r = await core.exportProject(shared(params[0] as string).id, {
    ...(preset ? core.EXPORT_PRESETS[preset] : {}),
    ...rest,
  });
  return { dir: r.dir, written: r.written.length, skipped: r.skipped, manifest: r.manifest };
});
route('POST', '/v1/projects/:p/assemble', async ({ req, params }) =>
  core.assembleProject(shared(params[0] as string).id, {
    ...((await json(req)) as Partial<core.AssembleProfile>),
    source: 'api',
  }),
);
route('POST', '/v1/projects/:p/translate', async ({ req, params }) => {
  const b = (await json(req)) as unknown as core.TranslateOptions;
  const r = await core.translateProject(shared(params[0] as string).id, { ...b, source: 'api' });
  return { project: r.project, translated: r.translated, copied: r.copied, failed: r.failed };
});
route('POST', '/v1/projects/:p/check', async ({ req, params }) => {
  const b = (await json(req)) as Omit<core.CheckOptions, 'source'>;
  return core.checkTakes(shared(params[0] as string).id, { ...b, source: 'api' });
});
const sharedTake = (id: string) => {
  const t = core.getTake(id);
  shared(core.getLine(t.lineId).projectId);
  return t;
};
// Models on this computer: free, nothing is uploaded. Terms are accepted by a person, in the app or the CLI.
route('GET', '/v1/local-models', () => core.audioModels());
route('POST', '/v1/projects/:p/best', async ({ req, params }) => {
  const { keys, approve } = (await json(req)) as { keys?: string[]; approve?: boolean };
  return core.rankTakes(shared(params[0] as string).id, { keys, approve: approve === true });
});
route('POST', '/v1/projects/:p/search', async ({ req, params }) => {
  const { query, limit } = (await json(req)) as { query?: string; limit?: number };
  const id = shared(params[0] as string).id;
  return query ? core.searchLines(id, query, { limit }) : core.similarLines(id, { limit });
});
route('POST', '/v1/projects/:p/sounds/suggest', async ({ req, params }) => {
  const { keys, music } = (await json(req)) as { keys?: string[]; music?: boolean };
  return core.suggestSounds(shared(params[0] as string).id, { keys, music, source: 'api' });
});
route('POST', '/v1/projects/:p/sounds', async ({ req, params }) => {
  const { ideas } = (await json(req)) as { ideas?: core.SoundIdea[] };
  if (!Array.isArray(ideas) || !ideas.every((i) => i && typeof i.key === 'string' && typeof i.prompt === 'string'))
    throw new HttpError(400, 'Give ideas: a list as /sounds/suggest returns it.');
  return core.addSounds(shared(params[0] as string).id, ideas);
});
route('POST', '/v1/sounds/search', async ({ req }) => {
  const { query, limit } = (await json(req)) as { query?: string; limit?: number };
  return core.searchSounds(query ?? '', { limit, shared: true, source: 'api' });
});
route('POST', '/v1/takes/:id/clean', async ({ req, params }) => {
  const { strength, approve } = (await json(req)) as { strength?: number; approve?: boolean };
  return core.denoiseTake(sharedTake(params[0] as string).id, { strength, approve, source: 'api' });
});
route('POST', '/v1/takes/:id/convert', async ({ req, params }) => {
  const b = (await json(req)) as { voice?: string; voiceTakeId?: string; consent?: boolean; approve?: boolean };
  const t = sharedTake(params[0] as string);
  if (b.voiceTakeId) sharedTake(b.voiceTakeId);
  return core.convertVoice({
    lineId: t.lineId,
    takeId: t.id,
    voice: b.voice,
    voiceTakeId: b.voiceTakeId,
    consent: b.consent === true,
    approve: b.approve,
    source: 'api',
  });
});
route('POST', '/v1/takes/:id/recitation', ({ params }) => core.checkRecitation(sharedTake(params[0] as string).id));
route('POST', '/v1/takes/:id/dialect', ({ params }) => core.guessDialect(sharedTake(params[0] as string).id));
route('GET', '/v1/projects/:p/review', ({ params, url }) =>
  core.reviewQueue(
    shared(params[0] as string).id,
    (url.searchParams.get('filter') ?? undefined) as 'all' | 'flagged' | 'unchecked' | undefined,
  ),
);
// Version history: revisions, undo and redo, checkpoints.
route('GET', '/v1/projects/:p/history', ({ params, url }) => {
  const q = url.searchParams;
  return core.listRevisions(shared(params[0] as string).id, {
    limit: Number(q.get('limit') ?? 50),
    key: q.get('key') ?? undefined,
    before: q.get('before') ? Number(q.get('before')) : undefined,
  });
});
route('GET', '/v1/projects/:p/history/:rev', ({ params }) =>
  core.revisionChanges(shared(params[0] as string).id, params[1] as string),
);
route('POST', '/v1/projects/:p/undo', async ({ req, params }) => {
  const id = shared(params[0] as string).id;
  const { rev } = await json(req);
  return (rev ? core.undoRevision(id, String(rev)) : core.undoLast(id)) ?? { changed: 0, conflicts: [] };
});
route(
  'POST',
  '/v1/projects/:p/redo',
  ({ params }) => core.redoLast(shared(params[0] as string).id) ?? { changed: 0, conflicts: [] },
);
route('GET', '/v1/projects/:p/checkpoints', ({ params }) => core.listCheckpoints(shared(params[0] as string).id));
route('POST', '/v1/projects/:p/checkpoints', async ({ req, params }) =>
  core.createCheckpoint(shared(params[0] as string).id, String((await json(req)).name ?? '')),
);
route('GET', '/v1/projects/:p/checkpoints/:c', ({ params }) => {
  const id = shared(params[0] as string).id;
  const c = core.getCheckpoint(id, decodeURIComponent(params[1] as string));
  return {
    ...c,
    keys: core.changedKeysSince(id, c.historyId),
    changes: core.changesSince(id, c.historyId),
  };
});
route('POST', '/v1/projects/:p/checkpoints/:c/restore', ({ params }) =>
  core.restoreCheckpoint(shared(params[0] as string).id, decodeURIComponent(params[1] as string)),
);
route('POST', '/v1/projects/:p/replace', async ({ req, params }) => {
  const { apply, ...b } = await json(req);
  const o = b as unknown as core.ReplaceOptions;
  if (typeof o.find !== 'string' || typeof o.replace !== 'string') throw new HttpError(400, 'Give find and replace.');
  const id = shared(params[0] as string).id;
  return { applied: apply === true, ...(apply === true ? core.replaceInLines(id, o) : core.planReplace(id, o)) };
});
route('GET', '/v1/usage', () => ({
  today: core.usageToday(),
  apiToday: core.usageToday('api'),
  mcpToday: core.usageToday('mcp'),
  last30Days: core.usageSummary(30),
  report: core.usageReport(30, { shared: true }),
}));
route('GET', '/v1/webhooks', () => ({ events: core.WEBHOOK_EVENTS, webhooks: core.listWebhooks() }));
route('POST', '/v1/webhooks', async ({ req }) => {
  const b = await json(req);
  return core.addWebhook({
    url: String(b.url ?? ''),
    events: b.events as string[] | undefined,
    secret: b.secret as string | null | undefined,
  });
});
route('PATCH', '/v1/webhooks/:id', async ({ req, params }) =>
  core.updateWebhook(params[0] as string, (await json(req)) as { url?: string; events?: string[]; enabled?: boolean }),
);
route('DELETE', '/v1/webhooks/:id', ({ params }) => {
  core.removeWebhook(params[0] as string);
  return { deleted: true };
});
route('POST', '/v1/webhooks/:id/test', ({ params }) => core.testWebhook(params[0] as string));
route('GET', '/v1/webhooks/:id/deliveries', ({ params }) => core.webhookDeliveries(params[0] as string));

/* ------------------------------------------------------------------- server */

const isLocalHost = (host: string | undefined, port: number) =>
  !!host && [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host.toLowerCase());

export function startServer(o: ServerOptions = {}): Promise<RunningServer> {
  const s = core.getAppSettings();
  let port = o.port ?? s['api.port'];
  const host = o.host ?? '127.0.0.1';
  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? '/', `http://${host}:${port}`);
    const origin = req.headers.origin;
    const allowed = core.getAppSettings()['api.allowedOrigins'];
    try {
      if (!isLocalHost(req.headers.host, port)) throw new HttpError(421, 'Use http://127.0.0.1 or http://localhost.');
      if (origin) {
        if (!allowed.includes(origin))
          throw new HttpError(403, `Origin ${origin} is not allowed (Settings → Connect → allowed origins).`);
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type, X-Api-Key, Mcp-Session-Id, Mcp-Protocol-Version',
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
        if (req.method === 'OPTIONS') {
          res.writeHead(204).end();
          return;
        }
      }
      // Open endpoints: discovery only.
      if (req.method === 'GET' && url.pathname === '/.well-known/rawi-studio')
        return send(res, 200, {
          name: 'Rawi Studio',
          version: '0.2.0',
          api: `http://${host}:${port}/v1`,
          openapi: `http://${host}:${port}/openapi.json`,
          mcp: `http://${host}:${port}/mcp`,
          openaiCompatible: `http://${host}:${port}/v1/audio/speech`,
          auth: 'Authorization: Bearer <token> (Rawi Studio → Settings → Connect)',
        });
      if (req.method === 'GET' && url.pathname === '/openapi.json')
        return send(res, 200, openApi(`http://${host}:${port}`));
      if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });

      const auth = String(req.headers.authorization ?? '');
      const token = auth.toLowerCase().startsWith('bearer ')
        ? auth.slice(7).trim()
        : String(req.headers['x-api-key'] ?? '');
      if (!core.checkApiToken(token)) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="rawi-studio"');
        throw new HttpError(401, 'Missing or wrong token. Copy it from Rawi Studio → Settings → Connect.');
      }

      if (url.pathname === '/mcp' || url.pathname === '/mcp/') {
        // Stateless: a fresh server and transport per request.
        const mcp = createMcpServer();
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on('close', () => {
          transport.close();
          mcp.close();
        });
        await mcp.connect(transport);
        const body =
          req.method === 'POST' ? JSON.parse((await readBody(req, MAX_JSON)).toString('utf8') || 'null') : undefined;
        await transport.handleRequest(req, res, body);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/audio/speech') {
        const r = await speech(await json(req));
        sendFile(res, r.file, r.mime);
        if (r.tmp) res.on('close', () => fs.rmSync(r.tmp as string, { force: true }));
        return;
      }

      for (const [method, re, h] of routes) {
        if (req.method !== method) continue;
        const m = url.pathname.match(re);
        if (!m) continue;
        const out = await core.withHistory({ source: 'api', action: 'api' }, async () =>
          h({ req, res, url, params: m.slice(1) }),
        );
        if (!res.headersSent) send(res, 200, out ?? { ok: true });
        return;
      }
      throw new HttpError(404, `No route ${req.method} ${url.pathname}. See /openapi.json.`);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e instanceof core.ProviderError && e.status >= 400 ? 502 : 400;
      const message = e instanceof Error ? e.message : String(e);
      if (!res.headersSent)
        send(res, status, {
          error: { message, type: status === 401 ? 'auth' : status >= 500 ? 'upstream' : 'request' },
        });
      else res.end();
    } finally {
      o.log?.(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const actual = (server.address() as { port: number }).port;
      port = actual;
      resolve({
        url: `http://${host}:${actual}`,
        port: actual,
        close: () =>
          new Promise<void>((r) => {
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
  });
}

export const MCP_HTTP_PATH = '/mcp';
