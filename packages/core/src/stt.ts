import { localStt } from './local-stt.ts';
import { failure, HOUR, TIMEOUT_MS } from './providers/http.ts';
import type { WordTiming } from './providers/types.ts';

/*
 * Speech-to-text, to hear a take back and compare it with the script. Request shapes checked
 * 2026-12-07 against each provider's API reference:
 *  - ElevenLabs Scribe: POST /v1/speech-to-text (multipart: model_id, file, language_code,
 *    timestamps_granularity=word); words[] with text, type (word | spacing | audio_event),
 *    start, end in seconds. Models on the page: scribe_v2.
 *  - OpenAI: POST /v1/audio/transcriptions. gpt-transcribe is the recommended model (text only;
 *    it takes `languages`, so we let it detect the language). whisper-1 gives word timestamps
 *    (verbose_json + timestamp_granularities[]=word) and shuts down on 2027-02-26.
 * The script is never sent as a prompt: that would bias the transcript toward the script and
 * hide the mistakes we are looking for.
 */

export interface SttResult {
  text: string;
  /** Word timings when the engine gives them (seconds). */
  words?: WordTiming[];
}

export interface SttModel {
  id: string;
  label: string;
  note?: string;
  /** Returns word timings (used as forced alignment for takes without them). */
  words?: boolean;
}

export interface SttEngine {
  id: string;
  label: string;
  /** Whose API keys it uses (a provider id). */
  keyProvider: string;
  /** False for engines that run on this computer. */
  needsKey?: boolean;
  /** Local engines: whether the model's files are on this computer. */
  ready?(model: string): boolean;
  models: SttModel[];
  defaultModel: string;
  transcribe(
    key: string,
    model: string,
    audio: { data: Buffer; mime: string; name: string },
    language?: string,
  ): Promise<SttResult>;
}

/** Runs on this computer: costs nothing, so no usage and no seconds limit. */
export const freeStt = (e: SttEngine) => e.keyProvider === 'local';

const blob = (a: { data: Buffer; mime: string }) => new Blob([new Uint8Array(a.data)], { type: a.mime });

export const elevenlabsStt: SttEngine = {
  id: 'elevenlabs',
  label: 'ElevenLabs Scribe',
  keyProvider: 'elevenlabs',
  models: [{ id: 'scribe_v2', label: 'Scribe v2', note: 'Word timings', words: true }],
  defaultModel: 'scribe_v2',
  async transcribe(key, model, audio, language) {
    const fd = new FormData();
    fd.append('model_id', model);
    fd.append('file', blob(audio), audio.name);
    if (language) fd.append('language_code', language);
    fd.append('timestamps_granularity', 'word');
    fd.append('tag_audio_events', 'false');
    const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
      method: 'POST',
      headers: { 'xi-api-key': key },
      body: fd,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok)
      throw await failure('ElevenLabs Scribe', res, (status, body) =>
        status === 402 || /quota_exceeded|insufficient/i.test(body) ? { quota: true, retryAfterMs: HOUR } : undefined,
      );
    const j = (await res.json()) as {
      text?: string;
      words?: { text: string; type?: string; start?: number | null; end?: number | null }[];
    };
    const words = (j.words ?? [])
      .filter((w) => (w.type ?? 'word') === 'word' && w.start != null && w.end != null)
      .map((w) => ({ word: w.text, start: w.start as number, end: w.end as number }));
    return { text: j.text ?? '', ...(words.length ? { words } : {}) };
  },
};

const OPENAI_QUOTA = /insufficient_quota|credit_balance_exhausted|spend_limit_exceeded|usage_limit_exceeded/;

export const openaiStt: SttEngine = {
  id: 'openai',
  label: 'OpenAI',
  keyProvider: 'openai',
  models: [
    { id: 'gpt-transcribe', label: 'GPT Transcribe', note: 'Recommended; no word timings' },
    { id: 'whisper-1', label: 'Whisper', note: 'Word timings; shuts down 2027-02-26', words: true },
  ],
  defaultModel: 'gpt-transcribe',
  async transcribe(key, model, audio, language) {
    const fd = new FormData();
    fd.append('model', model);
    fd.append('file', blob(audio), audio.name);
    if (model === 'whisper-1') {
      fd.append('response_format', 'verbose_json');
      fd.append('timestamp_granularities[]', 'word');
      if (language) fd.append('language', language);
    } else fd.append('response_format', 'json');
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: fd,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok)
      throw await failure('OpenAI transcription', res, (status, text) =>
        status === 429 && OPENAI_QUOTA.test(text) ? { quota: true, retryAfterMs: HOUR } : undefined,
      );
    const j = (await res.json()) as { text?: string; words?: { word: string; start: number; end: number }[] };
    const words = (j.words ?? []).map((w) => ({ word: w.word, start: w.start, end: w.end }));
    return { text: j.text ?? '', ...(words.length ? { words } : {}) };
  },
};

export const STT_ENGINES: SttEngine[] = [elevenlabsStt, openaiStt, localStt];

export function sttEngine(id: string): SttEngine {
  const e = STT_ENGINES.find((x) => x.id === id);
  if (!e) throw new Error(`Unknown speech-to-text engine "${id}". Known: ${STT_ENGINES.map((x) => x.id).join(', ')}`);
  return e;
}

/** Tests register fakes here. */
export function registerSttEngine(e: SttEngine): void {
  const i = STT_ENGINES.findIndex((x) => x.id === e.id);
  if (i >= 0) STT_ENGINES[i] = e;
  else STT_ENGINES.push(e);
}
