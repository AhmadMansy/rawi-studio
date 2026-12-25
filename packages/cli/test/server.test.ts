import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-server-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('@rawi/core');
const { startServer } = await import('../src/server.ts');

function tone(seconds: number): Buffer {
  const rate = 24000;
  const pcm = Buffer.alloc(rate * seconds * 2);
  for (let i = 0; i < rate * seconds; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 9) * 7000), i * 2);
  return core.pcmToWav(pcm, rate);
}

const spoken: string[] = [];
core.registerProvider({
  id: 'fakeapi',
  label: 'Fake',
  capabilities: ['tts', 'voices'],
  defaultModel: 'fm',
  defaultVoice: 'v1',
  needsKey: false,
  listModels: async () => [{ id: 'fm', label: 'fm' }],
  listVoices: async () => [{ id: 'v1', name: 'One' }],
  async synthesize(_k, req) {
    spoken.push(`${req.model}|${req.voice}|${req.text}|${req.style ?? ''}`);
    return { audio: tone(0.3), mime: 'audio/wav', ext: 'wav', model: req.model, chars: req.text.length };
  },
});

let cloned = 0;
core.registerProvider({
  id: 'fakelab',
  label: 'Fake lab',
  capabilities: ['tts', 'voices', 'voiceDesign', 'voiceClone'],
  defaultModel: 'lm',
  defaultVoice: 'x',
  needsKey: false,
  listModels: async () => [{ id: 'lm', label: 'lm' }],
  listVoices: async () => [],
  async synthesize(_k, req) {
    return { audio: tone(0.2), mime: 'audio/wav', ext: 'wav', model: req.model, chars: req.text.length };
  },
  async designVoice() {
    return [{ previewId: 'cand-1', audio: tone(0.2), mime: 'audio/wav', ext: 'wav', durationMs: 200 }];
  },
  async saveDesignedVoice(_k, input) {
    return { id: `designed-${input.previewId}`, name: input.name };
  },
  async cloneVoice(_k, req) {
    cloned++;
    return { id: 'cloned-1', name: req.name };
  },
});

describe('local HTTP API', () => {
  let base = '';
  let token = '';
  let close: () => Promise<void> = async () => {};
  const call = (p: string, init: RequestInit = {}, auth = true) =>
    fetch(`${base}${p}`, {
      ...init,
      headers: {
        ...(auth ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });

  beforeAll(async () => {
    const s = await startServer({ port: 0 });
    base = s.url;
    close = s.close;
    token = core.apiToken();
    core.createProject({ name: 'Api', settings: { voicing: { provider: 'fakeapi', model: 'fm', voice: 'v1' } } });
    core.createProject({ name: 'Private' });
    core.updateProject('Private', { mcpEnabled: false });
    core.savePreset({ name: 'Narrator', voicing: { provider: 'fakeapi', model: 'fm', voice: 'v1', style: 'calm' } });
  });
  afterAll(async () => {
    await close();
    core.closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('serves discovery and OpenAPI without a token, and nothing else', async () => {
    const d = await (await call('/.well-known/rawi-studio', {}, false)).json();
    expect(d.mcp).toMatch(/\/mcp$/);
    const spec = await (await call('/openapi.json', {}, false)).json();
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/v1/audio/speech']).toBeTruthy();
    const r = await call('/v1/projects', {}, false);
    expect(r.status).toBe(401);
    expect((await call('/v1/projects', { headers: { Authorization: 'Bearer nope' } }, false)).status).toBe(401);
    // x-api-key works too
    expect((await call('/v1/projects', { headers: { 'x-api-key': token } }, false)).status).toBe(200);
  });

  it('versions edits per caller, with undo, checkpoints and replace', async () => {
    const id = core.createProject({ name: 'Versions' }).id;
    const post = (p: string, b: unknown = {}) =>
      call(`/v1/projects/Versions${p}`, { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json());
    await post('/lines', { lines: [{ key: 'a', text: 'The red fox' }] });
    await post('/checkpoints', { name: 'first' });
    expect(await post('/replace', { find: 'red', replace: 'blue' })).toMatchObject({ applied: false, count: 1 });
    expect(core.getLines(id)[0]?.text).toBe('The red fox');
    await post('/replace', { find: 'red', replace: 'blue', apply: true });
    const revs = await (await call('/v1/projects/Versions/history')).json();
    expect(revs[0]).toMatchObject({ source: 'api', edited: 1, keys: ['a'] });
    const c = await (await call('/v1/projects/Versions/checkpoints/first')).json();
    expect(c).toMatchObject({ keys: ['a'], changedSince: 1 });
    await post('/undo');
    expect(core.getLines(id)[0]?.text).toBe('The red fox');
    await post('/redo');
    expect(core.getLines(id)[0]?.text).toBe('The blue fox');
    await post('/checkpoints/first/restore');
    expect(core.getLines(id)[0]?.text).toBe('The red fox');
    expect((await call('/v1/projects/Private/history')).status).toBe(403);
    core.recordUsage({ provider: 'fakeapi', chars: 5, source: 'ui', projectId: core.getProject('Private').id });
    expect(await (await call('/v1/usage')).text()).not.toContain('Private');
    core.deleteProject(id);
  });

  it('refuses foreign hosts and browser origins that are not allowed', async () => {
    const http = await import('node:http');
    const status = await new Promise<number>((resolve) => {
      const u = new URL(base);
      http
        .request({ host: u.hostname, port: u.port, path: '/health', headers: { Host: 'evil.example:80' } }, (res) =>
          resolve(res.statusCode ?? 0),
        )
        .end();
    });
    expect(status).toBe(421);
    expect((await call('/v1/projects', { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    core.setAppSettings({ 'api.allowedOrigins': ['http://localhost:5173'] });
    const ok = await call('/v1/projects', { headers: { Origin: 'http://localhost:5173' } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    core.setAppSettings({ 'api.allowedOrigins': [] });
  });

  it('runs the project workflow over REST, hiding unshared projects', async () => {
    const projects = await (await call('/v1/projects')).json();
    expect(projects.map((p: { name: string }) => p.name)).toEqual(['Api']);
    expect((await call('/v1/projects/Private')).status).toBe(403);
    const up = await call('/v1/projects/Api/lines', {
      method: 'POST',
      body: JSON.stringify({
        lines: [
          { key: 'hi', text: 'Hello' },
          { key: 'bye', text: 'Bye' },
        ],
      }),
    });
    expect(await up.json()).toMatchObject({ added: 2 });
    const est = await (await call('/v1/projects/Api/estimate', { method: 'POST', body: '{}' })).json();
    expect(est).toMatchObject({ toGenerate: 2, chars: 8 });
    const gen = await (
      await call('/v1/projects/Api/generate', { method: 'POST', body: JSON.stringify({ autoApprove: true }) })
    ).json();
    expect(gen).toMatchObject({ generated: 2, failed: 0 });
    const takes = await (await call('/v1/projects/Api/lines/hi/takes')).json();
    expect(takes[0].approved).toBe(true);
    const audio = await call(takes[0].audio);
    expect(audio.headers.get('content-type')).toBe('audio/wav');
    expect(
      Buffer.from(await audio.arrayBuffer())
        .subarray(0, 4)
        .toString(),
    ).toBe('RIFF');
    // Upload a recording as a take.
    const rec = await call('/v1/projects/Api/lines/bye/takes?approve=true', {
      method: 'POST',
      body: tone(0.2),
      headers: { 'Content-Type': 'audio/wav' },
    });
    expect((await rec.json()).provider).toBe('imported');
    // Only the app may share or unshare a project.
    await call('/v1/projects/Api', { method: 'PATCH', body: JSON.stringify({ mcpEnabled: false }) });
    expect(core.getProject('Api').mcpEnabled).toBe(true);
    expect(core.usageToday('api')).toBe(8);
  });

  it('enforces the API limits', async () => {
    core.setAppSettings({ 'api.maxCharsPerCall': 3 });
    const r = await call('/v1/projects/Api/generate', { method: 'POST', body: JSON.stringify({ force: true }) });
    expect(r.status).toBe(400);
    expect((await r.json()).error.message).toMatch(/limit per call/);
    core.setAppSettings({ 'api.maxCharsPerCall': 6000 });
  });

  it('speaks like OpenAI /v1/audio/speech', async () => {
    const r = await call('/v1/audio/speech', {
      method: 'POST',
      body: JSON.stringify({ model: 'tts-1', voice: 'Narrator', input: 'Good evening', response_format: 'wav' }),
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('audio/wav');
    expect(spoken.at(-1)).toBe('fm|v1|Good evening|calm');
    const mp3 = await call('/v1/audio/speech', {
      method: 'POST',
      body: JSON.stringify({ voice: 'fakeapi:v2', input: 'Again', instructions: 'whisper' }),
    });
    expect(mp3.headers.get('content-type')).toBe('audio/mpeg');
    expect(spoken.at(-1)).toBe('fm|v2|Again|whisper');
    const bad = await call('/v1/audio/speech', {
      method: 'POST',
      body: JSON.stringify({ voice: 'nobody', input: 'x' }),
    });
    expect(bad.status).toBe(400);
    const voices = await (await call('/v1/audio/voices')).json();
    expect(voices.voices[0].id).toBe('Narrator');
  });

  it('runs the voice lab, and clones only with consent', async () => {
    const provs = await (await call('/v1/voicelab/providers')).json();
    expect(provs.find((p: { id: string }) => p.id === 'fakelab')).toMatchObject({ design: true, clone: true });
    const d = await call('/v1/voicelab/design', {
      method: 'POST',
      body: JSON.stringify({ provider: 'fakelab', description: 'a warm old storyteller, slow and kind' }),
    });
    expect(d.status).toBe(200);
    const [c] = await d.json();
    expect(c.previewId).toBe('cand-1');
    expect(c.file).toBeUndefined();
    const audio = await call(`/v1/voicelab/previews/${c.previewId}/audio`);
    expect(audio.status).toBe(200);
    expect(audio.headers.get('content-type')).toBe('audio/wav');
    const kept = await call('/v1/voicelab/save', {
      method: 'POST',
      body: JSON.stringify({ provider: 'fakelab', previewId: 'cand-1', name: 'Grandpa', description: 'warm' }),
    });
    expect((await kept.json()).id).toBe('designed-cand-1');
    const sample = path.join(tmp, 'me.wav');
    fs.writeFileSync(sample, tone(0.5));
    const no = await call('/v1/voicelab/clone', {
      method: 'POST',
      body: JSON.stringify({ provider: 'fakelab', name: 'Me', files: [sample] }),
    });
    expect(no.status).toBe(400);
    expect(cloned).toBe(0);
    const yes = await call('/v1/voicelab/clone', {
      method: 'POST',
      body: JSON.stringify({
        provider: 'fakelab',
        name: 'Me',
        files: [sample],
        consent: true,
        consentBy: 'the speaker',
      }),
    });
    expect(yes.status).toBe(200);
    expect(cloned).toBe(1);
    expect(core.listPresets().some((p) => p.name === 'Me')).toBe(true);
  });

  it('speaks MCP over Streamable HTTP', async () => {
    const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
    const init = await call('/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      }),
    });
    expect(init.status).toBe(200);
    expect((await init.json()).result.serverInfo.name).toBe('rawi-studio');
    const tools = await call('/mcp', {
      method: 'POST',
      headers: { ...headers, 'Mcp-Protocol-Version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    const names = (await tools.json()).result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['generate', 'translate_project', 'assemble', 'voice_lab', 'transcribe_media', 'speak']),
    );
    expect(names).not.toContain('webhooks');
    expect((await call('/mcp', { method: 'POST', headers, body: '{}' }, false)).status).toBe(401);
  });

  it('manages webhooks', async () => {
    const add = await (
      await call('/v1/webhooks', {
        method: 'POST',
        body: JSON.stringify({ url: 'http://127.0.0.1:9/x', events: ['export.completed'] }),
      })
    ).json();
    expect(add.secret).toBeTruthy();
    const listed = await (await call('/v1/webhooks')).json();
    expect(listed.webhooks).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(add.secret);
    await call(`/v1/webhooks/${add.webhook.id}`, { method: 'DELETE' });
    expect((await (await call('/v1/webhooks')).json()).webhooks).toHaveLength(0);
  });
});
