import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-tashkeel-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('../src/index.ts');

/* Real Tanzil text for al-Fatiha and al-Ikhlas (as the API serves it, BOM and basmala
 * included); filler for the other surahs so the file passes the 114 / 6236 check. */
const FATIHA = [
  `${String.fromCharCode(0xfeff)}بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ`,
  'ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَٰلَمِينَ',
  'ٱلرَّحْمَٰنِ ٱلرَّحِيمِ',
  'مَٰلِكِ يَوْمِ ٱلدِّينِ',
  'إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ',
  'ٱهْدِنَا ٱلصِّرَٰطَ ٱلْمُسْتَقِيمَ',
  'صِرَٰطَ ٱلَّذِينَ أَنْعَمْتَ عَلَيْهِمْ غَيْرِ ٱلْمَغْضُوبِ عَلَيْهِمْ وَلَا ٱلضَّآلِّينَ',
];
const IKHLAS = ['بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ قُلْ هُوَ ٱللَّهُ أَحَدٌ', 'ٱللَّهُ ٱلصَّمَدُ', 'لَمْ يَلِدْ وَلَمْ يُولَدْ', 'وَلَمْ يَكُن لَّهُۥ كُفُوًا أَحَدٌۢ'];

function fakeQuran(): Response {
  const surahs = [];
  let left = 6236 - FATIHA.length - IKHLAS.length;
  for (let s = 1; s <= 114; s++) {
    let ayat: string[];
    if (s === 1) ayat = FATIHA;
    else if (s === 112) ayat = IKHLAS;
    else {
      const n = s === 114 ? left : Math.min(left - (114 - s), 55);
      ayat = Array.from({ length: n }, (_, i) => `ءاية ${s} ${i + 1}`);
      left -= n;
    }
    surahs.push({ number: s, ayahs: ayat.map((text, i) => ({ numberInSurah: i + 1, text })) });
  }
  return new Response(JSON.stringify({ code: 200, data: { surahs } }));
}

/* A keyless fake engine (uses the local Voxarium slot, which needs no key). */
const calls: string[][][] = [];
const fake: import('../src/tashkeel.ts').TashkeelEngine = {
  id: 'fake',
  label: 'Fake',
  keyProvider: 'voxarium',
  models: [{ id: 'm', label: 'm' }],
  defaultModel: 'm',
  async diacritize(_key, _model, lines) {
    calls.push(lines);
    const dict: Record<string, string> = { كان: 'كَانَ', يا: 'يَا', ما: 'مَا', قال: 'قَالَ', الولد: 'الْوَلَدُ' };
    // "ولد" comes back with a changed letter: it must be rejected.
    return lines.map((l) => l.map((w) => (w === 'ولد' ? 'وَلَدٌّا' : (dict[w] ?? w))));
  },
};

describe('arabic helpers', () => {
  it('tokenizes, strips marks and rebuilds', () => {
    expect(core.words('كَانَ، يا ما كان!')).toEqual(['كَانَ', 'يا', 'ما', 'كان']);
    expect(core.stripMarks('كَانَ')).toBe('كان');
    expect(core.mapWords('أ ب، ج', (i, w) => (i === 1 ? 'X' : w))).toBe('أ X، ج');
    expect(core.looseKey('ٱلْعَٰلَمِينَ')).toBe(core.looseKey('العالمين'));
  });
});

describe('tashkeel', () => {
  let pid = '';
  beforeAll(() => {
    core.TASHKEEL_ENGINES.push(fake);
    pid = core.createProject({ name: 'T' }).id;
    core.upsertLines(pid, [
      { key: 'a', text: 'كان يا ما كان' },
      { key: 'b', text: 'قال الولد ولد' },
      { key: 'c', text: 'Hello' },
    ]);
  });
  afterAll(() => {
    core.closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('keeps a candidate without touching the line, then applies it', async () => {
    const r = await core.runTashkeel(pid, { engine: 'fake' });
    expect(r.map((x) => x.key)).toEqual(['a', 'b']); // English line skipped
    expect(core.getLines(pid, { keys: ['a'] })[0]?.tashkeel).toBeNull();
    const a = core.byKey.apply(pid, 'a', 'fake');
    expect(a.tashkeel).toBe('كَانَ يَا مَا كَانَ');
    expect(a.chosen).toEqual(['كَانَ', 'يَا', 'مَا', 'كَانَ']);
  });

  it('rejects words whose letters changed', async () => {
    const r = await core.runTashkeel(pid, { engine: 'fake', keys: ['b'], apply: true });
    expect(r[0]).toMatchObject({ key: 'b', rejected: 1, changed: 2 });
    expect(core.byKey.get(pid, 'b').tashkeel).toBe('قَالَ الْوَلَدُ ولد');
  });

  it('respects locks and per-word edits', async () => {
    core.byKey.edit(pid, 'b', [{ index: 1, form: 'الوَلَدُ', locked: true }]);
    expect(() => core.byKey.edit(pid, 'b', [{ index: 2, form: 'وَلَدَا' }])).toThrow(/letters/);
    await core.runTashkeel(pid, { engine: 'fake', keys: ['b'], apply: true });
    const b = core.byKey.get(pid, 'b');
    expect(b.chosen[1]).toBe('الوَلَدُ');
    expect(b.locks).toEqual([1]);
  });

  it('reads back a tashkeel typed elsewhere, or treats it as free-form', () => {
    core.upsertLines(pid, [{ key: 'a', tashkeel: 'كَانَ يَا مَا كَانَ!' }]);
    expect(core.byKey.get(pid, 'a').freeForm).toBe(false);
    core.upsertLines(pid, [{ key: 'a', tashkeel: 'كان زمان' }]);
    expect(core.byKey.get(pid, 'a').freeForm).toBe(true);
  });

  it('changing the text drops word choices and candidates', () => {
    core.upsertLines(pid, [{ key: 'b', text: 'قال الولد' }]);
    const b = core.byKey.get(pid, 'b');
    expect(b.candidates).toEqual([]);
    expect(b.locks).toEqual([]);
  });

  it('downloads the verified Quran text and strips the extra basmala', async () => {
    await core.downloadQuran(async () => fakeQuran());
    expect(core.ayah(1, 1)).toBe('بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ');
    expect(core.ayah(112, 1)).toBe('قُلْ هُوَ ٱللَّهُ أَحَدٌ');
    expect(core.quranText('112:1-2')).toBe('قُلْ هُوَ ٱللَّهُ أَحَدٌ ٱللَّهُ ٱلصَّمَدُ');
    expect(core.quranText('1:7:1-2')).toBe('صِرَٰطَ ٱلَّذِينَ');
    expect(() => core.quranText('1:8')).toThrow();
  });

  it('finds Quran passages in plain spelling and never sends them to an engine', async () => {
    core.upsertLines(pid, [{ key: 'q', text: 'قال الولد: الحمد لله رب العالمين الرحمن الرحيم' }]);
    const s = core.suggestQuranSpans(pid, ['q']);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ from: 2, to: 7, ref: '1:2-3' });
    const span = s[0] as core.QuranSuggestion;
    const q = core.byKey.quran(pid, 'q', span);
    expect(q.tashkeel).toBe('قال الولد: ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَٰلَمِينَ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ');
    calls.length = 0;
    await core.runTashkeel(pid, { engine: 'fake', keys: ['q'], apply: true });
    expect(calls[0]?.[0]).toEqual(['قال', 'الولد', '…', '…', '…', '…', '…', '…']);
    const after = core.byKey.get(pid, 'q');
    expect(after.tashkeel).toBe('قَالَ الْوَلَدُ: ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَٰلَمِينَ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ');
    expect(() => core.byKey.edit(pid, 'q', [{ index: 3, form: 'للهِ' }])).toThrow(/Quran/);
    expect(core.suggestQuranSpans(pid, ['q'])).toEqual([]);
  });

  it('leaves unmarked Quran alone when the verified text is available', async () => {
    core.upsertLines(pid, [{ key: 'u', text: 'قال: الحمد لله رب العالمين' }]);
    calls.length = 0;
    const [r] = await core.runTashkeel(pid, { engine: 'fake', keys: ['u'], apply: true });
    expect(r?.quranUnmarked).toBe(1);
    expect(calls[0]?.[0]).toEqual(['قال', '…', '…', '…', '…']);
    expect(core.byKey.get(pid, 'u').tashkeel).toBe('قَالَ: الحمد لله رب العالمين');
  });

  it('handles a word split differently from the Uthmani text', () => {
    core.upsertLines(pid, [{ key: 'k', text: 'قل هو الله أحد الله الصمد' }]);
    expect(core.suggestQuranSpans(pid, ['k'])[0]).toMatchObject({ from: 0, to: 5, ref: '112:1-2' });
  });

  it('server engines never send Quran spans (Mishkal through runTashkeel)', async () => {
    const realFetch = globalThis.fetch;
    const sent: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const text = new URL(url).searchParams.get('text') ?? '';
      sent.push(text);
      const dict: Record<string, string> = { قال: 'قَالَ', الولد: 'الْوَلَدُ' };
      const result = ` ${text.replace(/[^\s.]+/g, (w) => dict[w] ?? w)}`;
      return new Response(JSON.stringify({ result, order: '0' }), {
        headers: { 'content-type': 'application/x-javascript; charset=utf-8' },
      });
    }) as typeof fetch;
    try {
      core.addKey('mishkal', 'http://127.0.0.1:8080');
      const [r] = await core.runTashkeel(pid, { engine: 'mishkal', keys: ['q'] });
      expect(r).toMatchObject({ key: 'q', rejected: 0 });
      expect(sent).toEqual(['قال الولد']);
      const all = sent.join(' ');
      for (const w of ['الحمد', 'لله', 'رب', 'العالمين', 'الرحمن', 'الرحيم', '…']) expect(all).not.toContain(w);
      const c = core.byKey.get(pid, 'q').candidates.find((x) => x.engine === 'mishkal');
      expect(c?.words.slice(0, 2)).toEqual(['قَالَ', 'الْوَلَدُ']);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('tashkeel engines (mocked HTTP)', () => {
  const realFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  it('Gemini sends a JSON schema request and reads the lines back', async () => {
    let seen: { url: string; body: Record<string, unknown>; key: string | null } | null = null;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seen = { url, body: JSON.parse(init.body as string), key: new Headers(init.headers).get('x-goog-api-key') };
      const text = JSON.stringify({ lines: [['كَانَ', 'يَا']] });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }));
    }) as typeof fetch;
    const out = await core.geminiTashkeel.diacritize('k1', 'gemini-3.8-flash', [['كان', 'يا']]);
    expect(out).toEqual([['كَانَ', 'يَا']]);
    expect(seen?.url).toMatch(/models\/gemini-3\.8-flash:generateContent$/);
    expect(seen?.key).toBe('k1');
    expect((seen?.body.generationConfig as Record<string, unknown> | undefined)?.responseMimeType).toBe(
      'application/json',
    );
  });

  it('Gemini quota errors mark the error as quota', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } }), {
        status: 429,
      })) as typeof fetch;
    await expect(core.geminiTashkeel.diacritize('k', 'm', [['كان']])).rejects.toMatchObject({ quota: true });
  });

  it('Claude asks for structured JSON at low effort and parses it', async () => {
    let body: Record<string, unknown> = {};
    let headers = new Headers();
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      headers = new Headers(init.headers);
      return new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [{ type: 'text', text: JSON.stringify({ lines: [['قَالَ']] }) }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    expect(await core.claudeTashkeel.diacritize('sk-test', 'claude-opus-5-5', [['قال']])).toEqual([['قَالَ']]);
    // SDK 1.x sends the key as a bearer token (older versions used x-api-key).
    expect(headers.get('authorization') ?? headers.get('x-api-key')).toMatch(/sk-test/);
    expect(body.model).toBe('claude-opus-5-5');
    expect(body.output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
    expect(body.fallbacks).toBe('default');
  });

  const jsonAnswer = (result: string) =>
    new Response(JSON.stringify({ result, order: '0' }), {
      headers: { 'content-type': 'application/x-javascript; charset=utf-8' },
    });

  it('Mishkal sends a GET with lastmark=1 and realigns words around punctuation', async () => {
    const urls: URL[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(new URL(url));
      // As the live server answers: leading space, punctuation spaced out, a word with a changed
      // letter (ولد → ولدا) and a dropped word (عدت).
      return jsonAnswer(' قَالَ الْوَلَدُ: ذَهَبَتْ ، Hello 123 .\n وَلَدًا كَانَ');
    }) as typeof fetch;
    const out = await core.mishkalTashkeel.diacritize('https://tahadz.com/mishkal/ajaxGet', 'mishkal', [
      ['قال', 'الولد', 'ذهبت', 'عدت', 'Hello', '123'],
      ['ولد', 'كان'],
    ]);
    expect(urls).toHaveLength(1);
    const u = urls[0] as URL;
    expect(`${u.origin}${u.pathname}`).toBe('https://tahadz.com/mishkal/ajaxGet');
    expect(u.searchParams.get('action')).toBe('TashkeelText');
    expect(u.searchParams.get('lastmark')).toBe('1');
    expect(u.searchParams.get('text')).toBe('قال الولد ذهبت عدت Hello 123 .\nولد كان');
    expect(out).toEqual([
      ['قَالَ', 'الْوَلَدُ', 'ذَهَبَتْ', '', 'Hello', '123'],
      ['', 'كَانَ'],
    ]);
  });

  it('Mishkal splits long text so each URL stays short', async () => {
    const lens: number[] = [];
    globalThis.fetch = (async (url: string) => {
      lens.push(url.length);
      return jsonAnswer(new URL(url).searchParams.get('text') ?? '');
    }) as typeof fetch;
    const line = Array.from({ length: 400 }, () => 'المدرسة');
    const [out] = await core.mishkalTashkeel.diacritize('http://127.0.0.1:8080', 'mishkal', [line]);
    expect(lens.length).toBeGreaterThan(1);
    for (const n of lens) expect(n).toBeLessThanOrEqual(6000);
    expect(out).toEqual(line);
  });

  it('Mishkal errors: not Mishkal, server down, unreachable', async () => {
    globalThis.fetch = (async () => new Response('<html>hi</html>')) as typeof fetch;
    await expect(core.mishkalTashkeel.diacritize('http://127.0.0.1:8080', 'm', [['كان']])).rejects.toMatchObject({
      status: 502,
      auth: false,
    });
    globalThis.fetch = (async () => new Response('busy', { status: 503 })) as typeof fetch;
    await expect(core.mishkalTashkeel.diacritize('http://127.0.0.1:8080', 'm', [['كان']])).rejects.toMatchObject({
      status: 503,
      auth: false,
      quota: false,
    });
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await expect(core.mishkalTashkeel.diacritize('http://127.0.0.1:8080', 'm', [['كان']])).rejects.toThrow(
      /Cannot reach/,
    );
    await expect(core.mishkalTashkeel.diacritize('not a url', 'm', [['كان']])).rejects.toMatchObject({ auth: true });
  });

  it('Tashkeel endpoint posts Hugging Face style inputs with the bearer token and skips Quran', async () => {
    let seen: {
      url: string;
      body: { inputs: string[]; parameters: Record<string, number> };
      auth: string | null;
    } | null = null;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seen = { url, body: JSON.parse(init.body as string), auth: new Headers(init.headers).get('authorization') };
      return new Response(
        JSON.stringify([{ generated_text: 'قَالَ، الْوَلَدُ!' }, { generated_text: 'ذَهَبَ' }, { generated_text: 'كُتُب' }]),
      );
    }) as typeof fetch;
    const out = await core.endpointTashkeel.diacritize('https://x.endpoints.huggingface.cloud/|hf_secret', 'endpoint', [
      ['قال', 'الولد', '…', '…', 'ذهب'],
      ['كتاب'],
    ]);
    expect(seen?.url).toBe('https://x.endpoints.huggingface.cloud');
    expect(seen?.auth).toBe('Bearer hf_secret');
    expect(seen?.body.inputs).toEqual(['قال الولد', 'ذهب', 'كتاب']);
    expect(seen?.body.parameters.max_new_tokens).toBeGreaterThan(0);
    // The model changed the letters of كتاب: rejected (""), not guessed.
    expect(out).toEqual([['قَالَ', 'الْوَلَدُ', '…', '…', 'ذَهَبَ'], ['']]);
  });

  it('Tashkeel endpoint maps auth, quota and retry-after', async () => {
    globalThis.fetch = (async () => new Response('{"error":"Invalid token"}', { status: 401 })) as typeof fetch;
    await expect(core.endpointTashkeel.diacritize('https://a.example|bad', 'e', [['كان']])).rejects.toMatchObject({
      auth: true,
    });
    globalThis.fetch = (async () =>
      new Response('{"error":"rate limited"}', { status: 429, headers: { 'retry-after': '7' } })) as typeof fetch;
    await expect(core.endpointTashkeel.diacritize('https://a.example|t', 'e', [['كان']])).rejects.toMatchObject({
      quota: true,
      retryAfterMs: 7000,
    });
    globalThis.fetch = (async () => new Response('{"error":"model loading"}', { status: 503 })) as typeof fetch;
    await expect(core.endpointTashkeel.diacritize('https://a.example|t', 'e', [['كان']])).rejects.toMatchObject({
      auth: false,
      quota: false,
      status: 503,
    });
  });

  it('Tashkeel endpoint falls back to one text per request when the server refuses a list', async () => {
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { inputs: unknown };
      bodies.push(body.inputs);
      if (Array.isArray(body.inputs)) return new Response('{"error":"inputs must be a string"}', { status: 422 });
      return new Response(JSON.stringify({ generated_text: body.inputs === 'كان' ? 'كَانَ' : 'يَا' }));
    }) as typeof fetch;
    const out = await core.endpointTashkeel.diacritize('http://127.0.0.1:9000/tgi', 'e', [['كان'], ['يا']]);
    expect(out).toEqual([['كَانَ'], ['يَا']]);
    expect(bodies).toEqual([['كان', 'يا'], 'كان', 'يا']);
  });

  it('lists the server engines and their key services', () => {
    expect(core.KEY_SERVICES.map((s) => s.id)).toEqual(expect.arrayContaining(['mishkal', 'tashkeel-endpoint']));
    const engines = core.listTashkeelEngines();
    for (const id of ['mishkal', 'tashkeel-endpoint'])
      expect(engines.find((e) => e.id === id)).toMatchObject({ server: true, local: false });
  });

  it('Claude auth errors mark the key unusable', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }),
        {
          status: 401,
          headers: { 'content-type': 'application/json' },
        },
      )) as typeof fetch;
    await expect(core.claudeTashkeel.diacritize('bad', 'claude-opus-5-5', [['قال']])).rejects.toMatchObject({
      auth: true,
    });
  });
});

describe('local tashkeel (rawi-ensemble)', () => {
  const FATHA = String.fromCharCode(0x64e);
  const DAMMA = String.fromCharCode(0x64f);
  const HAMZA_ABOVE = String.fromCharCode(0x654);
  // Tiny fake vocabulary: ids for a few NFD letters; class 1 = fatha, 2 = damma + hamza above.
  const charId = new Map([
    [' ', 3],
    ['ا', 10],
    ['ك', 11],
    ['ن', 12],
    ['ل', 13],
  ]);
  const classes = ['', FATHA, DAMMA + HAMZA_ABOVE];

  it('encodes the bare letters of the whole line and remembers hamza', () => {
    const enc = core.encodeLine(['كَان', 'أل', 'ok'], charId);
    expect(enc.ids).toEqual([11, 10, 12, 3, 10, 13, 3, 1, 1]);
    expect(enc.spans[1]?.bases[0]).toEqual({ ch: 'ا', keep: HAMZA_ABOVE });
  });

  it('takes harakat from the model but keeps the letters (and hamza) as written', () => {
    const words = ['كان', 'أل', 'ok'];
    const enc = core.encodeLine(words, charId);
    // كان: fatha, fatha, none · space · ا(+hamza from model, dropped), ل: damma+hamza → damma only
    const out = core.decodeLine(words, enc, [1, 1, 0, 0, 2, 2, 0, 1, 1], classes);
    expect(out[0]).toBe(`ك${FATHA}ا${FATHA}ن`);
    expect(out[1]).toBe(`أ${DAMMA}ل${DAMMA}`);
    expect(out[2]).toBe('ok');
    expect(out.map(core.stripMarks)).toEqual(words.map(core.stripMarks));
  });

  it('refuses a download that does not match its checksum', async () => {
    const st = core.localModelStatus();
    await expect(core.downloadLocalModel(undefined, async () => new Response('not the model'))).rejects.toThrow(
      /checksum/,
    );
    expect(core.localModelStatus().ready).toBe(false);
    expect(fs.existsSync(path.join(st.dir, 'rawi_ensemble.int8.onnx'))).toBe(false);
  });

  // Real model: set RAWI_TEST_MODEL_DIR to a folder with rawi_ensemble.int8.onnx and vocab.json.
  const modelDir = process.env.RAWI_TEST_MODEL_DIR;
  it.skipIf(!modelDir)('diacritizes with the real model', async () => {
    const st = core.localModelStatus();
    fs.mkdirSync(st.dir, { recursive: true });
    for (const f of ['rawi_ensemble.int8.onnx', 'vocab.json'])
      fs.copyFileSync(path.join(modelDir as string, f), path.join(st.dir, f));
    core.resetLocalModel();
    const [out] = await core.localTashkeel.diacritize('', 'rawi-ensemble-int8', [['ذهب', 'الولد', 'إلى', 'المدرسة']]);
    expect(out?.map(core.stripMarks)).toEqual(['ذهب', 'الولد', 'إلى', 'المدرسة']);
    expect(out?.[0]).toBe('ذَهَبَ');
    expect(core.listTashkeelEngines().find((e) => e.id === 'rawi-local')?.ready).toBe(true);
  });
});
