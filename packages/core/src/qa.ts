import fs from 'node:fs';
import path from 'node:path';
import { looksLikeQuran, words } from './arabic.ts';
import { analyzePcm, decodePcm, peaksOf } from './audio.ts';
import { openDb } from './db.ts';
import { getAppSettings, getLines, getProject, getTake, listTakes } from './engine.ts';
import { naturalness } from './local-audio.ts';
import { modelReady } from './models.ts';
import type { WordTiming } from './providers/types.ts';
import { activeKeys } from './secrets.ts';
import { freeStt, STT_ENGINES, sttEngine } from './stt.ts';
import { quranSpansOf, withKeys } from './tashkeel.ts';
import type { Line, QaFlag, Source, Take, TakeQa } from './types.ts';
import { OTHER_VOICE, voicesOf } from './voice-tools.ts';
import { emit } from './webhooks.ts';
import { alignWords } from './word-align.ts';

export { type AlignOp, alignWords, compareKey } from './word-align.ts';

/*
 * QA for takes: audio checks (free, local), hearing the take back with speech-to-text and
 * comparing it with the script (paid), word timings from that transcript for takes whose
 * provider gave none, and a review queue that puts the doubtful takes first.
 */

const db = () => openDb();
const now = () => Date.now();

/* --------------------------------------------------------------- comparison */

/** How much of the script was heard: score, the script words missed, the extra words heard. */
export function compareTranscript(script: string, transcript: string) {
  const s = words(script);
  const h = words(transcript);
  const ops = alignWords(s, h);
  const matched = ops.filter((o) => o.op === 'match').length;
  return {
    score: s.length ? Math.round((matched / s.length) * 1000) / 1000 : h.length ? 0 : 1,
    missing: ops.flatMap((o) => (o.op === 'sub' || o.op === 'del' ? [o.s] : [])),
    extra: ops.flatMap((o) => (o.op === 'ins' || o.op === 'sub' ? [h[o.h] as string] : [])),
    ops,
  };
}

/** Script words with times taken from the transcript's words (matched or substituted). */
export function alignTimings(script: string, heard: WordTiming[]): WordTiming[] {
  const s = words(script);
  const ops = alignWords(
    s,
    heard.map((w) => w.word),
  );
  const out: WordTiming[] = [];
  for (const o of ops)
    if (o.op === 'match' || o.op === 'sub') {
      const w = heard[o.h] as WordTiming;
      out.push({ word: s[o.s] as string, start: w.start, end: w.end });
    }
  return out;
}

/* -------------------------------------------------------------------- flags */

const LIMITS = { leadMs: 1000, tailMs: 1500, pauseMs: 1500, quietDb: -35, clipped: 3, fast: 1.5, slow: 0.6 };

export function flagsOf(qa: TakeQa, medianRate: number | null, minScore: number): QaFlag[] {
  const f: QaFlag[] = [];
  const a = qa.audio;
  if (a) {
    if (a.speechMs < 150) f.push('empty');
    else {
      if (a.clippedSamples >= LIMITS.clipped) f.push('clipping');
      if (a.speechDb < LIMITS.quietDb) f.push('quiet');
      if (a.leadMs > LIMITS.leadMs) f.push('leadingSilence');
      if (a.tailMs > LIMITS.tailMs) f.push('trailingSilence');
      if (a.longestPauseMs > LIMITS.pauseMs) f.push('longPause');
      if (medianRate && a.lettersPerSecond > medianRate * LIMITS.fast) f.push('tooFast');
      if (medianRate && a.lettersPerSecond < medianRate * LIMITS.slow) f.push('tooSlow');
    }
  }
  if (qa.stt && qa.stt.score < minScore) f.push('mismatch');
  if (qa.voiceLikeness !== undefined && qa.voiceLikeness < OTHER_VOICE) f.push('otherVoice');
  if (qa.recitation?.doubts.length) f.push('recitation');
  return f;
}

/** Median speaking rate of the project's checked takes (needs 5 to mean anything). */
function medianRate(projectId: string): number | null {
  const rows = db()
    .prepare('SELECT t.qa FROM takes t JOIN lines l ON l.id = t.line_id WHERE l.project_id = ? AND t.qa IS NOT NULL')
    .all(projectId) as { qa: string }[];
  const rates = rows
    .map((r) => (JSON.parse(r.qa) as TakeQa).audio?.lettersPerSecond ?? 0)
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
  return rates.length >= 5 ? (rates[Math.floor(rates.length / 2)] as number) : null;
}

/** Speech-to-text engines, their models and whether a key is set (never the key). */
export function listSttEngines() {
  return STT_ENGINES.map((e) => ({
    id: e.id,
    label: e.label,
    keyProvider: e.keyProvider,
    models: e.models,
    defaultModel: e.defaultModel,
    hasKey: e.needsKey === false || activeKeys(e.keyProvider).length > 0,
    /** Runs on this computer, free. */
    local: freeStt(e),
    /** Local engines: the models whose files are here. */
    ready: e.models.filter((m) => e.ready?.(m.id) ?? true).map((m) => m.id),
  }));
}

/* -------------------------------------------------------------------- check */

export interface CheckOptions {
  keys?: string[];
  /** latest: each line's approved take, else its newest (default). all: every take. */
  which?: 'latest' | 'all';
  /** Also hear the takes back with this speech-to-text engine (paid). */
  stt?: { engine: string; model?: string };
  /**
   * Also use the models on this computer: does it sound like the character (voice prints), and how natural is
   * it. Default: when their files are downloaded.
   */
  listen?: boolean;
  /** Check again even when a result exists. */
  force?: boolean;
  source?: Source;
  onProgress?: (done: number, total: number, r: CheckResult) => void;
}

export interface CheckResult {
  key: string;
  takeId: string;
  flags: QaFlag[];
  score?: number;
  error?: string;
}

function takesToCheck(
  projectId: string,
  keys?: string[],
  which: 'latest' | 'all' = 'latest',
): { line: Line; take: Take }[] {
  const out: { line: Line; take: Take }[] = [];
  for (const line of getLines(projectId, keys?.length ? { keys } : {})) {
    const takes = listTakes(line.id);
    if (which === 'all') for (const take of takes) out.push({ line, take });
    else {
      const take = takes.find((t) => t.id === line.approvedTakeId) ?? takes[0];
      if (take) out.push({ line, take });
    }
  }
  return out;
}

const letters = (s: string) => words(s).join('').replace(/\p{M}/gu, '').length;
const MIME_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
};

function saveQa(takeId: string, qa: TakeQa, timings?: WordTiming[]) {
  if (timings)
    db()
      .prepare('UPDATE takes SET qa = ?, timings = ? WHERE id = ?')
      .run(JSON.stringify(qa), JSON.stringify(timings), takeId);
  else db().prepare('UPDATE takes SET qa = ? WHERE id = ?').run(JSON.stringify(qa), takeId);
}

/** Check takes: audio always (local), speech-to-text when asked. */
export async function checkTakes(projectId: string, opts: CheckOptions = {}): Promise<CheckResult[]> {
  const p = getProject(projectId);
  const items = takesToCheck(p.id, opts.keys, opts.which);
  const s = getAppSettings();
  const stt = opts.stt ? sttEngine(opts.stt.engine) : null;
  const model = stt ? opts.stt?.model || stt.defaultModel : '';
  if (stt && !stt.models.some((m) => m.id === model))
    throw new Error(`${stt.label} has no model "${model}". Known: ${stt.models.map((m) => m.id).join(', ')}`);
  const needsStt = (t: Take) =>
    Boolean(stt) && (opts.force || !t.qa?.stt || t.qa.stt.engine !== stt?.id || t.qa.stt.model !== model);

  const remote = opts.source === 'mcp' || opts.source === 'api';
  if (remote) {
    if (!p.mcpEnabled) throw new Error(`Project "${p.name}" is not shared with agents and the API.`);
    const seconds = items.filter((x) => needsStt(x.take)).reduce((a, x) => a + (x.take.durationMs ?? 0) / 1000, 0);
    if (stt && !freeStt(stt) && seconds > s['mcp.maxSttSecondsPerCall'])
      throw new Error(
        `This would transcribe ${Math.round(seconds)} s of audio; the MCP limit per call is ${s['mcp.maxSttSecondsPerCall']} s. Pass fewer keys or raise the limit in Settings.`,
      );
  }

  // Audio first, so the speaking-rate median includes this run.
  const pending: { line: Line; take: Take; qa: TakeQa; timings?: WordTiming[]; error?: string }[] = [];
  for (const { line, take } of items) {
    const qa: TakeQa = { ...(take.qa ?? { flags: [] }), checkedAt: now() };
    let error: string | undefined;
    if (!qa.audio || opts.force) {
      try {
        const st = analyzePcm(await decodePcm(take.file));
        const active = Math.max(1, st.durationMs - st.leadMs - st.tailMs);
        qa.audio = { ...st, lettersPerSecond: Math.round((letters(take.textUsed) / (active / 1000)) * 10) / 10 };
      } catch (e) {
        error = `Could not read the audio: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    pending.push({ line, take, qa, ...(error ? { error } : {}) });
    saveQa(take.id, qa);
  }

  if (opts.listen !== false) {
    const sound = pending.filter((x) => !x.error && x.line.kind === 'speech');
    const like = await voicesOf(p.id, sound);
    for (const x of sound) {
      const v = like.get(x.take.id);
      if (v === undefined) delete x.qa.voiceLikeness;
      else x.qa.voiceLikeness = v;
      // The model knows everyday speech only: it calls a master's Quran recitation unnatural.
      if (quranSpansOf(x.line.id).length || looksLikeQuran(x.take.textUsed)) delete x.qa.natural;
      else if (modelReady('naturalness') && (x.qa.natural === undefined || opts.force)) {
        try {
          x.qa.natural = Math.round((await naturalness(x.take.file)) * 100) / 100;
        } catch (e) {
          x.error = `Could not judge how natural it sounds: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
    }
  }

  const out: CheckResult[] = [];
  const minScore = s['qa.minScore'];
  let done = 0;
  for (const x of pending) {
    if (stt && !x.error && needsStt(x.take)) {
      try {
        const data = fs.readFileSync(x.take.file);
        const ext = path.extname(x.take.file).slice(1) || MIME_EXT[x.take.mime] || 'mp3';
        const lang = p.language.split('-')[0]?.toLowerCase() || undefined;
        const r = await withKeys(stt, model, (key) =>
          stt.transcribe(key, model, { data, mime: x.take.mime, name: `take.${ext}` }, lang),
        );
        const c = compareTranscript(x.take.textUsed, r.text);
        x.qa.stt = {
          engine: stt.id,
          model,
          text: r.text,
          score: c.score,
          missing: c.missing,
          extra: c.extra,
          checkedAt: now(),
        };
        // The transcript's word times stand in for the provider's when it gave none.
        if (r.words?.length && (!x.take.timings?.length || x.qa.timingsFrom)) {
          x.timings = alignTimings(x.take.textUsed, r.words);
          x.qa.timingsFrom = `${stt.id}/${model}`;
        }
        // Engines on this computer cost nothing and are no usage.
        if (!freeStt(stt))
          db()
            .prepare(
              'INSERT INTO usage(provider, model, chars, source, project_id, at, seconds) VALUES (?, ?, 0, ?, ?, ?, ?)',
            )
            .run(stt.keyProvider, model, opts.source ?? 'ui', p.id, now(), (x.qa.audio?.durationMs ?? 0) / 1000);
      } catch (e) {
        x.error = e instanceof Error ? e.message : String(e);
      }
    }
    out.push({ key: x.line.key, takeId: x.take.id, flags: [], ...(x.error ? { error: x.error } : {}) });
  }

  // Flags last: the rate median now includes every take checked above.
  const median = medianRate(p.id);
  pending.forEach((x, i) => {
    x.qa.flags = flagsOf(x.qa, median, minScore);
    saveQa(x.take.id, x.qa, x.timings);
    const r = out[i] as CheckResult;
    r.flags = x.qa.flags;
    if (x.qa.stt) r.score = x.qa.stt.score;
    opts.onProgress?.(++done, pending.length, r);
  });
  emit('qa.completed', {
    projectId: p.id,
    project: p.name,
    checked: out.length,
    flagged: out.filter((r) => r.flags.length).map((r) => ({ key: r.key, flags: r.flags })),
  });
  return out;
}

/* ------------------------------------------------------------------- review */

export interface ReviewItem {
  key: string;
  lineId: string;
  text: string;
  tashkeel: string | null;
  character: string | null;
  status: Line['status'];
  take: Omit<Take, 'file'>;
  flags: QaFlag[];
  checked: boolean;
}

/**
 * Lines waiting for a decision: not yet approved, or approved with a flagged take. Flagged first
 * (most flags first), then unchecked, then clean.
 */
export function reviewQueue(projectId: string, filter: 'all' | 'flagged' | 'unchecked' = 'all'): ReviewItem[] {
  const p = getProject(projectId);
  const items: ReviewItem[] = [];
  for (const line of getLines(p.id)) {
    const takes = listTakes(line.id);
    const take = takes.find((t) => t.id === line.approvedTakeId) ?? takes[0];
    if (!take) continue;
    const flags = take.qa?.flags ?? [];
    if (line.status === 'approved' && !flags.length) continue;
    const { file: _file, ...rest } = take;
    items.push({
      key: line.key,
      lineId: line.id,
      text: line.text,
      tashkeel: line.tashkeel,
      character: line.character,
      status: line.status,
      take: rest,
      flags,
      checked: Boolean(take.qa),
    });
  }
  const rank = (x: ReviewItem) => (x.flags.length ? 0 : x.checked ? 2 : 1);
  const shown = items.filter((x) =>
    filter === 'flagged' ? x.flags.length > 0 : filter === 'unchecked' ? !x.checked : true,
  );
  // Stable: script order within each group.
  return shown
    .map((x, i) => ({ x, i }))
    .sort((a, b) => rank(a.x) - rank(b.x) || b.x.flags.length - a.x.flags.length || a.i - b.i)
    .map((y) => y.x);
}

/* ----------------------------------------------------------------- waveform */

const wave = new Map<string, { peaks: number[]; durationMs: number }>();

/** Peak envelope of a take for drawing, with its duration. */
export async function waveform(takeId: string, points = 600): Promise<{ peaks: number[]; durationMs: number }> {
  const k = `${takeId}:${points}`;
  const hit = wave.get(k);
  if (hit) return hit;
  const t = getTake(takeId);
  const rate = 8000;
  const pcm = await decodePcm(t.file, rate);
  const r = { peaks: peaksOf(pcm, points), durationMs: Math.round((pcm.length * 1000) / rate) };
  if (wave.size > 200) wave.clear();
  wave.set(k, r);
  return r;
}
