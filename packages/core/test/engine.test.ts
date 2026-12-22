import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-test-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('../src/index.ts');

function tone(seconds: number): Buffer {
  const rate = 24000;
  const pcm = Buffer.alloc(rate * seconds * 2);
  for (let i = 0; i < rate * seconds; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 10) * 8000), i * 2);
  return core.pcmToWav(pcm, rate);
}

describe('engine', () => {
  let pid = '';
  beforeAll(() => {
    pid = core.createProject({ name: 'Test' }).id;
  });
  afterAll(() => {
    core.closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('imports CSV, JSON i18n and text', () => {
    expect(core.importScript(pid, 'key,text\nhello,مرحبا\nbye,مع السلامة').added).toBe(2);
    expect(core.importScript(pid, JSON.stringify({ home: { title: 'العنوان' } })).added).toBe(1);
    expect(core.importScript(pid, 'greet: أهلا\n[Narrator] كان يا ما كان').added).toBe(2);
    expect(core.getLines(pid, { keys: ['home.title'] })[0]?.text).toBe('العنوان');
    expect(core.getLines(pid).find((l) => l.character === 'Narrator')).toBeTruthy();
  });

  it('treats "[Character] text" at the start as text, not JSON', () => {
    const lines = core.parseScript('[Rabbit] أنا جائع\n[Fox] هيا نلعب');
    expect(lines.map((l) => l.character)).toEqual(['Rabbit', 'Fox']);
    expect(core.parseScript('subtitle.srt content', 'auto', {}, 'a.srt')).toEqual([]);
  });

  it('applies the lexicon on whole words only', () => {
    core.addLexiconEntry({ projectId: pid, word: 'مرحبا', replacement: 'مَرْحَبًا' });
    expect(core.applyLexicon('مرحبا يا مرحباكم', pid)).toBe('مَرْحَبًا يا مرحباكم');
  });

  it('estimates characters', () => {
    const e = core.estimate(pid, { keys: ['hello'] });
    expect(e.toGenerate).toBe(1);
    expect(e.chars).toBe('مَرْحَبًا'.length);
  });

  it('imports audio, approves, resets on text change and exports with a js manifest', async () => {
    const src = path.join(tmp, 'clips');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'hello.wav'), tone(1));
    fs.writeFileSync(path.join(src, 'extra.wav'), tone(1));
    const r = await core.importAudioFolder(pid, src);
    expect(r).toMatchObject({ imported: 2, newLines: 1 });
    expect(core.getLines(pid, { keys: ['hello'] })[0]?.status).toBe('approved');

    const out = path.join(tmp, 'out');
    core.updateProject(pid, {
      export: { dir: out, manifest: 'js-global', manifestGlobal: 'TEST_VOICES', only: 'approved' },
    });
    const ex = await core.exportProject(pid);
    expect(ex.written.map((w) => w.key).sort()).toEqual(['extra', 'hello']);
    expect(fs.readFileSync(path.join(out, 'voices.js'), 'utf8')).toContain('window.TEST_VOICES = ["extra","hello"]');
    expect(fs.statSync(path.join(out, 'hello.mp3')).size).toBeGreaterThan(1000);

    // Game-engine preset: Ogg Vorbis files with a .ogg extension and a JSON manifest.
    const godot = path.join(tmp, 'godot');
    core.updateProject(pid, { export: { ...core.EXPORT_PRESETS.godot, dir: godot, manifestPath: '' } });
    await core.exportProject(pid);
    const ogg = fs.readFileSync(path.join(godot, 'hello.ogg'));
    expect(ogg.subarray(0, 4).toString('latin1')).toBe('OggS');
    expect(ogg.includes(Buffer.from('vorbis'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(godot, 'manifest.json'), 'utf8')).clips).toHaveLength(2);

    core.upsertLines(pid, [{ key: 'hello', text: 'مرحبا بكم' }]);
    expect(core.getLines(pid, { keys: ['hello'] })[0]).toMatchObject({ status: 'draft', approvedTakeId: null });
  });

  it('enforces the MCP per-call limit', async () => {
    core.setAppSettings({ 'mcp.maxCharsPerCall': 3 });
    await expect(core.generate(pid, { source: 'mcp' })).rejects.toThrow(/MCP limit/);
  });

  it('rotates to the next key when one is out of quota or invalid', async () => {
    const calls: string[] = [];
    const broken = new Map<string, core.ProviderError>([
      ['k1', new core.ProviderError('429 quota', 429, true, { retryAfterMs: 3_600_000 })],
    ]);
    core.registerProvider({
      id: 'fake',
      label: 'Fake',
      capabilities: ['tts'],
      defaultModel: 'm1',
      defaultVoice: 'v',
      listModels: async () => [],
      listVoices: async () => [],
      async synthesize(key, req) {
        calls.push(`${key}/${req.model}`);
        const err = broken.get(key);
        if (err) throw err;
        return { audio: tone(1), mime: 'audio/wav', ext: 'wav', model: req.model, chars: req.text.length };
      },
    });
    const k1 = core.addKey('fake', 'k1', 'first');
    const k2 = core.addKey('fake', 'k2', 'second');
    expect(() => core.addKey('fake', 'k2')).toThrow(/already/);
    expect(core.listKeys('fake').map((k) => k.label)).toEqual(['first', 'second']);

    const q = core.createProject({ name: 'Keys' }).id;
    core.updateProject(q, { voicing: { provider: 'fake', model: 'm1', voice: 'v' } });
    core.upsertLines(q, [
      { key: 'a', text: 'واحد' },
      { key: 'b', text: 'اثنان' },
    ]);
    core.setAppSettings({ concurrency: 1 });
    const r1 = await core.generate(q, { keys: ['a'] });
    expect(r1.results[0]?.error).toBeUndefined();
    expect(calls).toEqual(['k1/m1', 'k2/m1']);
    const st = core.keyStatus('fake');
    expect(st.find((k) => k.id === k1.id)?.resting[0]?.model).toBe('m1');
    expect(st.find((k) => k.id === k2.id)?.charsToday).toBe('واحد'.length);

    // k1 is resting now, so the next line goes straight to k2.
    calls.length = 0;
    await core.generate(q, { keys: ['b'] });
    expect(calls).toEqual(['k2/m1']);

    // An invalid key rests for every model; with nothing left the error says so.
    broken.set('k2', new core.ProviderError('401 bad key', 401, false, { auth: true }));
    core.upsertLines(q, [{ key: 'c', text: 'ثلاثة' }]);
    const r3 = await core.generate(q, { keys: ['c'] });
    expect(r3.results[0]?.error).toMatch(/401 bad key/);
    const r4 = await core.generate(q, { keys: ['c'] });
    expect(r4.results[0]?.error).toMatch(/keys are resting/);

    // Moving and disabling change the order and the set of keys tried.
    core.moveKey(k2.id, -1);
    expect(core.listKeys('fake')[0]?.id).toBe(k2.id);
    core.updateKey(k2.id, { enabled: false });
    core.removeKey(k1.id);
    await expect(core.generate(q, { keys: ['c'] })).resolves.toMatchObject({
      results: [{ error: expect.stringMatching(/No API key/) }],
    });
  });

  it('stops at once: during a request that hangs and while waiting for a rate limit', async () => {
    let mode: 'hang' | 'quota' = 'hang';
    let called = () => {};
    let seen: AbortSignal | undefined;
    core.registerProvider({
      id: 'slow',
      label: 'Slow',
      capabilities: ['tts'],
      defaultModel: 'm1',
      defaultVoice: 'v',
      listModels: async () => [],
      listVoices: async () => [],
      synthesize(_key, req) {
        seen = req.signal;
        setTimeout(called, 20);
        if (mode === 'hang') return new Promise(() => {}); // ignores the signal
        return Promise.reject(new core.ProviderError('429', 429, true, { retryAfterMs: 60_000 }));
      },
    });
    core.addKey('slow', 's1');
    const q = core.createProject({ name: 'Stop' }).id;
    core.updateProject(q, { voicing: { provider: 'slow', model: 'm1', voice: 'v' } });
    core.upsertLines(q, [
      { key: 'a', text: 'واحد' },
      { key: 'b', text: 'اثنان' },
    ]);
    const before = core.getLines(q).map((l) => l.status);
    for (mode of ['hang', 'quota'] as const) {
      const ac = new AbortController();
      called = () => ac.abort();
      const r = await core.generate(q, { signal: ac.signal });
      expect(r.results).toEqual([]);
      expect(seen?.aborted).toBe(true);
      expect(core.getLines(q).map((l) => l.status)).toEqual(before);
      // Stopping a request says nothing about the key; only the real 429 rests it.
      expect(core.keyStatus('slow')[0]?.resting.length).toBe(mode === 'hang' ? 0 : 1);
    }
  });
});
