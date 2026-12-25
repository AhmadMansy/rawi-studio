import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-local-models-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('../src/index.ts');
const { AUDIO_MODELS, modelPath } = await import('../src/models.ts');
const { FFT, normalize, dot, seededRandom } = await import('../src/dsp.ts');
const { schedule, foldLoop } = await import('../src/providers/local-sounds.ts');
const { segmentWords, speakersOfWords } = await import('../src/assemble.ts');
const { compareRecitation, groupDialects, takeScore, voiceLikeness } = await import('../src/voice-tools.ts');

function tone(seconds: number): Buffer {
  const rate = 24000;
  const pcm = Buffer.alloc(rate * seconds * 2);
  for (let i = 0; i < rate * seconds; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 9) * 7000), i * 2);
  return core.pcmToWav(pcm, rate);
}

afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  core.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('signal helpers', () => {
  it('puts the energy of a sine in its own bin and nowhere else', () => {
    const n = 400;
    const fft = new FFT(n);
    const re = Float64Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * 25 * i) / n));
    const im = new Float64Array(n);
    fft.forward(re, im);
    const mag = Array.from(re, (r, i) => Math.hypot(r, im[i] as number));
    expect(mag[25]).toBeCloseTo(n / 2, 4);
    expect(Math.max(...mag.slice(0, 25), ...mag.slice(26, 200))).toBeLessThan(1e-6);
  });

  it('gives the same noise for the same seed', () => {
    const a = seededRandom(5);
    const b = seededRandom(5);
    const c = seededRandom(6);
    const first = a();
    expect(b()).toBe(first);
    expect(c()).not.toBe(first);
  });
});

describe('local sounds', () => {
  it('goes from full noise to none', () => {
    const s = schedule(8);
    expect(s).toHaveLength(9);
    expect(s[0]).toBeCloseTo(1, 1);
    expect(s.at(-1)).toBe(0);
    for (let i = 1; i < s.length; i++) expect(s[i]).toBeLessThan(s[i - 1] as number);
  });

  it('loops without a jump at the seam', () => {
    const x = Float32Array.from({ length: 1000 }, (_, i) => i / 1000 - 0.5);
    const [y] = foldLoop([x], 100) as [Float32Array];
    expect(y).toHaveLength(900);
    // The first sample continues the last one.
    expect(Math.abs((y[0] as number) - (y[899] as number))).toBeLessThan(0.01);
    expect(() => foldLoop([x], 600)).toThrow(/too short/);
  });
});

describe('model downloads', () => {
  const data = crypto.randomBytes(5000);
  const file = {
    name: 'a/model.onnx',
    size: data.length,
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
  };
  const terms = AUDIO_MODELS.find((m) => m.id === 'sfx')?.terms;
  const base = { license: 'MIT', repo: 'x/y', revision: 'abc' };
  beforeAll(() => {
    AUDIO_MODELS.push(
      { ...base, id: 'test-model', label: 'Test', files: [file] },
      { ...base, id: 'test-terms', label: 'Terms', files: [file], ...(terms ? { terms } : {}) },
    );
  });
  afterAll(() => {
    AUDIO_MODELS.splice(-2);
  });
  const reply = (body: Buffer, status = 200) => new Response(new Uint8Array(body), { status });

  it('continues a broken download and checks the whole file', async () => {
    const asked: (string | null)[] = [];
    let n = 0;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      expect(url).toBe('https://huggingface.co/x/y/resolve/abc/a/model.onnx');
      const range = new Headers(init.headers).get('range');
      asked.push(range);
      return n++ ? reply(data.subarray(2000), 206) : reply(data.subarray(0, 2000));
    }) as unknown as typeof fetch;
    const seen: number[] = [];
    await core.downloadModel('test-model', { fetchImpl, onProgress: (done) => seen.push(done) });
    expect(asked).toEqual([null, 'bytes=2000-']);
    expect(seen.at(-1)).toBe(5000);
    expect(core.modelReady('test-model')).toBe(true);
    expect(fs.readFileSync(modelPath('test-model', 'a/model.onnx')).equals(data)).toBe(true);
    await core.removeModel('test-model');
    expect(core.modelReady('test-model')).toBe(false);
  });

  it('keeps nothing that does not match its checksum', async () => {
    const wrong = Buffer.from(data);
    wrong[0] = (wrong[0] as number) ^ 1;
    const fetchImpl = (async () => reply(wrong)) as unknown as typeof fetch;
    await expect(core.downloadModel('test-model', { fetchImpl })).rejects.toThrow(/checksum/);
    expect(core.modelReady('test-model')).toBe(false);
  });

  it('asks a person to accept terms before anything is fetched', async () => {
    const fetchImpl = vi.fn(async () => reply(data)) as unknown as typeof fetch;
    await expect(core.downloadModel('test-terms', { fetchImpl })).rejects.toThrow(/accept/);
    expect(fetchImpl).not.toHaveBeenCalled();
    core.acceptModelTerms('test-terms');
    await core.downloadModel('test-terms', { fetchImpl });
    expect(core.modelReady('test-terms')).toBe(true);
  });
});

describe('who speaks', () => {
  const w = (word: string, start: number, end: number) => ({ word, start, end });
  it('gives words to speakers and breaks lines between them', () => {
    const words = [w('hello', 0, 0.4), w('there', 0.45, 0.9), w('go', 1.0, 1.3), w('away', 1.35, 1.8)];
    const who = speakersOfWords(words, [
      { speaker: 0, start: 0, end: 0.95 },
      { speaker: 1, start: 0.95, end: 2 },
    ]);
    expect(who).toEqual([0, 0, 1, 1]);
    const lines = segmentWords(words, 700, undefined, who);
    expect(lines.map((l) => [l.text, l.speaker])).toEqual([
      ['hello there', 0],
      ['go away', 1],
    ]);
  });
  it('ignores a one-word flip in running speech', () => {
    const words = [w('a', 0, 0.3), w('b', 0.32, 0.5), w('c', 0.52, 0.9)];
    const turns = [
      { speaker: 0, start: 0, end: 0.31 },
      { speaker: 1, start: 0.31, end: 0.51 },
      { speaker: 0, start: 0.51, end: 1 },
    ];
    expect(speakersOfWords(words, turns)).toEqual([0, 0, 0]);
  });
});

describe('checks on takes', () => {
  it('points at recited words that were not heard, not at marks or word breaks', () => {
    const verse = ['قُلْ', 'هُوَ', 'ٱللَّهُ', 'أَحَدٌ'].map((x) => ({ w: x, ref: '112:1' }));
    expect(compareRecitation(verse, 'قل هو الله احد')).toMatchObject({ doubts: [], words: 4 });
    expect(compareRecitation(verse, 'قل هو احد').doubts).toMatchObject([{ index: 2, ref: '112:1', heard: null }]);
    expect(compareRecitation(verse, 'قلهو الله احد').doubts).toEqual([]);
  });

  it('adds up countries into regions', () => {
    const g = groupDialects([
      { label: 'Egypt', score: 0.4 },
      { label: 'Saudi_Arabia', score: 0.3 },
      { label: 'Kuwait', score: 0.3 },
    ]);
    expect(g.regions.reduce((a, r) => a + r.share, 0)).toBeCloseTo(1, 2);
    expect(g.regions[0]?.region).toBe(g.region);
  });

  it('has no dialect for lines that are not everyday Arabic', async () => {
    const p = core.createProject({ name: 'Dialect' });
    core.upsertLines(p.id, [
      { key: 'en', text: 'hello' },
      { key: 'q', text: 'قُلْ هُوَ ٱللَّهُ أَحَدٌ' },
    ]);
    for (const [i, why] of [/no Arabic text/, /Quran/].entries()) {
      const line = core.getLines(p.id)[i]?.id as string;
      const t = await core.addAudioTake(line, tone(1), { ext: '.wav', provider: 'recorded' });
      await expect(core.guessDialect(t.id)).rejects.toThrow(why);
    }
  });

  it('finds the voice that does not belong', () => {
    const a = normalize([1, 0.1, 0]);
    const b = normalize([1, 0, 0.1]);
    const c = normalize([1, 0.1, 0.1]);
    const odd = normalize([0, 1, 0]);
    const l = voiceLikeness([a, b, c, odd, null]);
    expect(dot(a, b)).toBeGreaterThan(0.9);
    expect(l[0]).toBeGreaterThan(0.9);
    expect(l[3]).toBeLessThan(core.OTHER_VOICE);
    expect(l[4]).toBeNull();
    expect(voiceLikeness([a, b])).toEqual([null, null]);
  });

  it('puts words heard right before a nicer voice', () => {
    const qa = (score: number, natural: number, flags: string[] = []) =>
      takeScore({ qa: { stt: { score }, natural, flags } } as never);
    expect(qa(1, 3)).toBeGreaterThan(qa(0.6, 4.5));
    expect(qa(1, 3.5)).toBeGreaterThan(qa(1, 3));
    expect(qa(1, 4)).toBeGreaterThan(qa(1, 4.5, ['cut']));
  });
});

describe('sounds for a script', () => {
  const answers = (json: unknown) => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        calls.push(String(init.body));
        return Response.json({
          candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
        });
      }),
    );
    return calls;
  };
  const add = (name: string) => {
    const p = core.createProject({ name });
    core.upsertLines(p.id, [
      { key: 'one', text: 'The door opens.' },
      { key: 'two', text: 'Rain falls.' },
    ]);
    return p.id;
  };

  it('suggests, then adds the chosen ones after their lines', async () => {
    core.addKey('gemini', 'test-key-1');
    const id = add('Sounds');
    const s = {
      after: 'one',
      name: 'Door creak!',
      kind: 'sfx',
      prompt: 'old door creaks',
      seconds: 99,
      loop: false,
      why: 'x',
    };
    answers({ sounds: [s, s, { ...s, after: 'nowhere' }] });
    const ideas = await core.suggestSounds(id, { engine: 'gemini' });
    expect(ideas.map((i) => [i.key, i.seconds])).toEqual([
      ['sfx_door_creak', 20],
      ['sfx_door_creak_2', 20],
    ]);
    expect(core.getLines(id)).toHaveLength(2);
    expect(core.addSounds(id, ideas.slice(0, 1))).toEqual({ added: 1 });
    expect(core.getLines(id).map((l) => l.key)).toEqual(['one', 'sfx_door_creak', 'two']);
    expect(core.getLines(id)[1]).toMatchObject({ kind: 'sfx', text: 'old door creaks' });
  });

  it('translates a prompt once and leaves English alone', async () => {
    const calls = answers({ prompt: 'a dog barks twice' });
    expect(await core.englishPrompt('dog barking')).toBe('dog barking');
    expect(calls).toHaveLength(0);
    expect(await core.englishPrompt('كلب ينبح مرتين')).toBe('a dog barks twice');
    expect(await core.englishPrompt('كلب ينبح مرتين')).toBe('a dog barks twice');
    expect(calls).toHaveLength(1);
  });

  it('only uses files from the sound folders', async () => {
    const id = add('Mine');
    const line =
      core.upsertLines(id, [{ key: 'bark', text: 'dog', kind: 'sfx' }]) && core.getLines(id, { keys: ['bark'] })[0];
    const inside = path.join(tmp, 'mine');
    fs.mkdirSync(inside);
    fs.writeFileSync(path.join(inside, 'dog.wav'), tone(1));
    fs.writeFileSync(path.join(tmp, 'secret.wav'), tone(1));
    fs.writeFileSync(path.join(inside, 'notes.txt'), 'x');
    core.setAppSettings({ 'sounds.folders': [inside] });
    const lineId = line?.id as string;
    await expect(core.useSound(lineId, path.join(tmp, 'secret.wav'))).rejects.toThrow(/sound folders/);
    await expect(core.useSound(lineId, path.join(inside, '..', 'secret.wav'))).rejects.toThrow(/sound folders/);
    await expect(core.useSound(lineId, path.join(inside, 'notes.txt'))).rejects.toThrow(/sound folders/);
    expect(await core.useSound(lineId, path.join(inside, 'dog.wav'))).toMatchObject({ provider: 'library' });
  });
});

describe('variations', () => {
  it('makes several different takes of a line in one go, and more the next time', async () => {
    const texts: string[] = [];
    core.registerProvider({
      id: 'dice',
      label: 'Dice',
      capabilities: ['tts', 'voices'],
      defaultModel: 'm',
      defaultVoice: 'v',
      needsKey: false,
      listModels: async () => [{ id: 'm', label: 'm' }],
      listVoices: async () => [],
      async synthesize(_k, req) {
        texts.push(req.text);
        return { audio: tone(0.3), mime: 'audio/wav', ext: 'wav', model: req.model, chars: req.text.length };
      },
    });
    const p = core.createProject({ name: 'Copies' });
    core.updateProject(p.id, { voicing: { provider: 'dice', model: 'm', voice: 'v' } });
    core.upsertLines(p.id, [{ key: 'a', text: 'roll' }]);
    const line = core.getLines(p.id)[0]?.id as string;
    await core.generate(p.id, { variations: 3 });
    expect(texts).toHaveLength(3);
    expect(core.listTakes(line)).toHaveLength(3);
  });
});
