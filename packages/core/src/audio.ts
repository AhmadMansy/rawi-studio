import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';

const run = promisify(execFile);
const require = createRequire(import.meta.url);

/** ffmpeg binary: RAWI_FFMPEG, else the bundled ffmpeg-static, else ffmpeg on PATH. */
export function ffmpegPath(): string {
  if (process.env.RAWI_FFMPEG) return process.env.RAWI_FFMPEG;
  try {
    const p = require('ffmpeg-static') as string | null;
    if (p && fs.existsSync(p)) return p.replace('app.asar', 'app.asar.unpacked');
  } catch {
    /* not installed */
  }
  return 'ffmpeg';
}

export function pcmToWav(pcm: Buffer, rate = 24000, channels = 1): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2 * channels, 28);
  h.writeUInt16LE(2 * channels, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Duration in ms, read from ffmpeg's banner (no ffprobe needed). */
export async function durationMs(file: string): Promise<number | null> {
  try {
    await run(ffmpegPath(), ['-hide_banner', '-i', file], { windowsHide: true });
  } catch (e) {
    const m = String((e as { stderr?: string }).stderr ?? '').match(/Duration: (\d+):(\d+):([\d.]+)/);
    if (m) return Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000);
  }
  return null;
}

/** ogg = Opus in Ogg (web); ogg-vorbis = Vorbis in Ogg (Unity, Godot and most game engines). */
export type AudioFormat = 'mp3' | 'ogg' | 'ogg-vorbis' | 'm4a' | 'wav';
export const AUDIO_FORMATS: AudioFormat[] = ['mp3', 'ogg', 'ogg-vorbis', 'm4a', 'wav'];

/** File extension for a format. */
export const extOf = (f: AudioFormat) => (f === 'ogg-vorbis' ? 'ogg' : f);

export interface ProcessOptions {
  format: AudioFormat;
  bitrateKbps?: number;
  sampleRate?: number;
  mono?: boolean;
  trimSilence?: boolean;
  /** Integrated loudness target (EBU R128), e.g. -16. Omit to keep the level. */
  loudnessLufs?: number;
}

/* Trim leading/trailing silence, normalise loudness (EBU R128), then encode. */
export async function processAudio(input: string, output: string, o: ProcessOptions): Promise<void> {
  const filters: string[] = [];
  if (o.trimSilence) {
    filters.push(
      'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.05',
      'areverse',
      'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.15',
      'areverse',
    );
  }
  // Resample before loudnorm: after the silence trim (areverse), loudnorm on some 44.1 kHz takes never
  // finishes (seen with ffmpeg-static 5.3.0); at 48 kHz it does.
  if (o.loudnessLufs !== undefined) filters.push('aresample=48000', `loudnorm=I=${o.loudnessLufs}:TP=-1.5:LRA=11`);
  const args = ['-y', '-loglevel', 'error', '-i', input];
  if (filters.length) args.push('-af', filters.join(','));
  if (o.mono) args.push('-ac', '1');
  if (o.sampleRate) args.push('-ar', String(o.sampleRate));
  const codec: Record<AudioFormat, string[]> = {
    mp3: ['-c:a', 'libmp3lame'],
    ogg: ['-c:a', 'libopus'],
    'ogg-vorbis': ['-c:a', 'libvorbis'],
    m4a: ['-c:a', 'aac'],
    wav: ['-c:a', 'pcm_s16le'],
  };
  args.push(...codec[o.format]);
  if (o.format !== 'wav' && o.bitrateKbps) args.push('-b:a', `${o.bitrateKbps}k`);
  args.push(output);
  // A stuck ffmpeg must not stall an export or a crowd publish forever: a take is seconds of audio.
  await run(ffmpegPath(), args, { windowsHide: true, timeout: 120_000, killSignal: 'SIGKILL' });
}

/** Plain conversion; ffmpeg picks the codec from the output extension (flac, wav, …). */
export async function convertAudio(input: string, output: string): Promise<void> {
  await run(ffmpegPath(), ['-y', '-loglevel', 'error', '-i', input, output], { windowsHide: true });
}

/* ------------------------------------------------------------------ analysis */

/** Decode any audio file to mono 16-bit PCM at `rate`. */
export async function decodePcm(file: string, rate = 16000): Promise<Int16Array> {
  const { stdout } = (await run(
    ffmpegPath(),
    ['-loglevel', 'error', '-i', file, '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'],
    { windowsHide: true, encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 },
  )) as unknown as { stdout: Buffer };
  const copy = Buffer.from(stdout);
  return new Int16Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 2));
}

/** Decode any audio file to float samples at `rate`; more than one channel comes back separately. */
export async function decodeFloat(file: string, rate: number, channels = 1): Promise<Float32Array[]> {
  const { stdout } = (await run(
    ffmpegPath(),
    ['-loglevel', 'error', '-i', file, '-vn', '-ac', String(channels), '-ar', String(rate), '-f', 'f32le', '-'],
    { windowsHide: true, encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 },
  )) as unknown as { stdout: Buffer };
  const n = Math.floor(stdout.length / 4 / channels);
  const out = Array.from({ length: channels }, () => new Float32Array(n));
  for (let i = 0; i < n; i++)
    for (let c = 0; c < channels; c++) (out[c] as Float32Array)[i] = stdout.readFloatLE((i * channels + c) * 4);
  return out;
}

/** Float channels as a 16-bit WAV. */
export function floatToWav(channels: Float32Array[], rate: number): Buffer {
  const n = channels[0]?.length ?? 0;
  const pcm = Buffer.alloc(n * channels.length * 2);
  let at = 0;
  for (let i = 0; i < n; i++)
    for (const c of channels) {
      pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, c[i] as number)) * 32767), at);
      at += 2;
    }
  return pcmToWav(pcm, rate, channels.length);
}

const toDb = (x: number) => (x > 0 ? 20 * Math.log10(x / 32768) : -120);

export interface AudioStats {
  durationMs: number;
  peakDb: number;
  speechDb: number;
  clippedSamples: number;
  leadMs: number;
  tailMs: number;
  longestPauseMs: number;
  speechMs: number;
}

/**
 * Levels and silences from PCM, in 20 ms frames. A frame is speech when it is within 30 dB of the
 * loudest frame and above -55 dBFS, so the threshold follows the take's own level.
 */
export function analyzePcm(pcm: Int16Array, rate = 16000): AudioStats {
  const frame = Math.max(1, Math.round(rate * 0.02));
  const n = Math.ceil(pcm.length / frame);
  const rms: number[] = [];
  let peak = 0;
  let clipped = 0;
  for (let f = 0; f < n; f++) {
    let sum = 0;
    const end = Math.min(pcm.length, (f + 1) * frame);
    for (let i = f * frame; i < end; i++) {
      const v = pcm[i] as number;
      const a = Math.abs(v);
      if (a > peak) peak = a;
      if (a >= 32760) clipped++;
      sum += v * v;
    }
    rms.push(Math.sqrt(sum / Math.max(1, end - f * frame)));
  }
  const loudest = Math.max(0, ...rms);
  const threshold = Math.max(toDb(loudest) - 30, -55);
  const speech = rms.map((r) => toDb(r) > threshold);
  const first = speech.indexOf(true);
  const last = speech.lastIndexOf(true);
  const ms = (frames: number) => Math.round((frames * frame * 1000) / rate);
  let longest = 0;
  let run = 0;
  let speechFrames = 0;
  let energy = 0;
  for (let f = Math.max(first, 0); f <= last; f++) {
    if (speech[f]) {
      speechFrames++;
      energy += (rms[f] as number) ** 2;
      run = 0;
    } else longest = Math.max(longest, ++run);
  }
  const durationMs = Math.round((pcm.length * 1000) / rate);
  return {
    durationMs,
    peakDb: Math.round(toDb(peak) * 10) / 10,
    speechDb: speechFrames ? Math.round(toDb(Math.sqrt(energy / speechFrames)) * 10) / 10 : -120,
    clippedSamples: clipped,
    leadMs: first < 0 ? durationMs : ms(first),
    tailMs: first < 0 ? 0 : Math.max(0, durationMs - ms(last + 1)),
    longestPauseMs: ms(longest),
    speechMs: ms(speechFrames),
  };
}

/** Peak envelope for drawing: `points` values between 0 and 1. */
export function peaksOf(pcm: Int16Array, points: number): number[] {
  const out: number[] = [];
  const step = pcm.length / Math.max(1, points);
  for (let p = 0; p < points; p++) {
    let m = 0;
    for (let i = Math.floor(p * step); i < Math.min(pcm.length, Math.floor((p + 1) * step)); i++)
      m = Math.max(m, Math.abs(pcm[i] as number));
    out.push(Math.round((m / 32768) * 1000) / 1000);
  }
  return out;
}
