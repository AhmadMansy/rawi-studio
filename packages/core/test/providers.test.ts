import { afterEach, describe, expect, it, vi } from 'vitest';
import { signV4 } from '../src/providers/aws.ts';
import { azureSsml } from '../src/providers/azure.ts';
import { googleFailure, splitKey } from '../src/providers/http.ts';
import { PROVIDERS } from '../src/providers/index.ts';
import { minimax, minimaxError } from '../src/providers/minimax.ts';
import { openai } from '../src/providers/openai.ts';
import { voxarium } from '../src/providers/voxarium.ts';

type Call = { url: string; init: RequestInit };

function mockFetch(reply: (c: Call) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const c = { url: String(url), init };
    calls.push(c);
    return reply(c);
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.VOXARIUM_API_URL;
  delete process.env.VOXARIUM_API_TOKEN;
});

describe('providers', () => {
  it('registers every adapter once, with defaults', () => {
    const ids = PROVIDERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining([
        'gemini',
        'elevenlabs',
        'azure',
        'google-cloud',
        'openai',
        'polly',
        'cartesia',
        'fish',
        'minimax',
        'voxarium',
        'voicestudio',
        'openai-compatible',
        'deepgram',
        'inworld',
      ]),
    );
    for (const p of PROVIDERS) expect(p.defaultModel, p.id).toBeTruthy();
  });

  it('signs AWS requests like the SigV4 reference example', () => {
    // AWS documentation example (IAM ListUsers, 2015-08-30T12:36:00Z).
    const h = signV4({
      method: 'GET',
      url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08',
      region: 'us-east-1',
      service: 'iam',
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
      now: new Date('2015-08-30T12:36:00Z'),
    });
    expect(h.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7',
    );
    expect(h.host).toBeUndefined();
  });

  it('splits multi-part keys and keeps ":" inside the secret', () => {
    expect(splitKey('X', 'eastus:abc', 2, '')).toEqual(['eastus', 'abc']);
    expect(splitKey('X', 'us-east-1:AKIA:se:cret', 3, '')).toEqual(['us-east-1', 'AKIA', 'se:cret']);
    expect(() => splitKey('X', 'nocolon', 2, 'region:key')).toThrow(/region:key/);
  });

  it('builds Azure SSML with escaping, style and rate', () => {
    const s = azureSsml('أهلًا <طفل> & "مرحبا"', 'ar-EG-SalmaNeural', { style: 'cheerful', speed: 0.9 });
    expect(s).toContain('xml:lang="ar-EG"');
    expect(s).toContain('<voice name="ar-EG-SalmaNeural"><mstts:express-as style="cheerful"><prosody rate="0.9">');
    expect(s).toContain('&lt;طفل&gt; &amp; &quot;مرحبا&quot;');
  });

  it('maps MiniMax status codes to auth, quota and model errors', () => {
    expect(minimaxError(1004).auth).toBe(true);
    expect(minimaxError(1008)).toMatchObject({ quota: true, status: 402 });
    expect(minimaxError(1002)).toMatchObject({ quota: true, retryAfterMs: 20_000 });
    expect(minimaxError(2069).status).toBe(404);
  });

  it('decodes MiniMax hex audio and raises errors sent with HTTP 200', async () => {
    const calls = mockFetch(
      () => new Response(JSON.stringify({ data: { audio: '494433' }, base_resp: { status_code: 0 } }), { status: 200 }),
    );
    const r = await minimax.synthesize('k', { text: 'مرحبا', model: 'speech-2.8-hd', voice: 'v' });
    expect(r.audio.toString('latin1')).toBe('ID3');
    expect(JSON.parse(String(calls[0]?.init.body)).language_boost).toBe('Arabic');
    mockFetch(
      () => new Response(JSON.stringify({ base_resp: { status_code: 1008, status_msg: 'insufficient balance' } })),
    );
    await expect(minimax.synthesize('k', { text: 'x', model: 'm', voice: 'v' })).rejects.toMatchObject({ quota: true });
  });

  it('sends OpenAI instructions only to models that take them, and spots spent credit', async () => {
    const calls = mockFetch(() => new Response(new Uint8Array([1, 2, 3])));
    await openai.synthesize('sk', { text: 'hi', model: 'gpt-4o-mini-tts', voice: 'marin', style: 'warm' });
    await openai.synthesize('sk', { text: 'hi', model: 'tts-1', voice: 'alloy', style: 'warm' });
    expect(JSON.parse(String(calls[0]?.init.body)).instructions).toBe('warm');
    expect(JSON.parse(String(calls[1]?.init.body)).instructions).toBeUndefined();
    mockFetch(
      () =>
        new Response(
          JSON.stringify({ error: { message: 'Credit balance exhausted', code: 'credit_balance_exhausted' } }),
          {
            status: 429,
          },
        ),
    );
    await expect(openai.synthesize('sk', { text: 'hi', model: 'tts-1', voice: 'alloy' })).rejects.toMatchObject({
      quota: true,
      retryAfterMs: 3_600_000,
    });
  });

  it('reads Google errors: invalid key is auth, a daily quota rests an hour', async () => {
    const bad = await googleFailure(
      'G',
      new Response(
        JSON.stringify({ error: { code: 400, message: 'API key not valid.', status: 'INVALID_ARGUMENT' } }),
        {
          status: 400,
        },
      ),
    );
    expect(bad).toMatchObject({ auth: true, quota: false });
    expect(bad.message).toBe('G HTTP 400: API key not valid.');
    const day = await googleFailure(
      'G',
      new Response(
        '{"error":{"status":"RESOURCE_EXHAUSTED","details":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel"},{"retryDelay":"20s"}]}}',
        {
          status: 429,
        },
      ),
    );
    expect(day).toMatchObject({ quota: true, retryAfterMs: 3_600_000 });
  });

  it('finds Voxarium from the environment and needs no key', async () => {
    expect(voxarium.needsKey).toBe(false);
    process.env.VOXARIUM_API_URL = 'http://127.0.0.1:7849/';
    process.env.VOXARIUM_API_TOKEN = 'vx_test';
    const calls = mockFetch(
      () => new Response(JSON.stringify({ audio_base64: Buffer.from('RIFF').toString('base64'), model: 'kokoro' })),
    );
    const r = await voxarium.synthesize('', { text: 'hi', model: 'active', voice: '', style: 'calm' });
    expect(calls[0]?.url).toBe('http://127.0.0.1:7849/v1/speak');
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.Authorization).toBe('Bearer vx_test');
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body).toMatchObject({ text: 'hi', instruction: 'calm', format: 'wav', save: false });
    expect(body.model).toBeUndefined();
    expect(r.model).toBe('kokoro');
  });
});
