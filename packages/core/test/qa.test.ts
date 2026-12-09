import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-qa-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('../src/index.ts');

const RATE = 16000;
/** Silence, then a tone of `amp` (1 = full scale), then silence; seconds each. */
function pcm(lead: number, tone: number, tail: number, amp = 0.3, gap = 0): Int16Array {
  const n = Math.round((lead + tone + gap + tail) * RATE);
  const out = new Int16Array(n);
  const half = (tone * RATE) / 2;
  for (let i = 0; i < Math.round(tone * RATE); i++) {
    const at = Math.round(lead * RATE) + i + (gap && i >= half ? Math.round(gap * RATE) : 0);
    out[at] = Math.max(-32768, Math.min(32767, Math.round(Math.sin(i / 5) * amp * 32767)));
  }
  return out;
}
const wav = (p: Int16Array) => core.pcmToWav(Buffer.from(p.buffer, p.byteOffset, p.byteLength), RATE);

describe('QA', () => {
  let pid = '';
  const heard = new Map<string, string>();
  const audioFor = new Map<string, Int16Array>();
  let sttCalls = 0;

  beforeAll(async () => {
    core.registerProvider({
      id: 'qa-fake',
      label: 'QA fake',
      capabilities: ['tts'],
      defaultModel: 'm',
      defaultVoice: 'v',
      needsKey: false,
      listModels: async () => [],
      listVoices: async () => [],
      async synthesize(_k, req) {
        return {
          audio: wav(audioFor.get(req.text) ?? pcm(0.1, 1, 0.1)),
          mime: 'audio/wav',
          ext: 'wav',
          model: req.model,
          chars: req.text.length,
        };
      },
    });
    core.registerSttEngine({
      id: 'stt-fake',
      label: 'STT fake',
      keyProvider: 'qa-fake',
      needsKey: false,
      models: [{ id: 'ears', label: 'Ears', words: true }],
      defaultModel: 'ears',
      async transcribe(_k, _m, audio) {
        sttCalls++;
        expect(audio.mime).toBe('audio/wav');
        const text = [...heard.entries()].find(([k]) => audio.data.length && k)?.[1] ?? '';
        return {
          text: heardNext ?? text,
          words: (heardNext ?? text).split(' ').map((w, i) => ({ word: w, start: i * 0.5, end: i * 0.5 + 0.4 })),
        };
      },
    });
    pid = core.createProject({ name: 'QA', language: 'ar' }).id;
    core.updateProject(pid, { voicing: { provider: 'qa-fake', model: 'm', voice: 'v' } });
  });
  afterAll(() => {
    core.closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  let heardNext: string | undefined;

  it('measures levels, silences and clipping', () => {
    const a = core.analyzePcm(pcm(1.2, 1, 0.3), RATE);
    expect(a.durationMs).toBe(2500);
    expect(a.leadMs).toBeGreaterThanOrEqual(1180);
    expect(a.leadMs).toBeLessThanOrEqual(1220);
    expect(a.tailMs).toBeGreaterThanOrEqual(280);
    expect(a.clippedSamples).toBe(0);
    expect(a.peakDb).toBeCloseTo(-10.5, 0);
    expect(core.analyzePcm(pcm(0, 1, 0, 1.5), RATE).clippedSamples).toBeGreaterThan(100);
    expect(core.analyzePcm(pcm(0.1, 1, 0.1, 0.3, 2), RATE).longestPauseMs).toBeGreaterThanOrEqual(1980);
    expect(core.analyzePcm(new Int16Array(RATE), RATE).speechMs).toBe(0);
    expect(core.peaksOf(pcm(0, 1, 0), 10)).toHaveLength(10);
  });

  it('compares a transcript with the script, folding hamza, marks and digits', () => {
    const c = core.compareTranscript('ذَهَبَ الولدُ إلى المدرسةِ ٣ مرات', 'ذهب الولد الى مدرسة 3 مرات يا');
    expect(c.score).toBeCloseTo(5 / 6, 3);
    expect(c.missing).toEqual([3]);
    expect(c.extra).toEqual(['مدرسة', 'يا']);
    expect(core.compareTranscript('', '').score).toBe(1);
    expect(
      core.alignTimings('كان يا ما كان', [
        { word: 'كان', start: 0, end: 0.3 },
        { word: 'ما', start: 0.5, end: 0.6 },
        { word: 'كان', start: 0.7, end: 1 },
      ]),
    ).toEqual([
      { word: 'كان', start: 0, end: 0.3 },
      { word: 'ما', start: 0.5, end: 0.6 },
      { word: 'كان', start: 0.7, end: 1 },
    ]);
  });

  it('checks audio for free, then hears takes back and flags mismatches', async () => {
    audioFor.set('بداية متأخرة', pcm(1.5, 1, 0.1));
    audioFor.set('صوت مرتفع', pcm(0.1, 1, 0.1, 1.5));
    core.upsertLines(pid, [
      { key: 'late', text: 'بداية متأخرة' },
      { key: 'loud', text: 'صوت مرتفع' },
      { key: 'ok', text: 'كان يا ما كان' },
      { key: 'none', text: 'بلا تسجيل' },
    ]);
    await core.generate(pid, { keys: ['late', 'loud', 'ok'] });

    const r1 = await core.checkTakes(pid);
    expect(r1.map((r) => [r.key, r.flags])).toEqual([
      ['late', ['leadingSilence']],
      ['loud', ['clipping']],
      ['ok', []],
    ]);
    expect(sttCalls).toBe(0);

    heardNext = 'كان يا ما';
    const r2 = await core.checkTakes(pid, { keys: ['ok'], stt: { engine: 'stt-fake' } });
    expect(r2[0]).toMatchObject({ key: 'ok', score: 0.75, flags: ['mismatch'] });
    const take = core.listTakes(core.getLines(pid, { keys: ['ok'] })[0]?.id ?? '')[0];
    expect(take?.qa?.stt).toMatchObject({ text: 'كان يا ما', missing: [3] });
    // The provider gave no timings, so the transcript's stand in.
    expect(take?.timings?.map((w) => w.word)).toEqual(['كان', 'يا', 'ما']);
    expect(take?.qa?.timingsFrom).toBe('stt-fake/ears');
    const usage = core.openDb().prepare('SELECT * FROM usage WHERE seconds IS NOT NULL').all() as { seconds: number }[];
    expect(usage[0]?.seconds).toBeCloseTo(1.2, 1);

    // Already heard by this engine and model: not paid for again unless forced.
    await core.checkTakes(pid, { keys: ['ok'], stt: { engine: 'stt-fake' } });
    expect(sttCalls).toBe(1);
    heardNext = 'كان يا ما كان';
    const r3 = await core.checkTakes(pid, { keys: ['ok'], stt: { engine: 'stt-fake' }, force: true });
    expect(r3[0]?.flags).toEqual([]);
    expect(sttCalls).toBe(2);
    await expect(core.checkTakes(pid, { stt: { engine: 'stt-fake', model: 'nope' } })).rejects.toThrow(/no model/);
  });

  it('keeps MCP speech-to-text within the limits', async () => {
    core.updateProject(pid, { mcpEnabled: false });
    await expect(core.checkTakes(pid, { stt: { engine: 'stt-fake' }, force: true, source: 'mcp' })).rejects.toThrow(
      /not shared/,
    );
    core.updateProject(pid, { mcpEnabled: true });
    core.setAppSettings({ 'mcp.maxSttSecondsPerCall': 2 });
    await expect(core.checkTakes(pid, { stt: { engine: 'stt-fake' }, force: true, source: 'mcp' })).rejects.toThrow(
      /MCP limit per call/,
    );
  });

  it('puts flagged takes first in the review queue and leaves clean approved lines out', async () => {
    const ok = core.getLines(pid, { keys: ['ok'] })[0];
    core.approveTake(core.listTakes(ok?.id ?? '')[0]?.id ?? '');
    expect(core.reviewQueue(pid).map((x) => [x.key, x.flags.length, x.checked])).toEqual([
      ['late', 1, true],
      ['loud', 1, true],
    ]);
    expect(core.reviewQueue(pid, 'unchecked')).toEqual([]);
    expect(core.reviewQueue(pid)[0]?.take).not.toHaveProperty('file');
    const w = await core.waveform(core.reviewQueue(pid)[0]?.take.id ?? '', 50);
    expect(w.peaks).toHaveLength(50);
    expect(w.durationMs).toBe(2600);
  });
});

describe('speech-to-text adapters (mocked HTTP)', () => {
  const audio = { data: Buffer.from('RIFF'), mime: 'audio/wav', name: 'take.wav' };
  const capture = (reply: Response) => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return reply.clone();
    });
    return calls;
  };
  afterEach(() => vi.unstubAllGlobals());

  it('ElevenLabs Scribe: multipart with word timestamps; keeps only words', async () => {
    const calls = capture(
      Response.json({
        text: 'كان يا',
        words: [
          { text: 'كان', type: 'word', start: 0, end: 0.3, logprob: 0 },
          { text: ' ', type: 'spacing', start: 0.3, end: 0.35, logprob: 0 },
          { text: 'يا', type: 'word', start: 0.35, end: 0.5, logprob: 0 },
        ],
      }),
    );
    const r = await core.elevenlabsStt.transcribe('k1', 'scribe_v2', audio, 'ar');
    expect(r).toEqual({
      text: 'كان يا',
      words: [
        { word: 'كان', start: 0, end: 0.3 },
        { word: 'يا', start: 0.35, end: 0.5 },
      ],
    });
    expect(calls[0]?.url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.['xi-api-key']).toBe('k1');
    const fd = calls[0]?.init.body as FormData;
    expect([fd.get('model_id'), fd.get('language_code'), fd.get('timestamps_granularity')]).toEqual([
      'scribe_v2',
      'ar',
      'word',
    ]);
    expect((fd.get('file') as File).name).toBe('take.wav');
  });

  it('ElevenLabs out of credits rests the key', async () => {
    capture(new Response(JSON.stringify({ detail: { status: 'quota_exceeded', message: 'no' } }), { status: 401 }));
    const e = await core.elevenlabsStt.transcribe('k', 'scribe_v2', audio).catch((x) => x);
    expect(e).toMatchObject({ quota: true, auth: false });
  });

  it('ElevenLabs restricted key without speech_to_text rests only that model, not text-to-speech', async () => {
    capture(
      new Response(
        JSON.stringify({
          detail: {
            status: 'missing_permissions',
            message: 'The API key you used is missing the permission speech_to_text to execute this operation.',
          },
        }),
        { status: 401 },
      ),
    );
    const e = await core.elevenlabsStt.transcribe('k', 'scribe_v2', audio).catch((x) => x);
    expect(e).toMatchObject({ scope: true, auth: false, quota: false });
    expect(core.classifyFailure(e).kind).toBe('scope');
  });

  it('OpenAI: whisper-1 asks for word timestamps; gpt-transcribe sends no language', async () => {
    let calls = capture(Response.json({ text: 'كان', words: [{ word: 'كان', start: 0, end: 0.4 }] }));
    expect(await core.openaiStt.transcribe('sk', 'whisper-1', audio, 'ar')).toEqual({
      text: 'كان',
      words: [{ word: 'كان', start: 0, end: 0.4 }],
    });
    let fd = calls[0]?.init.body as FormData;
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.Authorization).toBe('Bearer sk');
    expect([fd.get('response_format'), fd.getAll('timestamp_granularities[]'), fd.get('language')]).toEqual([
      'verbose_json',
      ['word'],
      'ar',
    ]);
    calls = capture(Response.json({ text: 'كان' }));
    expect(await core.openaiStt.transcribe('sk', 'gpt-transcribe', audio, 'ar')).toEqual({ text: 'كان' });
    fd = calls[0]?.init.body as FormData;
    expect([fd.get('model'), fd.get('response_format'), fd.get('language'), fd.get('prompt')]).toEqual([
      'gpt-transcribe',
      'json',
      null,
      null,
    ]);
    capture(new Response(JSON.stringify({ error: { code: 'insufficient_quota', message: 'x' } }), { status: 429 }));
    expect(await core.openaiStt.transcribe('sk', 'gpt-transcribe', audio).catch((x) => x)).toMatchObject({
      quota: true,
    });
  });
});
