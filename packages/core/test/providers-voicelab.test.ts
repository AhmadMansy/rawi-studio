import { afterEach, describe, expect, it, vi } from 'vitest';
import { cartesia } from '../src/providers/cartesia.ts';
import { deepgram } from '../src/providers/deepgram.ts';
import { designText, elevenlabs } from '../src/providers/elevenlabs.ts';
import { fish } from '../src/providers/fish.ts';
import { sniffAudio } from '../src/providers/http.ts';
import { inworld } from '../src/providers/inworld.ts';
import { pickAsset } from '../src/providers/local-app.ts';
import { minimax, newVoiceId } from '../src/providers/minimax.ts';
import { openaiCompatible, parseEndpoint } from '../src/providers/openai-compatible.ts';
import type { AudioInput } from '../src/providers/types.ts';
import { voicestudio, voicestudioApp } from '../src/providers/voicestudio.ts';

type Call = { url: string; init: RequestInit };

function mockFetch(reply: (c: Call, i: number) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const c = { url: String(url), init };
    calls.push(c);
    return reply(c, calls.length - 1);
  });
  return calls;
}

const json = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
const hdr = (c: Call | undefined) => (c?.init.headers ?? {}) as Record<string, string>;
const body = (c: Call | undefined) => JSON.parse(String(c?.init.body)) as Record<string, unknown>;
const form = (c: Call | undefined) => c?.init.body as FormData;

const WAV = Buffer.from('RIFF\0\0\0\0WAVEfmt ', 'latin1');
const MP3 = Buffer.from('ID3\x04\0\0', 'latin1');
const clip = (name = 'a.wav'): AudioInput => ({ data: WAV, mime: 'audio/wav', name });

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.RAWI_VOICESTUDIO_URL;
  delete process.env.RAWI_VOICESTUDIO_KEY;
});

describe('ElevenLabs voice lab, sound effects and music', () => {
  it('declares the new capabilities and default models', () => {
    expect(elevenlabs.capabilities).toEqual(
      expect.arrayContaining(['voiceDesign', 'voiceClone', 'soundEffects', 'music']),
    );
    expect(elevenlabs.about).toMatchObject({ sfxModel: 'eleven_text_to_sound_v2', musicModel: 'music_v1' });
  });

  it('designs voices: pads short preview text to 100 chars, or asks for generated text', async () => {
    expect(designText('مرحبا').length).toBeGreaterThanOrEqual(100);
    const calls = mockFetch(() =>
      json({
        previews: [
          {
            audio_base_64: MP3.toString('base64'),
            generated_voice_id: 'g1',
            media_type: 'audio/mpeg',
            duration_secs: 2.5,
          },
        ],
        text: 'x',
      }),
    );
    const out = await elevenlabs.designVoice?.('xi', {
      description: 'warm old storyteller',
      text: 'كان يا ما كان',
      seed: 3,
    });
    expect(calls[0]?.url).toBe('https://api.elevenlabs.io/v1/text-to-voice/design?output_format=mp3_44100_128');
    expect(hdr(calls[0])['xi-api-key']).toBe('xi');
    const b = body(calls[0]);
    expect(b).toMatchObject({
      voice_description: 'warm old storyteller',
      model_id: 'eleven_multilingual_ttv_v2',
      seed: 3,
    });
    expect(String(b.text).length).toBeGreaterThanOrEqual(100);
    expect(out?.[0]).toMatchObject({ previewId: 'g1', mime: 'audio/mpeg', ext: 'mp3', durationMs: 2500 });
    expect(out?.[0]?.audio.equals(MP3)).toBe(true);

    await elevenlabs.designVoice?.('xi', { description: 'a robot', model: 'eleven_ttv_v3' });
    expect(body(calls[1])).toMatchObject({ auto_generate_text: true, model_id: 'eleven_ttv_v3' });
    expect(body(calls[1]).text).toBeUndefined();
  });

  it('saves a designed voice', async () => {
    const calls = mockFetch(() => json({ voice_id: 'v9', name: 'Hakawati', category: 'generated' }));
    const v = await elevenlabs.saveDesignedVoice?.('xi', { previewId: 'g1', name: 'Hakawati', description: 'warm' });
    expect(calls[0]?.url).toBe('https://api.elevenlabs.io/v1/text-to-voice');
    expect(body(calls[0])).toEqual({ voice_name: 'Hakawati', voice_description: 'warm', generated_voice_id: 'g1' });
    expect(v).toMatchObject({ id: 'v9', name: 'Hakawati', category: 'generated' });
  });

  it('clones with a multipart upload of every file', async () => {
    const calls = mockFetch(() => json({ voice_id: 'c1', requires_verification: false }));
    const v = await elevenlabs.cloneVoice?.('xi', {
      name: 'Narrator',
      files: [clip('a.wav'), clip('b.wav')],
      removeNoise: true,
      language: 'ar',
    });
    expect(calls[0]?.url).toBe('https://api.elevenlabs.io/v1/voices/add');
    expect(hdr(calls[0])['Content-Type']).toBeUndefined(); // fetch sets the multipart boundary
    const f = form(calls[0]);
    expect(f.get('name')).toBe('Narrator');
    expect(f.getAll('files')).toHaveLength(2);
    expect(f.get('remove_background_noise')).toBe('true');
    expect(JSON.parse(String(f.get('labels')))).toEqual({ language: 'ar' });
    expect(v).toMatchObject({ id: 'c1', category: 'cloned', language: 'ar' });
  });

  it('deletes a voice', async () => {
    const calls = mockFetch(() => json({ status: 'ok' }));
    await elevenlabs.deleteVoice?.('xi', 'v 1');
    expect(calls[0]?.url).toBe('https://api.elevenlabs.io/v1/voices/v%201');
    expect(calls[0]?.init.method).toBe('DELETE');
  });

  it('makes sound effects within the documented limits', async () => {
    const calls = mockFetch(() => new Response(new Uint8Array(MP3)));
    const r = await elevenlabs.soundEffect?.('xi', {
      prompt: 'a wooden door creaks',
      durationSeconds: 45,
      promptInfluence: 2,
      loop: true,
    });
    expect(calls[0]?.url).toBe('https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128');
    expect(body(calls[0])).toEqual({
      text: 'a wooden door creaks',
      model_id: 'eleven_text_to_sound_v2',
      duration_seconds: 30,
      prompt_influence: 1,
      loop: true,
    });
    expect(r).toMatchObject({ mime: 'audio/mpeg', ext: 'mp3', model: 'eleven_text_to_sound_v2', chars: 20 });
  });

  it('makes music with a length in milliseconds and no vocals on request', async () => {
    const calls = mockFetch(() => new Response(new Uint8Array(MP3)));
    const r = await elevenlabs.music?.('xi', { prompt: 'calm oud', durationSeconds: 1, instrumental: true });
    expect(calls[0]?.url).toBe('https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128');
    expect(body(calls[0])).toEqual({
      prompt: 'calm oud',
      model_id: 'music_v1',
      music_length_ms: 3000,
      force_instrumental: true,
    });
    expect(r?.chars).toBe(8);
  });

  it('maps failures: bad key, spent credit, restricted key', async () => {
    mockFetch(() => json({ detail: { status: 'invalid_api_key', message: 'Invalid' } }, 401));
    await expect(elevenlabs.soundEffect?.('xi', { prompt: 'x' })).rejects.toMatchObject({ auth: true, quota: false });
    mockFetch(() => json({ detail: { status: 'quota_exceeded', message: 'No credits' } }, 401));
    await expect(elevenlabs.music?.('xi', { prompt: 'x' })).rejects.toMatchObject({
      quota: true,
      auth: false,
      retryAfterMs: 3_600_000,
    });
    mockFetch(() => json({ detail: { status: 'missing_permissions', message: 'no voices_write' } }, 401));
    await expect(elevenlabs.cloneVoice?.('xi', { name: 'n', files: [clip()] })).rejects.toMatchObject({
      scope: true,
      auth: false,
    });
  });
});

describe('Cartesia cloning', () => {
  it('uploads one clip with the version header and needs the language', async () => {
    const calls = mockFetch(() => json({ id: 'cv1', name: 'N', description: '', language: 'ar' }));
    await expect(cartesia.cloneVoice?.('sk', { name: 'N', files: [clip()] })).rejects.toThrow(/language/);
    const v = await cartesia.cloneVoice?.('sk', { name: 'N', files: [clip('a.wav'), clip('b.wav')], language: 'ar' });
    expect(calls[0]?.url).toBe('https://api.cartesia.ai/voices/clone');
    expect(hdr(calls[0])).toMatchObject({ Authorization: 'Bearer sk', 'Cartesia-Version': '2026-08-14' });
    expect(hdr(calls[0])['Content-Type']).toBeUndefined();
    const f = form(calls[0]);
    expect(f.getAll('clip')).toHaveLength(1);
    expect(f.get('language')).toBe('ar');
    expect(v).toMatchObject({ id: 'cv1', category: 'cloned', language: 'ar' });
  });

  it('deletes a voice and maps a bad key to auth', async () => {
    const calls = mockFetch(() => new Response(null, { status: 204 }));
    await cartesia.deleteVoice?.('sk', 'cv1');
    expect(calls[0]).toMatchObject({ url: 'https://api.cartesia.ai/voices/cv1' });
    expect(calls[0]?.init.method).toBe('DELETE');
    mockFetch(() => json({ error: 'Invalid API key' }, 401));
    await expect(cartesia.deleteVoice?.('sk', 'cv1')).rejects.toMatchObject({ auth: true });
  });
});

describe('MiniMax cloning and design', () => {
  it('makes voice ids MiniMax accepts', () => {
    for (const name of ['راوي', 'Narrator One', 'x']) {
      const id = newVoiceId(name);
      expect(id).toMatch(/^[A-Za-z][A-Za-z0-9_-]{7,255}$/);
      expect(id).not.toMatch(/[-_]$/);
    }
  });

  it('uploads, then clones with the int64 file id untouched', async () => {
    const calls = mockFetch((_c, i) =>
      i === 0
        ? new Response(
            '{"file":{"file_id":123456789012345678901,"purpose":"voice_clone"},"base_resp":{"status_code":0}}',
          )
        : json({ demo_audio: '', base_resp: { status_code: 0, status_msg: 'success' } }),
    );
    const v = await minimax.cloneVoice?.('mm', { name: 'Hakim', files: [clip()], removeNoise: true, language: 'ar' });
    expect(calls[0]?.url).toBe('https://api.minimax.io/v1/files/upload');
    expect(form(calls[0]).get('purpose')).toBe('voice_clone');
    expect(form(calls[0]).get('file')).toBeInstanceOf(Blob);
    expect(calls[1]?.url).toBe('https://api.minimax.io/v1/voice_clone');
    expect(String(calls[1]?.init.body)).toContain('"file_id":123456789012345678901,');
    expect(body(calls[1])).toMatchObject({ need_noise_reduction: true, language_boost: 'Arabic', voice_id: v?.id });
    expect(v).toMatchObject({ name: 'Hakim', category: 'cloned' });
  });

  it('treats "no cloning permission" as a missing permission, not a bad key', async () => {
    mockFetch((_c, i) =>
      i === 0
        ? new Response('{"file":{"file_id":1},"base_resp":{"status_code":0}}')
        : json({ base_resp: { status_code: 2038, status_msg: 'no cloning permission' } }),
    );
    await expect(minimax.cloneVoice?.('mm', { name: 'n', files: [clip()] })).rejects.toMatchObject({
      scope: true,
      auth: false,
    });
  });

  it('designs one voice from a prompt with an Arabic preview line', async () => {
    const calls = mockFetch(() =>
      json({ voice_id: 'ttv-voice-1', trial_audio: MP3.toString('hex'), base_resp: { status_code: 0 } }),
    );
    const out = await minimax.designVoice?.('mm', { description: 'صوت راوٍ دافئ' });
    expect(calls[0]?.url).toBe('https://api.minimax.io/v1/voice_design');
    const b = body(calls[0]);
    expect(b.prompt).toBe('صوت راوٍ دافئ');
    expect(String(b.preview_text)).toMatch(/[؀-ۿ]/);
    expect(out).toHaveLength(1);
    expect(out?.[0]).toMatchObject({ previewId: 'ttv-voice-1', mime: 'audio/mpeg', ext: 'mp3' });
    const saved = await minimax.saveDesignedVoice?.('mm', { previewId: 'ttv-voice-1', name: 'Rawi', description: 'd' });
    expect(saved).toMatchObject({ id: 'ttv-voice-1', name: 'Rawi', category: 'designed' });
    expect(calls).toHaveLength(1); // nothing to call: the voice already exists
  });

  it('deletes a voice, trying the other voice type on invalid input', async () => {
    const calls = mockFetch((_c, i) =>
      json({ base_resp: i === 0 ? { status_code: 2013, status_msg: 'invalid' } : { status_code: 0 } }),
    );
    await minimax.deleteVoice?.('mm', 'rawiabc12345');
    expect(calls.map((c) => body(c).voice_type)).toEqual(['voice_cloning', 'voice_generation']);
    expect(calls[0]?.url).toBe('https://api.minimax.io/v1/delete_voice');
  });
});

describe('Fish Audio cloning and design', () => {
  it('creates a private model from the samples', async () => {
    const calls = mockFetch(() => json({ _id: 'm1', title: 'N', languages: ['ar'], state: 'trained' }, 201));
    const v = await fish.cloneVoice?.('fk', { name: 'N', files: [clip('a.wav'), clip('b.wav')], removeNoise: false });
    expect(calls[0]?.url).toBe('https://api.fish.audio/model');
    expect(hdr(calls[0]).Authorization).toBe('Bearer fk');
    const f = form(calls[0]);
    expect([f.get('type'), f.get('train_mode'), f.get('visibility'), f.get('title')]).toEqual([
      'tts',
      'fast',
      'private',
      'N',
    ]);
    expect(f.getAll('voices')).toHaveLength(2);
    expect(f.get('enhance_audio_quality')).toBe('false');
    expect(v).toMatchObject({ id: 'm1', language: 'ar', category: 'mine' });
  });

  it('designs candidates, then saves the chosen one as a model', async () => {
    const calls = mockFetch((_c, i) =>
      i === 0
        ? json({
            candidates: [
              { id: 'c', index: 1, audio_base64: WAV.toString('base64'), sample_rate: 44100, duration_ms: 900 },
              { id: 'c', index: 0, audio_base64: WAV.toString('base64'), sample_rate: 44100, duration_ms: 800 },
            ],
          })
        : json({ _id: 'm2', title: 'Designed' }, 201),
    );
    const out = await fish.designVoice?.('fk', { description: 'calm narrator', text: 'x'.repeat(400), language: 'en' });
    expect(calls[0]?.url).toBe('https://api.fish.audio/v1/voice-design');
    expect(hdr(calls[0]).model).toBe('voice-design-1');
    const b = body(calls[0]);
    expect(b).toMatchObject({ instruction: 'calm narrator', language: 'en', n: 3 });
    expect(String(b.reference_text)).toHaveLength(150);
    expect(out?.map((d) => d.durationMs)).toEqual([800, 900]);
    expect(new Set(out?.map((d) => d.previewId)).size).toBe(2);
    const v = await fish.saveDesignedVoice?.('fk', {
      previewId: out?.[0]?.previewId ?? '',
      name: 'Designed',
      description: 'calm narrator',
    });
    expect(calls[1]?.url).toBe('https://api.fish.audio/model');
    expect(form(calls[1]).getAll('voices')).toHaveLength(1);
    expect(form(calls[1]).get('texts')).toBe('x'.repeat(150));
    expect(v?.id).toBe('m2');
    await expect(fish.saveDesignedVoice?.('fk', { previewId: 'gone', name: 'n', description: 'd' })).rejects.toThrow(
      /Design it again/,
    );
  });

  it('saves a candidate designed in another process from the kept preview and state', async () => {
    const calls = mockFetch(() => json({ _id: 'm3', title: 'Later' }, 201));
    const v = await fish.saveDesignedVoice?.('fk', {
      previewId: 'from-yesterday',
      name: 'Later',
      description: 'calm',
      preview: { audio: WAV, mime: 'audio/wav' },
      state: { text: 'hello there', signature: 'sig-1' },
    });
    const f = form(calls[0]);
    expect(f.getAll('voices')).toHaveLength(1);
    expect(f.get('texts')).toBe('hello there');
    expect(f.get('voice_design_signatures')).toBe('sig-1');
    expect(v?.id).toBe('m3');
  });

  it('sends a clone transcript only when it pairs with a single recording', async () => {
    const calls = mockFetch(() => json({ _id: 'm4', title: 'T' }, 201));
    await fish.cloneVoice?.('fk', { name: 'T', files: [clip('a.wav')], transcript: 'one two' });
    await fish.cloneVoice?.('fk', { name: 'T', files: [clip('a.wav'), clip('b.wav')], transcript: 'one two' });
    expect(form(calls[0]).get('texts')).toBe('one two');
    expect(form(calls[1]).get('texts')).toBeNull();
  });

  it('deletes a model and maps no credit to quota', async () => {
    const calls = mockFetch(() => new Response(null, { status: 200 }));
    await fish.deleteVoice?.('fk', 'm1');
    expect(calls[0]?.url).toBe('https://api.fish.audio/model/m1');
    expect(calls[0]?.init.method).toBe('DELETE');
    mockFetch(() => json({ status: 402, message: 'No payment' }, 402));
    await expect(fish.designVoice?.('fk', { description: 'x' })).rejects.toMatchObject({ quota: true, auth: false });
  });
});

describe('OpenAI-compatible endpoint', () => {
  it('reads the endpoint and optional key from the "key"', () => {
    expect(parseEndpoint('X', 'http://127.0.0.1:8880/v1/')).toEqual({ base: 'http://127.0.0.1:8880/v1', apiKey: '' });
    expect(parseEndpoint('X', 'https://tts.example.com:8443/v1|sk-a:b')).toEqual({
      base: 'https://tts.example.com:8443/v1',
      apiKey: 'sk-a:b',
    });
    expect(() => parseEndpoint('X', 'not a url')).toThrow(/http:\/\/127\.0\.0\.1/);
    expect(() => parseEndpoint('X', 'ftp://host/v1')).toThrow();
  });

  it('posts the OpenAI speech shape and detects the audio format', async () => {
    const calls = mockFetch(() => new Response(new Uint8Array(WAV), { headers: { 'content-type': 'audio/wav' } }));
    const r = await openaiCompatible.synthesize('http://127.0.0.1:8880/v1|secret', {
      text: 'hello',
      model: 'kokoro',
      voice: 'af_bella',
      style: 'warm',
      settings: { speed: 9 },
    });
    expect(calls[0]?.url).toBe('http://127.0.0.1:8880/v1/audio/speech');
    expect(hdr(calls[0]).Authorization).toBe('Bearer secret');
    expect(body(calls[0])).toEqual({
      model: 'kokoro',
      input: 'hello',
      voice: 'af_bella',
      response_format: 'mp3',
      instructions: 'warm',
      speed: 4,
    });
    expect(r).toMatchObject({ mime: 'audio/wav', ext: 'wav', chars: 5 });
    await openaiCompatible.synthesize('http://127.0.0.1:8880/v1', { text: 'x', model: 'tts-1', voice: 'alloy' });
    expect(hdr(calls[1]).Authorization).toBeUndefined();
  });

  it('lists voices from strings or objects, and falls back to free text', async () => {
    const calls = mockFetch((c) =>
      c.url.endsWith('/models')
        ? json({ data: [{ id: 'tts-1' }, { id: 'whisper-1' }, { id: 'omnivoice', voicestudio: { kind: 'tts' } }] })
        : json({
            voices: [{ id: 'af_bella', name: 'af_bella' }, 'am_adam', { voice_id: 'p1', name: 'Me', type: 'profile' }],
          }),
    );
    expect((await openaiCompatible.listModels('http://h:1/v1')).map((m) => m.id)).toEqual(['tts-1', 'omnivoice']);
    const voices = await openaiCompatible.listVoices('http://h:1/v1', 'a');
    expect(voices.map((v) => v.id)).toEqual(['af_bella', 'am_adam']);
    expect(calls[1]?.url).toBe('http://h:1/v1/audio/voices');
    mockFetch(() => new Response('Not Found', { status: 404 }));
    expect(await openaiCompatible.listVoices('http://h:1/v1')).toEqual([]);
    expect(await openaiCompatible.listModels('http://h:1/v1')).toEqual([]);
  });

  it('separates a wrong key, a busy server and a server that is down', async () => {
    mockFetch(() => json({ error: { message: 'bad key' } }, 401));
    await expect(openaiCompatible.verifyKey?.('http://h:1/v1|k')).rejects.toMatchObject({ auth: true });
    mockFetch(() => json({ error: { message: 'busy' } }, 429));
    await expect(
      openaiCompatible.synthesize('http://h:1/v1', { text: 'x', model: 'm', voice: 'v' }),
    ).rejects.toMatchObject({ quota: true });
    mockFetch(() => json({ detail: 'model not installed' }, 409));
    await expect(
      openaiCompatible.synthesize('http://h:1/v1', { text: 'x', model: 'm', voice: 'v' }),
    ).rejects.toMatchObject({ quota: false, auth: false, status: 409 });
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    await expect(
      openaiCompatible.synthesize('http://h:1/v1', { text: 'x', model: 'm', voice: 'v' }),
    ).rejects.toMatchObject({ status: 503, auth: false });
  });
});

describe('VoiceStudio (local)', () => {
  it('needs no key and is local', () => {
    expect(voicestudio.needsKey).toBe(false);
    expect(voicestudio.about?.local).toBe(true);
    expect(voicestudio.local?.downloadPage).toBe('https://voicestudio.sh/download');
  });

  it('speaks through the OpenAI-compatible route with its own extensions', async () => {
    process.env.RAWI_VOICESTUDIO_URL = 'http://127.0.0.1:3999/v1/';
    const calls = mockFetch(() => new Response(new Uint8Array(WAV), { headers: { 'content-type': 'audio/wav' } }));
    const r = await voicestudio.synthesize('', {
      text: 'مرحبا',
      model: 'tts-1',
      voice: '',
      style: 'calm',
      settings: { languageCode: 'ar', seed: 5 },
    });
    expect(calls[0]?.url).toBe('http://127.0.0.1:3999/v1/audio/speech');
    expect(hdr(calls[0]).Authorization).toBe('Bearer local');
    expect(body(calls[0])).toEqual({
      model: 'tts-1',
      input: 'مرحبا',
      voice: 'default',
      response_format: 'wav',
      instruct: 'calm',
      language: 'ar',
      seed: 5,
    });
    expect(r.ext).toBe('wav');
  });

  it('reports ready from /health, and stopped or missing when nothing answers', async () => {
    const calls = mockFetch(() => json({ status: 'ok', device: 'cpu', version: '0.6.0' }));
    expect(await voicestudioApp.status()).toMatchObject({ state: 'ready', version: '0.6.0' });
    expect(calls[0]?.url).toBe('http://127.0.0.1:3900/health');
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    expect(['stopped', 'missing']).toContain((await voicestudioApp.status()).state);
    await expect(voicestudio.verifyKey?.('')).rejects.toMatchObject({ auth: false });
  });

  it('clones into a profile and deletes it', async () => {
    const calls = mockFetch((c) =>
      c.init.method === 'DELETE'
        ? json({ deleted: 'ab12cd34' })
        : json({ id: 'ab12cd34', name: 'Me', language: 'Auto' }),
    );
    const v = await voicestudio.cloneVoice?.('', { name: 'Me', files: [clip()] });
    expect(calls[0]?.url).toBe('http://127.0.0.1:3900/profiles');
    expect([form(calls[0]).get('kind'), form(calls[0]).get('language')]).toEqual(['clone', 'Auto']);
    expect(form(calls[0]).get('ref_audio')).toBeInstanceOf(Blob);
    expect(v).toMatchObject({ id: 'ab12cd34', name: 'Me', category: 'cloned', language: undefined });
    await voicestudio.deleteVoice?.('', 'ab12cd34');
    expect(calls[1]?.url).toBe('http://127.0.0.1:3900/profiles/ab12cd34');
  });

  it('designs from a description with several seeds and saves the chosen one', async () => {
    const calls = mockFetch((c) => {
      if (c.url.endsWith('/design/describe')) return json({ attrs: { Gender: 'male' }, instruct: 'male, low pitch' });
      if (c.url.endsWith('/profiles')) return json({ id: 'd1', name: 'Deep' });
      return new Response(new Uint8Array(WAV));
    });
    const out = await voicestudio.designVoice?.('', { description: 'deep male voice' });
    expect(body(calls[0])).toEqual({ description: 'deep male voice' });
    const speechCalls = calls.filter((c) => c.url.endsWith('/v1/audio/speech'));
    expect(speechCalls.map((c) => body(c).seed)).toEqual([42, 7, 1234]);
    expect(body(speechCalls[0])).toMatchObject({ instruct: 'male, low pitch', voice: 'default', model: 'omnivoice' });
    expect(out).toHaveLength(3);
    const saved = await voicestudio.saveDesignedVoice?.('', {
      previewId: out?.[1]?.previewId ?? '',
      name: 'Deep',
      description: 'deep male voice',
    });
    const f = form(calls.at(-1));
    expect([f.get('kind'), f.get('seed'), f.get('instruct')]).toEqual(['design', '7', 'male, low pitch']);
    expect(JSON.parse(String(f.get('vd_states')))).toEqual({ Gender: 'male' });
    expect(saved).toMatchObject({ id: 'd1', category: 'designed' });
  });

  it('picks the Windows installer for this architecture', () => {
    const assets = [{ name: 'VoiceStudio-0.6.0-win-arm64.exe' }, { name: 'VoiceStudio-0.6.0-win-x64.exe' }];
    expect(pickAsset(assets, 'win32', 'x64')?.name).toBe('VoiceStudio-0.6.0-win-x64.exe');
    expect(pickAsset(assets, 'win32', 'arm64')?.name).toBe('VoiceStudio-0.6.0-win-arm64.exe');
  });
});

describe('Deepgram', () => {
  it('sends Aura-2 and Flux voices to their own endpoints with a Token header', async () => {
    const calls = mockFetch(() => new Response(new Uint8Array(MP3), { headers: { 'dg-char-count': '7' } }));
    const r = await deepgram.synthesize('dg', { text: 'hello!!', model: 'aura-2', voice: 'aura-2-thalia-en' });
    expect(calls[0]?.url).toBe('https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=mp3');
    expect(hdr(calls[0]).Authorization).toBe('Token dg');
    expect(body(calls[0])).toEqual({ text: 'hello!!' });
    expect(r).toMatchObject({ model: 'aura-2', chars: 7, mime: 'audio/mpeg' });
    await deepgram.synthesize('dg', { text: 'hi', model: 'flux', voice: 'flux-sienna-en', settings: { speed: 3 } });
    expect(calls[1]?.url).toBe('https://api.deepgram.com/v2/speak?model=flux-sienna-en&encoding=mp3&speed=1.5');
  });

  it('lists voices from /v1/models', async () => {
    mockFetch(() =>
      json({
        stt: [{ name: 'nova-3' }],
        tts: [
          {
            name: 'thalia',
            canonical_name: 'aura-2-thalia-en',
            architecture: 'aura-2',
            languages: ['en', 'en-US'],
            metadata: { accent: 'American', tags: ['feminine', 'clear'], sample: 'https://x/s.wav' },
          },
        ],
      }),
    );
    expect(await deepgram.listVoices('dg')).toEqual([
      {
        id: 'aura-2-thalia-en',
        name: 'Thalia',
        description: 'clear',
        gender: 'feminine',
        accent: 'American',
        language: 'en',
        previewUrl: 'https://x/s.wav',
        category: 'aura-2',
      },
    ]);
  });

  it('maps a bad key to auth and spent credit to quota', async () => {
    mockFetch(() => json({ err_code: 'INVALID_AUTH', err_msg: 'Invalid credentials.' }, 401));
    const e = await deepgram
      .synthesize('dg', { text: 'x', model: 'aura-2', voice: 'aura-2-thalia-en' })
      .catch((x) => x);
    expect(e).toMatchObject({ auth: true, quota: false });
    expect(e.message).toBe('Deepgram HTTP 401: Invalid credentials.');
    mockFetch(() => json({ err_code: 'ASR_PAYMENT_REQUIRED', err_msg: 'Insufficient credits' }, 402));
    await expect(
      deepgram.synthesize('dg', { text: 'x', model: 'aura-2', voice: 'aura-2-thalia-en' }),
    ).rejects.toMatchObject({ quota: true, retryAfterMs: 3_600_000 });
  });
});

describe('Inworld', () => {
  it('synthesizes with Basic auth, steering on TTS-2 and word timings', async () => {
    const calls = mockFetch(() =>
      json({
        audioContent: MP3.toString('base64'),
        usage: { processedCharactersCount: 11, modelId: 'inworld-tts-2' },
        timestampInfo: { wordAlignment: { words: ['مرحبا'], wordStartTimeSeconds: [0.1], wordEndTimeSeconds: [0.6] } },
      }),
    );
    const r = await inworld.synthesize('QmFzZTY0', {
      text: 'مرحبا',
      model: 'inworld-tts-2',
      voice: 'Ashley',
      style: 'warmly [slowly]',
      settings: { speed: 0.2, languageCode: 'ar' },
    });
    expect(calls[0]?.url).toBe('https://api.inworld.ai/tts/v1/voice');
    expect(hdr(calls[0]).Authorization).toBe('Basic QmFzZTY0');
    expect(body(calls[0])).toEqual({
      text: '[warmly slowly] مرحبا',
      voiceId: 'Ashley',
      modelId: 'inworld-tts-2',
      audioConfig: { audioEncoding: 'MP3', speakingRate: 0.5 },
      timestampType: 'WORD',
      language: 'ar',
    });
    expect(r).toMatchObject({ chars: 11, timings: [{ word: 'مرحبا', start: 0.1, end: 0.6 }] });
    await inworld.synthesize('k', { text: 'hi', model: 'inworld-tts-2-flash', voice: 'Ashley', style: 'warm' });
    expect(body(calls[1]).text).toBe('hi');
  });

  it('lists voices page by page, Arabic first', async () => {
    const calls = mockFetch((_c, i) =>
      i === 0
        ? json({
            voices: [{ voiceId: 'Ashley', displayName: 'Ashley', languageCode: 'en-US', source: 'SYSTEM' }],
            nextPageToken: 'p2',
          })
        : json({ voices: [{ voiceId: 'Layla', displayName: 'Layla', languageCode: 'ar-SA', source: 'IVC' }] }),
    );
    const v = await inworld.listVoices('k');
    expect(calls[0]?.url).toBe('https://api.inworld.ai/voices/v1/voices?pageSize=500');
    expect(calls[1]?.url).toContain('pageToken=p2');
    expect(v.map((x) => [x.id, x.category])).toEqual([
      ['Layla', 'mine'],
      ['Ashley', 'system'],
    ]);
  });

  it('maps a bad key to auth and RESOURCE_EXHAUSTED to quota', async () => {
    mockFetch(() => json({ code: 16, message: 'Unauthenticated' }, 401));
    await expect(inworld.verifyKey?.('k')).rejects.toMatchObject({ auth: true });
    mockFetch(() => json({ code: 8, message: 'RESOURCE_EXHAUSTED: rate limit' }, 429, { 'retry-after': '3' }));
    await expect(inworld.synthesize('k', { text: 'x', model: 'inworld-tts-2', voice: 'Ashley' })).rejects.toMatchObject(
      { quota: true, auth: false, retryAfterMs: 3000 },
    );
  });
});

describe('audio sniffing', () => {
  it('recognises the usual containers', () => {
    expect(sniffAudio(WAV).ext).toBe('wav');
    expect(sniffAudio(MP3).ext).toBe('mp3');
    expect(sniffAudio(Buffer.from([0xff, 0xfb, 0x90, 0])).ext).toBe('mp3');
    expect(sniffAudio(Buffer.from([0xff, 0xf1, 0x50, 0])).ext).toBe('aac');
    expect(sniffAudio(Buffer.from('fLaC')).ext).toBe('flac');
    expect(sniffAudio(Buffer.from('OggS')).ext).toBe('ogg');
    expect(sniffAudio(Buffer.from('????'), 'audio/wav; codecs=1').ext).toBe('wav');
  });
});
