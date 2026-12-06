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
  if (o.loudnessLufs !== undefined) filters.push(`loudnorm=I=${o.loudnessLufs}:TP=-1.5:LRA=11`);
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
  await run(ffmpegPath(), args, { windowsHide: true });
}
