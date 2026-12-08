import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CrowdItemInput, CrowdResults } from '../src/crowd-protocol.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-crowd-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
process.env.RAWI_CROWD_TOKEN = 'test-publish-token-0123456789abcdef';
const core = await import('../src/index.ts');

describe('crowd protocol', () => {
  const c = (origin: 'ai' | 'volunteer', up: number, down: number, createdAt = 0) => ({ origin, up, down, createdAt });

  it('picks the best score, the AI on ties, and verifies at the threshold', () => {
    expect(core.pickWinner([c('volunteer', 2, 0), c('ai', 3, 1)], 3)).toMatchObject({ verified: false });
    expect(core.pickWinner([c('volunteer', 2, 0), c('ai', 3, 1)], 2).winner?.origin).toBe('ai');
    expect(core.pickWinner([c('ai', 0, 3), c('volunteer', 3, 0)], 3)).toMatchObject({
      verified: true,
      rejectedAi: true,
    });
    expect(core.pickWinner([], 3)).toMatchObject({ winner: null, verified: false });
  });

  it('item status needs every kind present to be verified', () => {
    const k = (has: boolean, verified: boolean, rejectedAi = false) => ({ has, verified, rejectedAi });
    expect(core.itemStatus([k(true, true), k(true, true)])).toBe('verified');
    expect(core.itemStatus([k(true, true), k(false, false)])).toBe('verified');
    expect(core.itemStatus([k(true, true), k(true, false, true)])).toBe('disputed');
    expect(core.itemStatus([k(true, false), k(true, true)])).toBe('open');
  });
});

describe('publish and pull', () => {
  const SERVER = 'https://crowd.example.org/contribute';
  const calls: { method: string; url: string; auth: string | null }[] = [];
  const stored = new Set<string>();
  let lastItems: CrowdItemInput[] = [];
  let results: CrowdResults = { protocol: 1, slug: 'app-en', approvalsNeeded: 2, items: [] };

  beforeAll(async () => {
    core.setCrowdFetch(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ method, url, auth: new Headers(init?.headers).get('Authorization') });
      if (url.endsWith('/items')) {
        lastItems = JSON.parse(String(init?.body)).items;
        const missing = lastItems
          .map((i) => i.audioSha)
          .filter((s): s is string => Boolean(s) && !stored.has(s as string));
        return Response.json({ missingAudio: [...new Set(missing)], added: lastItems.length, changed: 0, removed: 0 });
      }
      const audio = url.match(/\/audio\/([a-f0-9]{64})$/);
      if (audio) {
        stored.add(audio[1] as string);
        return Response.json({ ok: true });
      }
      if (url.endsWith('/results')) return Response.json(results);
      if (url.startsWith(`${new URL(SERVER).origin}/contribute/media/`))
        return new Response(fs.readFileSync(path.join(tmp, 'clips', 'hello.wav')), {
          headers: { 'Content-Type': 'audio/wav' },
        });
      return Response.json({ ok: true });
    });
    const ar = core.createProject({ name: 'App AR', language: 'ar' });
    const en = core.createProject({ name: 'App EN', language: 'en' });
    core.upsertLines(ar.id, [{ key: 'hello', text: 'مرحبا' }]);
    core.upsertLines(en.id, [
      { key: 'hello', text: 'Hi', character: 'Fox' },
      { key: 'empty', text: '' },
    ]);
    fs.mkdirSync(path.join(tmp, 'clips'));
    const pcm = new Int16Array(16000).map((_, i) => Math.round(Math.sin(i / 5) * 8000));
    fs.writeFileSync(path.join(tmp, 'clips', 'hello.wav'), core.pcmToWav(Buffer.from(pcm.buffer), 16000));
    await core.importAudioFolder(en.id, path.join(tmp, 'clips'));
  });

  afterAll(() => core.setCrowdFetch(null));

  it('needs a link, and validates it', () => {
    expect(() => core.setCrowdLink('App EN', { server: 'http://crowd.example.org' })).toThrow(/https/);
    expect(() => core.setCrowdLink('App EN', { server: SERVER, slug: '!' })).toThrow(/slug/);
    const link = core.setCrowdLink('App EN', {
      server: `${SERVER}/`,
      slug: 'App EN',
      sourceProject: 'App AR',
      approvals: 2,
    });
    expect(link).toMatchObject({ server: SERVER, slug: 'app-en', sourceLang: 'ar', approvals: 2 });
  });

  it('sends source text, a note and the audio once', async () => {
    const r = await core.publishCrowd('App EN');
    expect(r).toMatchObject({ sent: 1, uploaded: 1, url: `${SERVER}/p/app-en` });
    expect(r.skipped).toEqual([{ key: 'empty', reason: 'no text' }]);
    expect(lastItems[0]).toMatchObject({ key: 'hello', sourceText: 'مرحبا', text: 'Hi', note: 'Fox' });
    expect(calls.every((c) => c.auth === `Bearer ${process.env.RAWI_CROWD_TOKEN}`)).toBe(true);
    const again = await core.publishCrowd('App EN');
    expect(again.uploaded).toBe(0);
  });

  it('pulls a winning recording once, lists the text fix, and applies it', async () => {
    const cand = (o: Partial<CrowdResults['items'][number]['text']['candidates'][number]>) => ({
      id: 'x',
      kind: 'text' as const,
      origin: 'volunteer' as const,
      text: null,
      audioUrl: null,
      by: null,
      up: 0,
      down: 0,
      createdAt: 1,
      ...o,
    });
    const fix = cand({ id: 't2', text: 'Hello', by: 'Mona', up: 3 });
    const rec = cand({ id: 'r1', kind: 'audio', audioUrl: `${SERVER}/media/rec/r1.webm`, by: 'Mona', up: 2 });
    results = {
      ...results,
      items: [
        {
          key: 'hello',
          status: 'verified',
          text: {
            winner: fix,
            verified: true,
            candidates: [cand({ id: 't1', origin: 'ai', text: 'Hi', down: 2, reasons: { meaning: 2 } }), fix],
          },
          audio: { winner: rec, verified: true, candidates: [rec] },
          comments: [{ by: 'Mona', body: 'Hi is too casual here', createdAt: 1 }],
        },
      ],
    };
    const first = await core.pullCrowd('App EN', { approveVerified: true });
    expect(first.imported).toBe(1);
    expect(first.approved).toBe(0); // the crowd prefers another text, so nothing is approved yet
    expect((await core.pullCrowd('App EN')).imported).toBe(0);
    const line = core.crowdStatus('App EN').lines[0];
    expect(line?.textFix).toMatchObject({ text: 'Hello', by: 'Mona', verified: true });
    expect(line?.audioFix?.takeId).toBeTruthy();
    expect(line?.aiIssues.text).toEqual({ meaning: 2 });
    expect(line?.comments[0]?.body).toBe('Hi is too casual here');
    const take = core.getTake(line?.audioFix?.takeId as string);
    expect(take).toMatchObject({ provider: 'crowd', source: 'crowd', voice: 'Mona' });
    expect(core.applyCrowdText('App EN', 'hello')).toMatchObject({ text: 'Hello', status: 'draft' });

    // Republishing sends the recording by candidate id instead of uploading it.
    core.approveTake(take.id);
    await core.publishCrowd('App EN');
    expect(lastItems[0]).toMatchObject({ audioSha: null, audioFromCandidate: 'r1', text: 'Hello' });
  });

  it('only downloads audio from the linked server', async () => {
    results.items[0] = {
      ...(results.items[0] as CrowdResults['items'][number]),
      audio: {
        winner: { ...(results.items[0]?.audio.winner as never), id: 'r9', audioUrl: 'https://evil.example/x.webm' },
        verified: false,
        candidates: [],
      },
    };
    await expect(core.pullCrowd('App EN')).rejects.toThrow(/Unexpected audio address/);
  });
});
