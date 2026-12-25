import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { decodeFloat, durationMs, extOf, ffmpegPath } from './audio.ts';
import { openDb } from './db.ts';
import { getAppSettings, getLines, getProject, getTake, listTakes, updateProject, upsertLines } from './engine.ts';
import { diarize, type SpeakerTurn, separateVoice } from './local-audio.ts';
import { localStt } from './local-stt.ts';
import { requireModel } from './models.ts';
import { takesDir } from './paths.ts';
import type { WordTiming } from './providers/types.ts';
import { activeKeys } from './secrets.ts';
import { freeStt, sttEngine } from './stt.ts';
import { withKeys } from './tashkeel.ts';
import type { AssembleProfile, Line, Source, Take } from './types.ts';
import { emit } from './webhooks.ts';

const run = promisify(execFile);

/*
 * Assembling a whole project into one file, and the reverse: making timed lines from a recording.
 *
 *  - sequence: clips in line order with a gap, a longer gap at each new section, chapter markers per
 *    section (m4a/m4b) and a chapters JSON. For audiobooks, stories, podcasts, guided lessons.
 *  - timeline: each clip at its line's cue (startMs), sped up within a limit when it is longer than
 *    its cue, optionally mixed over the original audio/video soundtrack at a lower level. For dubbing a
 *    video, voicing subtitles, and scenes with timed sound effects.
 *
 * Clips are decoded with ffmpeg to 16-bit mono PCM and written straight to a scratch file on disk
 * (never all in memory, so long books are fine), then encoded once with loudness normalisation.
 */

export const DEFAULT_ASSEMBLE: AssembleProfile = {
  mode: 'sequence',
  gapMs: 350,
  sectionGapMs: 1500,
  fitToCue: true,
  maxTempo: 1.25,
  bedGainDb: -18,
  format: 'mp3',
  bitrateKbps: 96,
  sampleRate: 44100,
  loudnessLufs: -16,
  chapters: true,
};

export interface AssembleResult {
  file: string;
  durationMs: number | null;
  clips: number;
  skipped: { key: string; reason: string }[];
  chapters: { title: string; startMs: number; endMs: number }[];
  warnings: string[];
  chaptersFile?: string;
}

const RATE = 48000;
const BYTES = 2;

/** Decode to mono s16le at RATE, optionally sped up (atempo keeps the pitch). */
async function decode(file: string, tempo = 1): Promise<Buffer> {
  const args = ['-loglevel', 'error', '-i', file, '-ac', '1', '-ar', String(RATE)];
  if (tempo > 1.001) args.push('-af', `atempo=${tempo.toFixed(3)}`);
  args.push('-f', 's16le', '-');
  const { stdout } = (await run(ffmpegPath(), args, {
    windowsHide: true,
    encoding: 'buffer',
    maxBuffer: 1024 * 1024 * 1024,
  })) as unknown as { stdout: Buffer };
  return stdout;
}

const samplesOf = (ms: number) => Math.max(0, Math.round((ms * RATE) / 1000));
const msOf = (bytes: number) => Math.round((bytes / BYTES / RATE) * 1000);

function pickTake(line: Line): Take | undefined {
  if (line.approvedTakeId) return getTake(line.approvedTakeId);
  return listTakes(line.id)[0];
}

/** Mix `pcm` into the scratch file at byte offset `at` (sums with what is there, clamps). */
function mixAt(fd: number, at: number, pcm: Buffer): void {
  const cur = Buffer.alloc(pcm.length);
  const read = fs.readSync(fd, cur, 0, pcm.length, at);
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const a = i < read ? cur.readInt16LE(i) : 0;
    const v = Math.max(-32768, Math.min(32767, a + pcm.readInt16LE(i)));
    cur.writeInt16LE(v, i);
  }
  fs.writeSync(fd, cur, 0, pcm.length, at);
}

export async function assembleProject(
  projectId: string,
  override: Partial<AssembleProfile> & { keys?: string[]; source?: Source } = {},
): Promise<AssembleResult> {
  const p = getProject(projectId);
  const { keys, source: _source, ...o } = override;
  const prof: AssembleProfile = { ...DEFAULT_ASSEMBLE, ...(p.settings.assemble ?? {}), ...o };
  const lines = getLines(p.id, keys?.length ? { keys } : {});
  const skipped: AssembleResult['skipped'] = [];
  const warnings: string[] = [];
  const chapters: AssembleResult['chapters'] = [];

  const ext = extOf(prof.format);
  const out =
    prof.out ||
    path.join(
      p.settings.export.dir || path.join(os.homedir(), 'Downloads'),
      `${p.name.replace(/[\\/:*?"<>|]+/g, '_')}.${ext}`,
    );
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const scratch = path.join(os.tmpdir(), `rawi-assemble-${process.pid}-${Date.now()}.pcm`);
  const fd = fs.openSync(scratch, 'w+');
  let clips = 0;
  let end = 0;
  try {
    if (prof.mode === 'timeline') {
      const timed = lines.filter((l) => l.startMs !== null);
      for (const l of lines) if (l.startMs === null) skipped.push({ key: l.key, reason: 'no cue time' });
      timed.sort((a, b) => (a.startMs as number) - (b.startMs as number));
      for (const [i, line] of timed.entries()) {
        const take = pickTake(line);
        if (!take) {
          skipped.push({ key: line.key, reason: 'no take' });
          continue;
        }
        const start = line.startMs as number;
        const next = timed[i + 1]?.startMs ?? null;
        // The slot is the cue, or up to the next cue when the line has no end.
        const slot = line.endMs !== null ? line.endMs - start : next !== null ? next - start : null;
        const dur = take.durationMs ?? 0;
        let tempo = 1;
        if (prof.fitToCue && slot && dur > slot) {
          tempo = Math.min(prof.maxTempo ?? 1.25, dur / slot);
          if (dur / tempo > slot + 150)
            warnings.push(
              `${line.key}: ${Math.round(dur / tempo)} ms does not fit its ${slot} ms cue even at ${tempo.toFixed(2)}×`,
            );
        } else if (slot && dur > slot + 150) warnings.push(`${line.key}: ${dur} ms runs ${dur - slot} ms past its cue`);
        const pcm = await decode(take.file, tempo);
        const at = samplesOf(start) * BYTES;
        mixAt(fd, at, pcm);
        end = Math.max(end, at + pcm.length);
        clips++;
      }
      const last = timed.at(-1);
      if (last?.endMs) end = Math.max(end, samplesOf(last.endMs) * BYTES);
    } else {
      const gap = samplesOf(prof.gapMs ?? 350) * BYTES;
      const sectionGap = samplesOf(prof.sectionGapMs ?? 1500) * BYTES;
      let section: string | null | undefined;
      let chapterStart = 0;
      for (const line of lines) {
        const take = pickTake(line);
        if (!take) {
          skipped.push({ key: line.key, reason: 'no take' });
          continue;
        }
        if (clips > 0 && line.section !== section) {
          chapters.push({ title: section || p.name, startMs: msOf(chapterStart), endMs: msOf(end) });
          end += sectionGap;
          chapterStart = end;
        } else if (clips > 0) end += gap;
        if (clips === 0) chapterStart = end;
        section = line.section;
        const pcm = await decode(take.file);
        fs.writeSync(fd, pcm, 0, pcm.length, end);
        end += pcm.length;
        clips++;
      }
      if (clips) chapters.push({ title: section || p.name, startMs: msOf(chapterStart), endMs: msOf(end) });
    }
    if (!clips) throw new Error('Nothing to assemble: no line has a take yet.');
    // Pad the file to its full length (gaps at the end of a timeline are not written by mixAt).
    fs.ftruncateSync(fd, end);
  } finally {
    fs.closeSync(fd);
  }

  try {
    const args = ['-y', '-loglevel', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', scratch];
    const bed = prof.mode === 'timeline' && prof.bedFile;
    if (bed) {
      if (!fs.existsSync(bed)) throw new Error(`Background file not found: ${bed}`);
      args.push('-i', bed);
    }
    let meta: string | null = null;
    const withChapters = prof.mode === 'sequence' && prof.chapters && prof.format === 'm4a' && chapters.length > 1;
    if (withChapters) {
      meta = `${scratch}.meta`;
      fs.writeFileSync(
        meta,
        `;FFMETADATA1\ntitle=${p.name}\n${chapters
          .map(
            (c) =>
              `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${c.startMs}\nEND=${c.endMs}\ntitle=${c.title.replace(/[=;#\\\n]/g, ' ')}\n`,
          )
          .join('')}`,
      );
      args.push('-i', meta, '-map_metadata', bed ? '2' : '1', '-map_chapters', bed ? '2' : '1');
    }
    const filters: string[] = [];
    const loud = prof.loudnessLufs !== undefined ? `,loudnorm=I=${prof.loudnessLufs}:TP=-1.5:LRA=11` : '';
    if (bed) {
      filters.push(
        `[1:a]aresample=${RATE},aformat=channel_layouts=mono,volume=${prof.bedGainDb ?? -18}dB[bed]`,
        `[0:a][bed]amix=inputs=2:duration=longest:normalize=0${loud}[out]`,
      );
    } else filters.push(`[0:a]anull${loud}[out]`);
    args.push('-filter_complex', filters.join(';'), '-map', '[out]');
    if (prof.sampleRate) args.push('-ar', String(prof.sampleRate));
    const codec: Record<string, string[]> = {
      mp3: ['-c:a', 'libmp3lame'],
      ogg: ['-c:a', 'libopus'],
      'ogg-vorbis': ['-c:a', 'libvorbis'],
      m4a: ['-c:a', 'aac', '-f', 'mp4'],
      wav: ['-c:a', 'pcm_s16le'],
    };
    args.push(...(codec[prof.format] ?? []));
    if (prof.format !== 'wav' && prof.bitrateKbps) args.push('-b:a', `${prof.bitrateKbps}k`);
    args.push(out);
    await run(ffmpegPath(), args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    if (meta) fs.rmSync(meta, { force: true });
  } finally {
    fs.rmSync(scratch, { force: true });
  }

  let chaptersFile: string | undefined;
  if (prof.mode === 'sequence' && prof.chapters && chapters.length) {
    chaptersFile = out.replace(/\.[^.]+$/, '.chapters.json');
    fs.writeFileSync(
      chaptersFile,
      `${JSON.stringify({ project: p.name, file: path.basename(out), chapters }, null, 2)}\n`,
    );
  }
  const result: AssembleResult = {
    file: out,
    durationMs: await durationMs(out),
    clips,
    skipped,
    chapters,
    warnings,
    ...(chaptersFile ? { chaptersFile } : {}),
  };
  emit('assemble.completed', {
    projectId: p.id,
    project: p.name,
    file: out,
    clips,
    mode: prof.mode,
    durationMs: result.durationMs,
  });
  return result;
}

/* ------------------------------------------------- recording → timed lines */

export interface TranscribeOptions {
  engine?: string;
  model?: string;
  language?: string;
  /** Start a new line after a pause this long (ms). */
  pauseMs?: number;
  /** Longest line (ms) before it is split at the next word. */
  maxLineMs?: number;
  /** Key prefix, default "seg". */
  prefix?: string;
  /** Use this recording as the background of the timeline (dubbing). Default true for video files. */
  useAsBed?: boolean;
  /** Take the voices out of that background, keeping music and effects (local model `separate`). */
  removeVoices?: boolean;
  /** Tell speakers apart (local model `diarize`): each gets a character; a number when you know how many. */
  speakers?: boolean | number;
  signal?: AbortSignal;
  onProgress?: (step: 'listen' | 'speakers' | 'voices', share: number) => void;
  source?: Source;
}

/** Group word timings into lines: break at long pauses, at sentence ends after 2 s, or past maxLineMs. */
export function segmentWords(
  words: WordTiming[],
  pauseMs = 700,
  maxLineMs = 12_000,
  /** Who says each word; a line never holds two speakers. */
  speakers?: number[],
): { text: string; startMs: number; endMs: number; speaker?: number }[] {
  const out: { text: string; startMs: number; endMs: number; speaker?: number }[] = [];
  let who: number | undefined;
  let cur: WordTiming[] = [];
  const flush = () => {
    if (!cur.length) return;
    out.push({
      text: cur
        .map((w) => w.word)
        .join(' ')
        .replace(/\s+([,.!?،؛؟])/g, '$1')
        .trim(),
      startMs: Math.round((cur[0] as WordTiming).start * 1000),
      endMs: Math.round((cur.at(-1) as WordTiming).end * 1000),
      ...(who !== undefined ? { speaker: who } : {}),
    });
    cur = [];
  };
  for (const [i, w] of words.entries()) {
    const prev = cur.at(-1);
    if (prev && speakers && speakers[i] !== who) flush();
    else if (prev) {
      const pause = (w.start - prev.end) * 1000;
      const len = (prev.end - (cur[0] as WordTiming).start) * 1000;
      const sentenceEnd = /[.!?؟…]["'»”)]*$/.test(prev.word);
      if (pause >= pauseMs || len >= maxLineMs || (sentenceEnd && len >= 2000)) flush();
    }
    who = speakers?.[i];
    cur.push(w);
  }
  flush();
  return out.filter((s) => s.text);
}

/**
 * Who says each word: the turn that covers most of it, else the nearest one. A single word between two words of
 * another speaker is more likely an error than a turn.
 */
export function speakersOfWords(words: WordTiming[], turns: SpeakerTurn[]): number[] {
  const who = words.map((w) => {
    let best = 0;
    let most = Number.NEGATIVE_INFINITY;
    for (const t of turns) {
      const shared = Math.min(w.end, t.end) - Math.max(w.start, t.start);
      if (shared > most) {
        most = shared;
        best = t.speaker;
      }
    }
    return best;
  });
  for (let i = 1; i + 1 < who.length; i++)
    if (who[i] !== who[i - 1] && who[i - 1] === who[i + 1]) {
      const gap = (words[i] as WordTiming).start - (words[i - 1] as WordTiming).end;
      if (gap < 0.25) who[i] = who[i - 1] as number;
    }
  return who;
}

/** Whisper on this computer when it is there and no ElevenLabs key is, else ElevenLabs. */
export const defaultStt = (): string =>
  !activeKeys('elevenlabs').length && localStt.models.some((m) => m.words && localStt.ready?.(m.id))
    ? 'local'
    : 'elevenlabs';

const VIDEO = /\.(mp4|mov|mkv|webm|avi|m4v)$/i;

/**
 * Turn a recording or a video into timed lines with speech-to-text (word timings): the first step of
 * dubbing. The audio is extracted and compressed locally first (16 kHz mono MP3), so only speech is
 * uploaded. Lines get keys seg_001…, their text and cue; existing keys are updated.
 */
export async function transcribeToLines(
  projectId: string,
  file: string,
  o: TranscribeOptions = {},
): Promise<{
  lines: number;
  speakers: number;
  added: number;
  updated: number;
  seconds: number;
  engine: string;
  model: string;
}> {
  const p = getProject(projectId);
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  const stt = sttEngine(o.engine ?? defaultStt());
  const ready = stt.models.find((m) => m.words && (stt.ready?.(m.id) ?? false))?.id;
  const model = o.model ?? ready ?? stt.models.find((m) => m.words)?.id ?? stt.defaultModel;
  if (!stt.models.find((m) => m.id === model)?.words)
    throw new Error(
      `${stt.label} ${model} gives no word timings; pick a model that does (${
        stt.models
          .filter((m) => m.words)
          .map((m) => m.id)
          .join(', ') || 'none'
      }).`,
    );
  // Ask for missing models before anything is uploaded or paid for.
  if (o.speakers) requireModel('diarize', 'speaker');
  if (o.removeVoices) requireModel('separate');
  const seconds = ((await durationMs(file)) ?? 0) / 1000;
  const source = o.source ?? 'ui';
  if (source === 'mcp' || source === 'api') {
    if (!p.mcpEnabled) throw new Error(`Project "${p.name}" is not shared with agents and the API.`);
    const limit = getAppSettings()['mcp.maxSttSecondsPerCall'];
    if (!freeStt(stt) && seconds > limit)
      throw new Error(`The file is ${Math.round(seconds)} s; the limit per call is ${limit} s (Settings).`);
  }
  const tmp = path.join(os.tmpdir(), `rawi-stt-${process.pid}-${Date.now()}.mp3`);
  try {
    await run(
      ffmpegPath(),
      [
        '-y',
        '-loglevel',
        'error',
        '-i',
        file,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '48k',
        tmp,
      ],
      {
        windowsHide: true,
      },
    );
    const data = fs.readFileSync(tmp);
    const language = o.language ?? (p.language.split('-')[0]?.toLowerCase() || undefined);
    const r = await withKeys(stt, model, (key) =>
      stt.transcribe(key, model, { data, mime: 'audio/mpeg', name: 'audio.mp3' }, language),
    );
    if (!freeStt(stt))
      openDb()
        .prepare(
          'INSERT INTO usage(provider, model, chars, source, project_id, at, seconds) VALUES (?, ?, 0, ?, ?, ?, ?)',
        )
        .run(stt.keyProvider, model, source, p.id, Date.now(), seconds);
    if (!r.words?.length) throw new Error('The transcript came back without word timings.');
    o.onProgress?.('listen', 1);
    let who: number[] | undefined;
    if (o.speakers) {
      const [x] = (await decodeFloat(file, 16000)) as [Float32Array];
      const turns = await diarize(x, {
        ...(typeof o.speakers === 'number' ? { speakers: o.speakers } : {}),
        signal: o.signal,
        onProgress: (s) => o.onProgress?.('speakers', s),
      });
      if (turns.length) who = speakersOfWords(r.words, turns);
    }
    const segs = segmentWords(r.words, o.pauseMs, o.maxLineMs, who);
    const name = (n: number) => `${p.language.startsWith('ar') ? 'متحدث' : 'Speaker'} ${n + 1}`;
    const prefix = o.prefix || 'seg';
    const res = upsertLines(
      p.id,
      segs.map((s, i) => ({
        key: `${prefix}_${String(i + 1).padStart(3, '0')}`,
        text: s.text,
        startMs: s.startMs,
        endMs: s.endMs,
        ...(s.speaker !== undefined ? { character: name(s.speaker) } : {}),
      })),
    );
    if (o.removeVoices)
      await useBackground(p.id, file, { signal: o.signal, onProgress: (s) => o.onProgress?.('voices', s) });
    else if (o.useAsBed ?? VIDEO.test(file))
      updateProject(p.id, { assemble: { mode: 'timeline', bedFile: file, bedGainDb: DEFAULT_ASSEMBLE.bedGainDb } });
    return {
      lines: segs.length,
      speakers: new Set(who).size,
      added: res.added,
      updated: res.updated,
      seconds,
      engine: stt.id,
      model,
    };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Dub over the original music and effects: take the voices out of a recording and mix what is left under the new
 * voices at its own level. The file is kept with the project's audio.
 */
export async function useBackground(
  projectId: string,
  file: string,
  o: { signal?: AbortSignal; onProgress?: (share: number) => void } = {},
): Promise<{ file: string }> {
  const p = getProject(projectId);
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  const out = path.join(takesDir(p.id), `background-${Date.now().toString(36)}.flac`);
  await separateVoice(file, { background: out }, o);
  updateProject(p.id, { assemble: { mode: 'timeline', bedFile: out, bedGainDb: 0 } });
  return { file: out };
}

/** Put a dubbed voice track back onto a video (copies the picture, replaces the audio). */
export async function muxVideo(video: string, audio: string, out: string): Promise<string> {
  await run(
    ffmpegPath(),
    [
      '-y',
      '-loglevel',
      'error',
      '-i',
      video,
      '-i',
      audio,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-shortest',
      out,
    ],
    { windowsHide: true },
  );
  return out;
}
