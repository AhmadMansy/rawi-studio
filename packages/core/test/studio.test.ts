import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/* New studio features: line kinds, cues, recorded takes, webhooks, translation, assembly, books, voice lab. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-studio-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('../src/index.ts');

function tone(seconds: number, rate = 24000): Buffer {
  const n = Math.round(rate * seconds);
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 10) * 8000), i * 2);
  return core.pcmToWav(pcm, rate);
}

const calls: { kind: string; text: string; model: string }[] = [];
const fake: core.Provider = {
  id: 'fakelab',
  label: 'Fake Lab',
  capabilities: ['tts', 'voices', 'soundEffects', 'music', 'voiceDesign', 'voiceClone'],
  defaultModel: 'fake-tts',
  defaultVoice: 'v1',
  needsKey: false,
  about: { sfxModel: 'fake-sfx', musicModel: 'fake-music' },
  listModels: async () => [],
  listVoices: async () => [{ id: 'v1', name: 'One' }],
  async synthesize(_k, req) {
    calls.push({ kind: 'speech', text: req.text, model: req.model });
    return { audio: tone(0.6), mime: 'audio/wav', ext: 'wav', model: req.model, chars: req.text.length };
  },
  async soundEffect(_k, req) {
    calls.push({ kind: 'sfx', text: req.prompt, model: req.model ?? '' });
    return {
      audio: tone(req.durationSeconds ?? 0.4),
      mime: 'audio/wav',
      ext: 'wav',
      model: req.model ?? '',
      chars: req.prompt.length,
    };
  },
  async music(_k, req) {
    calls.push({ kind: 'music', text: req.prompt, model: req.model ?? '' });
    return { audio: tone(1), mime: 'audio/wav', ext: 'wav', model: req.model ?? '', chars: req.prompt.length };
  },
  async designVoice(_k, req) {
    return [
      { previewId: 'p1', audio: tone(0.3), mime: 'audio/wav', ext: 'wav' },
      { previewId: 'p2', audio: tone(0.3), mime: 'audio/wav', ext: 'wav', durationMs: 300 },
    ].slice(0, req.description ? 2 : 0);
  },
  async saveDesignedVoice(_k, i) {
    return { id: `designed-${i.previewId}`, name: i.name };
  },
  async cloneVoice(_k, r) {
    return { id: `clone-${r.files.length}`, name: r.name };
  },
};

describe('studio features', () => {
  let pid = '';
  beforeAll(() => {
    core.registerProvider(fake);
    pid = core.createProject({
      name: 'Studio',
      settings: {
        voicing: { provider: 'fakelab', model: 'fake-tts', voice: 'v1' },
        sfx: { provider: 'fakelab' },
        music: { provider: 'fakelab' },
      },
    }).id;
  });
  afterAll(() => {
    core.closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('reads cue times from SRT and WebVTT', () => {
    const srt = core.parseScript(
      '1\n00:00:01,000 --> 00:00:02,500\nHello <i>there</i>\n\n2\n00:00:03,000 --> 00:00:04,000\nBye',
    );
    expect(srt).toMatchObject([
      { key: 'cue_001', text: 'Hello there', startMs: 1000, endMs: 2500 },
      { key: 'cue_002', text: 'Bye', startMs: 3000, endMs: 4000 },
    ]);
    const vtt = core.parseScript(
      'WEBVTT\n\n00:01.000 --> 00:02.000\n<v Fox>Run!\n\nintro\n00:00:05.500 --> 00:00:07.000\nAgain',
    );
    expect(vtt).toMatchObject([
      { key: 'cue_001', text: 'Run!', character: 'Fox', startMs: 1000, endMs: 2000 },
      { key: 'cue_002', text: 'Again', startMs: 5500, endMs: 7000 },
    ]);
    expect(core.parseTimecode('1:02:03.5')).toBe(3_723_500);
    expect(core.parseTimecode('250')).toBe(250);
  });

  it('reads kinds, sections and cues from CSV and markdown', () => {
    const csv = core.parseScript(
      'key,text,type,start,chapter\ndoor,a door creaks,sfx,00:00:01.000,Intro\nhi,Hello,,,Intro',
    );
    expect(csv[0]).toMatchObject({ key: 'door', kind: 'sfx', startMs: 1000, section: 'Intro' });
    expect(csv[1]?.kind).toBeUndefined();
    const md = core.parseScript('# Chapter One\nOnce upon a time.\n[SFX] thunder rolls\n# Two\nThe end.', 'markdown');
    expect(md.map((l) => l.section)).toEqual(['Chapter One', 'Chapter One', 'Chapter One', 'Two', 'Two']);
    expect(md[2]).toMatchObject({ kind: 'sfx', text: 'thunder rolls' });
    expect(md[2]?.character).toBeUndefined();
  });

  it('splits long prose for narration', () => {
    const long = `${'This is a sentence. '.repeat(80)}\n\nShort paragraph.`;
    const lines = core.parseScript(long, 'book');
    expect(lines.every((l) => l.text.length <= 1200)).toBe(true);
    expect(lines.at(-1)?.text).toBe('Short paragraph.');
    expect(lines[0]?.key).toBe('ch01_p001');
    expect(core.splitSentences('جملة أولى. جملة ثانية؟ وثالثة!', 12)).toEqual(['جملة أولى.', 'جملة ثانية؟', 'وثالثة!']);
  });

  it('generates sound effects and music with the project generator, and caches them', async () => {
    core.upsertLines(pid, [
      { key: 'hello', text: 'Hello there' },
      { key: 'door', text: 'a wooden door creaks', kind: 'sfx', voiceOverride: { settings: { durationSeconds: 0.5 } } },
      { key: 'theme', text: 'calm piano', kind: 'music' },
    ]);
    const r = await core.generate(pid);
    expect(r.results.filter((x) => x.error)).toEqual([]);
    expect(calls).toEqual([
      { kind: 'speech', text: 'Hello there', model: 'fake-tts' },
      { kind: 'sfx', text: 'a wooden door creaks', model: 'fake-sfx' },
      { kind: 'music', text: 'calm piano', model: 'fake-music' },
    ]);
    const again = await core.generate(pid);
    expect(again.results.every((x) => x.cached)).toBe(true);
    // Changing the kind changes what is made: back to draft, and not served from the speech cache.
    core.upsertLines(pid, [{ key: 'theme', text: 'calm piano', kind: 'sfx' }]);
    expect(core.getLines(pid, { keys: ['theme'] })[0]?.status).toBe('draft');
    expect(core.estimate(pid, { keys: ['theme'] }).toGenerate).toBe(1);
    expect(
      core
        .getLines(pid, { kind: ['sfx'] })
        .map((l) => l.key)
        .sort(),
    ).toEqual(['door', 'theme']);
  });

  it('says clearly when a provider cannot make sound effects', async () => {
    core.updateProject(pid, { sfx: { provider: 'gemini' } });
    const r = await core.generate(pid, { keys: ['door'], force: true });
    expect(r.results[0]?.error).toMatch(/cannot make sound effects/);
    core.updateProject(pid, { sfx: { provider: 'fakelab' } });
  });

  it('keeps recordings as takes (WAV) and can approve them', async () => {
    const line = core.getLines(pid, { keys: ['hello'] })[0] as core.Line;
    const t = await core.addAudioTake(line.id, tone(0.5), { ext: 'wav', approve: true });
    expect(t.provider).toBe('recorded');
    expect(t.durationMs).toBeGreaterThan(400);
    expect(core.getLine(line.id).approvedTakeId).toBe(t.id);
    expect(core.takeAudio(t.id).data.subarray(0, 4).toString()).toBe('RIFF');
  });

  it('caps agent and API generation and respects the project switch', async () => {
    core.setAppSettings({ 'api.maxCharsPerCall': 5 });
    await expect(
      core.speak({ provider: 'fakelab', model: 'm', voice: 'v1' }, 'too long text', { source: 'api' }),
    ).rejects.toThrow(/limit per call/);
    const ok = await core.speak({ provider: 'fakelab', model: 'm', voice: 'v1' }, 'hi', { source: 'api' });
    expect(ok.cached).toBe(false);
    expect((await core.speak({ provider: 'fakelab', model: 'm', voice: 'v1' }, 'hi', { source: 'api' })).cached).toBe(
      true,
    );
    core.updateProject(pid, { mcpEnabled: false });
    expect(() => core.guardRemote(core.getProject(pid), 'api', 1)).toThrow(/not shared/);
    expect(() => core.guardRemote(core.getProject(pid), 'ui', 1e9)).not.toThrow();
    core.updateProject(pid, { mcpEnabled: true });
    core.setAppSettings({ 'api.maxCharsPerCall': 6000 });
  });

  it('delivers signed webhooks and logs failures', async () => {
    const got: { headers: http.IncomingHttpHeaders; body: string }[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        got.push({ headers: req.headers, body });
        res.statusCode = req.url === '/fail' ? 400 : 204;
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      const { webhook, secret } = core.addWebhook({ url: `http://127.0.0.1:${port}/ok`, events: ['take.approved'] });
      expect(secret).toBeTruthy();
      expect(() => core.addWebhook({ url: 'ftp://x' })).toThrow(/http/);
      expect(() => core.addWebhook({ url: 'http://x', events: ['nope'] })).toThrow(/Unknown event/);
      const fail = core.addWebhook({ url: `http://127.0.0.1:${port}/fail`, secret: null }).webhook;

      const take = core.takesForProject(pid)[0] as core.Take;
      core.approveTake(take.id);
      await core.flushWebhooks(5000);
      const ok = got.find((g) => g.headers['x-rawi-event'] === 'take.approved' && g.body.includes(take.id));
      expect(ok).toBeTruthy();
      const ts = ok?.headers['x-rawi-timestamp'] as string;
      expect(ok?.headers['x-rawi-signature']).toBe(core.signWebhook(secret as string, ts, ok?.body as string));
      expect(JSON.parse(ok?.body as string).data.key).toBeTruthy();
      // The catch-all hook got it too, unsigned; a 400 is logged and not retried.
      const logged = core.webhookDeliveries(fail.id)[0];
      expect(logged).toMatchObject({ event: 'take.approved', status: 400, attempts: 1 });
      expect(core.listWebhooks().find((w) => w.id === webhook.id)?.last?.status).toBe(204);
      const ping = await core.testWebhook(webhook.id);
      expect(ping.status).toBe(204);
      core.removeWebhook(webhook.id);
      core.removeWebhook(fail.id);
      expect(core.listWebhooks()).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('translates into a paired project with the same keys, copying sound prompts', async () => {
    core.registerTranslationEngine({
      id: 'echo',
      label: 'Echo',
      keyProvider: 'fakelab',
      models: [{ id: 'e', label: 'e' }],
      defaultModel: 'e',
      async translate(_k, _m, items, o) {
        return Object.fromEntries(items.map((i) => [i.key, `[${o.to}] ${i.text}`]));
      },
    });
    const r = await core.translateProject(pid, { language: 'fr', engine: 'echo' });
    expect(r.project.name).toBe('Studio (fr)');
    expect(r.project.language).toBe('fr');
    expect(r.project.settings.translatedFrom?.projectId).toBe(pid);
    const lines = core.getLines(r.project.id);
    expect(lines.find((l) => l.key === 'hello')?.text).toBe('[fr] Hello there');
    expect(lines.find((l) => l.key === 'door')).toMatchObject({ kind: 'sfx', text: 'a wooden door creaks' });
    expect(r.translated).toBe(1);
    expect(r.copied).toBe(2);
    const again = await core.translateProject(pid, { language: 'fr', engine: 'echo', onlyMissing: true });
    expect(again.translated + again.unchanged).toBe(0);
    await expect(core.translateProject(pid, { language: 'ar', engine: 'echo' })).rejects.toThrow(/already/);
  });

  it('assembles a sequence with chapters and a timeline at cue times', async () => {
    const book = core.createProject({
      name: 'Book',
      settings: {
        voicing: { provider: 'fakelab', model: 'fake-tts', voice: 'v1' },
        export: { dir: path.join(tmp, 'out') } as core.ExportProfile,
      },
    }).id;
    core.upsertLines(book, [
      { key: 'a', text: 'One', section: 'Ch 1' },
      { key: 'b', text: 'Two', section: 'Ch 1' },
      { key: 'c', text: 'Three', section: 'Ch 2' },
      { key: 'd', text: 'Not voiced', section: 'Ch 2' },
    ]);
    await core.generate(book, { keys: ['a', 'b', 'c'] });
    const seq = await core.assembleProject(book, { format: 'm4a', gapMs: 200, sectionGapMs: 1000 });
    expect(seq.clips).toBe(3);
    expect(seq.skipped).toEqual([{ key: 'd', reason: 'no take' }]);
    expect(seq.chapters.map((c) => c.title)).toEqual(['Ch 1', 'Ch 2']);
    // 3 × 600 ms + 200 ms gap + 1000 ms section gap = 3000 ms.
    expect(Math.abs((seq.durationMs ?? 0) - 3000)).toBeLessThan(150);
    expect(seq.chapters[1]?.startMs).toBeGreaterThan(2300);
    expect(fs.existsSync(seq.chaptersFile as string)).toBe(true);

    core.upsertLines(book, [
      { key: 'a', text: 'One', startMs: 2000, endMs: 2300 },
      { key: 'b', text: 'Two', startMs: 500, endMs: 1500 },
    ]);
    const tl = await core.assembleProject(book, {
      mode: 'timeline',
      format: 'wav',
      maxTempo: 1.2,
      out: path.join(tmp, 'out', 'tl.wav'),
    });
    expect(tl.clips).toBe(2);
    expect(tl.skipped.map((s) => s.key).sort()).toEqual(['c', 'd']);
    // "a" is 600 ms in a 300 ms cue: sped up to 1.2× (500 ms) and still too long → warned.
    expect(tl.warnings.join(' ')).toMatch(/^a: /);
    expect(Math.abs((tl.durationMs ?? 0) - 2500)).toBeLessThan(150);
  });

  it('previews sounds once and raises qa.completed', async () => {
    const before = calls.length;
    const a = await core.previewSound('sfx', { provider: 'fakelab', model: '', voice: '' }, 'thunder');
    const b = await core.previewSound('sfx', { provider: 'fakelab', model: '', voice: '' }, 'thunder');
    expect(a.cached).toBe(false);
    expect(b).toMatchObject({ cached: true, file: a.file });
    expect(calls.slice(before)).toEqual([{ kind: 'sfx', text: 'thunder', model: 'fake-sfx' }]);

    const got: string[] = [];
    const server = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        got.push(String(req.headers['x-rawi-event']));
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const hook = core.addWebhook({
      url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`,
      events: ['qa.completed', 'generation.completed'],
    });
    try {
      await core.checkTakes(pid, { keys: ['hello'] });
      await core.generate(pid, { keys: ['hello'] });
      await core.flushWebhooks(5000);
      expect(got.sort()).toEqual(['generation.completed', 'qa.completed']);
    } finally {
      core.removeWebhook(hook.webhook.id);
      server.close();
    }
  });

  it('groups transcript words into timed lines', () => {
    const w = (word: string, start: number, end: number) => ({ word, start, end });
    const segs = core.segmentWords([
      w('Hello', 0, 0.4),
      w('there.', 0.5, 0.9),
      w('How', 2, 2.2),
      w('are', 2.3, 2.5),
      w('you?', 2.6, 3),
    ]);
    expect(segs).toEqual([
      { text: 'Hello there.', startMs: 0, endMs: 900 },
      { text: 'How are you?', startMs: 2000, endMs: 3000 },
    ]);
  });

  it('reads an EPUB into chapters and narration lines', () => {
    const files: Record<string, string> = {
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>',
      'OEBPS/book.opf':
        '<package><metadata><dc:title>Tales &amp; More</dc:title></metadata><manifest><item id="c1" href="ch1.xhtml"/><item id="c2" href="ch%202.xhtml"/><item id="css" href="s.css"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
      'OEBPS/ch1.xhtml':
        '<html><body><h1>The Fox</h1><p>Once &#8220;upon&#8221; a time.</p><p>The fox ran<sup>1</sup>.</p></body></html>',
      'OEBPS/ch 2.xhtml':
        '<html><body><h2>The Rabbit</h2><p>The rabbit slept for a very long time indeed.</p></body></html>',
    };
    const book = core.parseEpub(zip(files));
    expect(book.title).toBe('Tales & More');
    expect(book.chapters).toEqual([
      { title: 'The Fox', text: 'Once “upon” a time.\n\nThe fox ran.' },
      { title: 'The Rabbit', text: 'The rabbit slept for a very long time indeed.' },
    ]);
    const { lines } = core.epubLines(zip(files));
    expect(lines.map((l) => [l.key, l.section])).toEqual([
      ['ch01_p001', 'The Fox'],
      ['ch01_p002', 'The Fox'],
      ['ch01_p003', 'The Fox'],
      ['ch02_p001', 'The Rabbit'],
      ['ch02_p002', 'The Rabbit'],
    ]);
    expect(() => core.parseEpub(Buffer.from('nope'))).toThrow(/zip/);
  });

  it('designs and clones voices into the library, and insists on consent', async () => {
    const previews = await core.designVoice('fakelab', { description: 'A warm grandmother telling a bedtime story' });
    expect(previews.map((p) => p.previewId)).toEqual(['p1', 'p2']);
    expect(fs.existsSync(previews[0]?.file as string)).toBe(true);
    await expect(core.designVoice('fakelab', { description: 'short' })).rejects.toThrow(/Describe/);
    const v = await core.saveDesignedVoice('fakelab', { previewId: 'p2', name: 'Grandma', description: 'warm' });
    expect(v.id).toBe('designed-p2');
    const sample = path.join(tmp, 'me.wav');
    fs.writeFileSync(sample, tone(1));
    await expect(core.cloneVoice('fakelab', { name: 'Me', files: [sample], consent: false })).rejects.toThrow(
      /consent/,
    );
    const c = await core.cloneVoice('fakelab', { name: 'Me', files: [sample], consent: true, consentBy: 'Ahmed' });
    expect(c.id).toBe('clone-1');
    const lib = core.listPresets({ provider: 'fakelab' });
    expect(lib.map((p) => p.name).sort()).toEqual(['Grandma', 'Me']);
    expect(lib.find((p) => p.name === 'Me')?.notes).toMatch(/consent \(confirmed by Ahmed\)/);
    expect(core.voiceLabProviders().find((p) => p.id === 'fakelab')).toMatchObject({
      design: true,
      clone: true,
      sfx: true,
      music: true,
    });
    await expect(core.cloneVoice('gemini', { name: 'x', files: [sample], consent: true })).rejects.toThrow(
      /cannot clone/,
    );
  });
});

/** Minimal zip writer (stored + deflated entries) for the EPUB test. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const deflate = name !== 'mimetype';
    const data = deflate ? zlib.deflateRawSync(raw) : raw;
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(deflate ? 8 : 0, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
