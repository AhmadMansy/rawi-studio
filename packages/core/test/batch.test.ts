import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-batch-test-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('../src/index.ts');
const { openDb } = await import('../src/db.ts');
const { longPost } = await import('../src/providers/long-post.ts');

const RATE = 24000;

/** Speech-like sound: a wobbling tone, or silence with a little noise. */
function sound(parts: { speech?: number; pause?: number }[]): Int16Array {
  const out: number[] = [];
  let seed = 7;
  const noise = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647 - 0.5) * 20;
  };
  for (const p of parts) {
    const n = Math.round((p.speech ?? p.pause ?? 0) * RATE);
    for (let i = 0; i < n; i++)
      out.push(p.speech ? Math.sin(i / 9) * 9000 * (0.6 + 0.4 * Math.sin(i / 1500)) + noise() : noise());
  }
  return Int16Array.from(out);
}
const wav = (pcm: Int16Array) => core.pcmToWav(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), RATE);
const letters = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '').length;
/** Reads lines aloud: 12 letters a second, 0.3 s at a full stop inside a line, `gap` between lines. */
function read(text: string, gap = 1.2) {
  const parts: { speech?: number; pause?: number }[] = [{ pause: 0.2 }];
  for (const [i, line] of text.split(/\n<long pause>\n|\n\n/).entries()) {
    if (i) parts.push({ pause: gap });
    for (const [j, s] of line.split('. ').filter(Boolean).entries()) {
      if (j) parts.push({ pause: 0.3 });
      parts.push({ speech: letters(s) / 12 });
    }
  }
  return sound([...parts, { pause: 0.4 }]);
}

const calls: { text: string; tier?: string }[] = [];
let gap = 1.2;
let refuse: ((text: string, tier?: string) => Error | null) | null = null;
core.registerProvider({
  id: 'perreq',
  label: 'Per request',
  capabilities: ['tts'],
  defaultModel: 'm',
  defaultVoice: 'v',
  needsKey: false,
  billing: {
    unit: 'tokens',
    requestQuota: true,
    audioTokensPerSecond: 25,
    flex: () => true,
    price: (_m, tier) => (tier === 'flex' ? { input: 0.5, output: 10 } : { input: 1, output: 20 }),
    lineBreak: () => ({ text: '\n<long pause>\n' }),
  },
  listModels: async () => [],
  listVoices: async () => [],
  async synthesize(_k, req) {
    calls.push({ text: req.text, tier: req.tier });
    const e = refuse?.(req.text, req.tier);
    if (e) throw e;
    return {
      audio: wav(read(req.text, gap)),
      mime: 'audio/wav',
      ext: 'wav',
      model: req.model,
      chars: req.text.length,
      tokens: { input: 100, output: 1000 },
      tier: req.tier ?? 'standard',
    };
  },
});

const LINES = [
  'Welcome to the forest',
  'Start',
  'Find the three golden keys. Then open the old door',
  'Well done',
  'Try again in a moment',
];
let n = 0;
function project(texts = LINES, provider = 'perreq') {
  const id = core.createProject({ name: `Batch ${++n}` }).id;
  core.updateProject(id, { voicing: { provider, model: 'm', voice: 'v', style: '' } });
  core.upsertLines(
    id,
    texts.map((text, i) => ({ key: `l${i}`, text })),
  );
  return id;
}

afterAll(() => {
  core.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  vi.unstubAllGlobals();
  calls.length = 0;
  gap = 1.2;
  refuse = null;
  openDb().exec('DELETE FROM key_health');
  core.setAppSettings({ ...core.DEFAULT_APP_SETTINGS, concurrency: 1 });
});

describe('cutting shared audio', () => {
  it('finds the pauses between lines, not the ones inside them', () => {
    const cuts = core.cutAtPauses(read(LINES.join('\n\n')), RATE, LINES);
    expect(cuts).toHaveLength(5);
    LINES.forEach((l, i) => {
      const [a, b] = (cuts as [number, number][])[i] as [number, number];
      const inner = l.includes('. ') ? 0.3 : 0;
      // Speech plus the silence kept around it (80 ms before, 180 ms after).
      expect((b - a) / RATE, l).toBeCloseTo(letters(l) / 12 + inner + 0.26, 1);
    });
  });

  it('refuses when a line was skipped or two ran together', () => {
    expect(core.cutAtPauses(read(LINES.filter((_, i) => i !== 2).join('\n\n')), RATE, LINES)).toBeNull();
    const joined =
      'Welcome to the forest Find the three golden keys\n\nWell done my friend. Try again in a moment please';
    expect(
      core.cutAtPauses(read(joined), RATE, [
        'Welcome to the forest',
        'Find the three golden keys',
        'Well done my friend. Try again in a moment please',
      ]),
    ).toBeNull();
    expect(core.cutAtPauses(sound([{ pause: 2 }]), RATE, ['a', 'b'])).toBeNull();
  });

  it('cuts at word times when the provider gives them', () => {
    const t = (word: string, start: number, end: number) => ({ word, start, end });
    const r = core.cutAtWords(
      [t('مَرْحَبًا،', 0.1, 0.5), t('بكم', 0.6, 1), t('ابدأ', 1.5, 2), t('الآن', 2.1, 2.6)],
      1000,
      3000,
      ['مرحبا بكم', 'ابدأ الآن'],
    );
    expect(r?.cuts).toEqual([
      [20, 1180],
      [1420, 2780],
    ]);
    expect(r?.timings[1]?.[0]).toEqual({ word: 'ابدأ', start: 0.08, end: 0.58 });
    expect(core.cutAtWords([t('مرحبا', 0, 1)], 1000, 1000, ['مرحبا', 'ابدأ'])).toBeNull();
  });
});

describe('several lines in one request', () => {
  it('sends one request for lines with the same voice and keeps one take per line', async () => {
    const id = project();
    const est = core.estimate(id);
    expect(est).toMatchObject({ toGenerate: 5, requests: 1 });
    expect(est.cost).toBeGreaterThan(0);
    const { results } = await core.generate(id);
    expect(calls).toHaveLength(1);
    expect(results.map((r) => [r.key, r.sharedBy, r.error])).toEqual(LINES.map((_, i) => [`l${i}`, 5, undefined]));
    for (const [i, l] of core.getLines(id).entries()) {
      expect(l.status).toBe('generated');
      const [t] = core.listTakes(l.id);
      expect(t).toMatchObject({ textUsed: LINES[i], mime: 'audio/wav', chars: LINES[i]?.length });
      expect(t?.settings.batch).toMatchObject({ index: i, size: 5 });
      expect(Math.abs(((await core.durationMs(t?.file as string)) ?? 0) - (t?.durationMs ?? 0))).toBeLessThan(20);
    }
    // The same takes a request per line would have made: nothing to pay again.
    expect(core.estimate(id)).toMatchObject({ toGenerate: 0, cached: 5, requests: 0, cost: 0 });
    const u = core.usageReport(1).byProject.find((p) => p.projectId === id);
    expect(u).toMatchObject({ requests: 1, requestsSaved: 4, cost: 0.0201 });
  });

  it('groups by voice, respects the limits and leaves other providers alone', () => {
    const id = project(Array.from({ length: 23 }, (_, i) => `Line number ${i}`));
    expect(core.estimate(id).batches.map((b) => b.length)).toEqual([10, 10, 3]);
    core.updateProject(id, { cast: { Fox: { voice: 'fox' } } });
    core.upsertLines(id, [
      { key: 'l1', text: 'Line number 1', character: 'Fox' },
      { key: 'l3', text: 'Line number 3', character: 'Fox' },
    ]);
    expect(core.estimate(id).batches.map((b) => b.length)).toEqual([10, 2, 10, 1]);
    expect(core.estimate(id, { batch: 'off' }).requests).toBe(23);
    core.setAppSettings({ 'batch.maxChars': 30 });
    expect(core.estimate(id, { keys: ['l4', 'l5', 'l6'] }).batches.map((b) => b.length)).toEqual([2, 1]);

    // By the character, more requests cost the same: one line each, unless the user says it charges per request.
    const el = project(LINES, 'elevenlabs');
    expect(core.estimate(el)).toMatchObject({ requests: 5, cost: null });
    core.setAppSettings({ 'pricing.perRequest': { elevenlabs: 0.01 }, 'batch.maxChars': 1200 });
    expect(core.estimate(el)).toMatchObject({ requests: 1, cost: 0.01 });
  });

  it('goes line by line when the audio cannot be cut, and stops trying after two', async () => {
    gap = 0.05;
    const id = project(Array.from({ length: 12 }, (_, i) => `This is line ${i}`));
    core.setAppSettings({ 'batch.maxLines': 3 });
    const { results } = await core.generate(id);
    expect(results.filter((r) => r.takeId && !r.sharedBy)).toHaveLength(12);
    expect(calls.filter((c) => c.text.includes('<long pause>'))).toHaveLength(2);
    expect(calls).toHaveLength(14);
  });

  it('lets one refused line fail alone, but does not repeat a spent quota line by line', async () => {
    refuse = (t) => (t.includes('Well done') ? new core.ProviderError('blocked', 400) : null);
    const r = await core.generate(project());
    expect(r.results.filter((x) => x.error).map((x) => x.key)).toEqual(['l3']);
    calls.length = 0;
    refuse = () => new core.ProviderError('daily quota', 429, true, { retryAfterMs: 3_600_000 });
    const q = await core.generate(project());
    expect(q.results.every((x) => x.error)).toBe(true);
    expect(calls).toHaveLength(1);
  });
});

describe('cost', () => {
  it('uses the cheap tier when asked, and the normal one when it is not available', async () => {
    const id = project(['Hello there']);
    const normal = core.estimate(id).cost as number;
    expect(core.estimate(id, { economy: true }).cost).toBeCloseTo(normal / 2, 5);
    await core.generate(id, { economy: true });
    expect(calls).toMatchObject([{ tier: 'flex' }]);
    refuse = (_t, tier) => (tier === 'flex' ? new core.ProviderError('flex not available', 400) : null);
    const r = await core.generate(id, { economy: true, force: true });
    expect(r.results[0]?.error).toBeUndefined();
    expect(calls.map((c) => c.tier)).toEqual(['flex', 'flex', undefined]);
    const rows = openDb().prepare('SELECT tier, cost FROM usage WHERE project_id = ? ORDER BY id').all(id);
    expect(rows.map((x) => ({ ...x }))).toEqual([
      { tier: 'flex', cost: 0.01005 },
      { tier: 'standard', cost: 0.0201 },
    ]);
  });

  it('stops agents at the monthly budget, not the user', async () => {
    const id = project(['One more line']);
    core.setAppSettings({ 'budget.monthlyUsd': 0.0001 });
    await expect(core.generate(id, { source: 'mcp' })).rejects.toThrow(/monthly budget/);
    expect((await core.generate(id, { source: 'ui' })).results[0]?.error).toBeUndefined();
  });

  it('knows Gemini prices by date and counts its day in Pacific time', () => {
    const g = core.provider('gemini').billing;
    const price = (d: string) => g?.price?.('gemini-3.8-flash-tts', 'standard', new Date(d))?.output;
    expect([price('2026-12-31T12:00:00Z'), price('2027-01-01T12:00:00Z')]).toEqual([9, 18]);
    expect(g?.price?.('gemini-3.8-flash-tts', 'flex', new Date('2026-12-01'))?.output).toBe(4.5);
    const start = core.dayStart('America/Los_Angeles', new Date('2026-12-25T05:30:00Z'));
    expect(new Date(start).toISOString()).toBe('2026-12-24T08:00:00.000Z');
    expect(core.billingOf('gemini')).toMatchObject({ unit: 'tokens', requestQuota: true });
  });

  it('reads tokens and tier from Gemini', async () => {
    const seen: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      seen.push(JSON.parse(String(init.body)));
      return Response.json({
        steps: [{ content: [{ type: 'audio', data: wav(sound([{ speech: 0.5 }])).toString('base64') }] }],
        usage: { total_input_tokens: 12, total_output_tokens: 13 },
        service_tier: 'standard',
      });
    });
    const r = await core
      .provider('gemini')
      .synthesize('k', { text: 'hi', model: 'gemini-3.8-flash-tts', voice: 'Leda' });
    expect(r).toMatchObject({ tokens: { input: 12, output: 13 }, tier: 'standard' });
    expect(seen[0]).not.toHaveProperty('service_tier');
  });

  it('long requests return status, headers and body, and can be aborted', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/hang') return;
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => res.writeHead(503, { 'retry-after': '7' }).end(`got ${body}`));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const r = await longPost(url, { 'X-A': 'b' }, 'مرحبا', AbortSignal.timeout(5000));
    expect([r.status, r.headers.get('retry-after'), await r.text()]).toEqual([503, '7', 'got مرحبا']);
    const ac = new AbortController();
    const p = longPost(`${url}/hang`, {}, '', ac.signal);
    setTimeout(() => ac.abort(), 50);
    await expect(p).rejects.toThrow();
    server.closeAllConnections();
    server.close();
  });
});
