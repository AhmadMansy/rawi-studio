import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasArabic, looksLikeQuran, stripMarks, words } from './arabic.ts';
import { decodeFloat, floatToWav } from './audio.ts';
import { openDb } from './db.ts';
import { dot, normalize } from './dsp.ts';
import { textVectors } from './embeddings.ts';
import { addAudioTake, approveTake, getLine, getLines, getProject, getTake, listTakes } from './engine.ts';
import { denoiseFile, filePrint } from './local-audio.ts';
import { transcribeLocal } from './local-stt.ts';
import { modelReady } from './models.ts';
import { longPost } from './providers/long-post.ts';
import { SIDECAR_WAIT_MS } from './providers/sidecar.ts';
import { ProviderError } from './providers/types.ts';
import { ensureSidecar, installedSidecarEngines } from './sidecar.ts';
import { quranSpansOf } from './tashkeel.ts';
import type { Line, Source, Take, TakeQa } from './types.ts';
import { alignWords, compareKey } from './word-align.ts';

/*
 * What the models on this computer do for takes: clean a recording, turn an acted line into the character's
 * voice, notice a take in the wrong voice, find the best take, compare a recitation with the verified text,
 * guess a dialect, and search lines by meaning. Nothing here uploads audio or costs money.
 */

const db = () => openDb();

const scratch = async <T>(name: string, fn: (dir: string) => Promise<T>): Promise<T> => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rawi-${name}-`));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const stampOf = (file: string) => {
  const st = fs.statSync(file);
  return `${st.size}:${Math.round(st.mtimeMs)}`;
};

/* ---------------------------------------------------------------- clean up */

/** Remove background noise from a take. The result is a new take; the original stays. */
export async function denoiseTake(
  takeId: string,
  o: { strength?: number; approve?: boolean; source?: Source } = {},
): Promise<Take> {
  const t = getTake(takeId);
  return scratch('clean', async (dir) => {
    const out = path.join(dir, 'clean.wav');
    await denoiseFile(t.file, out, { strength: o.strength });
    return addAudioTake(t.lineId, fs.readFileSync(out), {
      ext: 'wav',
      provider: t.provider,
      model: t.model,
      voice: t.voice,
      textUsed: t.textUsed,
      timings: t.timings,
      source: o.source ?? 'ui',
      approve: o.approve,
      settings: { ...t.settings, cleaned: { from: t.id, strength: o.strength ?? 1 } },
    });
  });
}

/* ------------------------------------------------------------ act it yourself */

export interface ConvertRequest {
  /** The performance to change: a take, or a recording from the app. */
  takeId?: string;
  audio?: { data: Buffer; ext: string };
  lineId: string;
  /** Whose voice: a cloned voice of the local models ("clone-…"), or a take whose voice to copy. */
  voice?: string;
  voiceTakeId?: string;
  /** Required for `voiceTakeId`: the person whose voice it is agreed (or it is a synthetic voice you may use). */
  consent?: boolean;
  approve?: boolean;
  source?: Source;
}

/** A take in another voice with the timing and feeling of the performance (Chatterbox voice conversion). */
export async function convertVoice(req: ConvertRequest): Promise<Take> {
  const line = getLine(req.lineId);
  const from = req.takeId ? getTake(req.takeId) : null;
  if (!from && !req.audio) throw new Error('Record the line first, or choose a take to convert.');
  if (from && from.lineId !== line.id) throw new Error('This take belongs to another line.');
  if (!req.voice && !req.voiceTakeId) throw new Error('Choose the voice to convert to.');
  if (req.voiceTakeId && req.consent !== true)
    throw new Error(
      "Copying a voice needs its owner's consent. Confirm that the person whose voice this is agreed to it (consent: true).",
    );
  if (!installedSidecarEngines().includes('chatterbox') && !process.env.RAWI_SIDECAR_URL)
    throw new Error('Voice conversion uses Chatterbox. Install it in Settings → Local models.');
  const target = req.voiceTakeId ? getTake(req.voiceTakeId) : null;
  return scratch('convert', async (dir) => {
    const wav = async (file: string, name: string, seconds?: number) => {
      const x = (await decodeFloat(file, 24000)) as [Float32Array];
      if (!x[0].length) throw new Error(`There is no sound in ${name}.`);
      return floatToWav([seconds ? x[0].subarray(0, seconds * 24000) : x[0]], 24000).toString('base64');
    };
    let source = from?.file;
    if (!source) {
      source = path.join(dir, `in.${req.audio?.ext.replace(/[^a-z0-9]/gi, '')}`);
      fs.writeFileSync(source, req.audio?.data as Buffer);
    }
    const audio = await callSidecar('/convert', {
      audio_base64: await wav(source, 'the recording'),
      ...(target ? { target_base64: await wav(target.file, 'the voice sample', 15) } : { voice: req.voice }),
    });
    return addAudioTake(line.id, audio, {
      ext: 'wav',
      provider: 'sidecar',
      model: 'chatterbox-vc',
      voice: target ? (target.voice ?? target.provider) : (req.voice as string),
      textUsed: from?.textUsed,
      source: req.source ?? 'ui',
      approve: req.approve,
      settings: { converted: { ...(from ? { from: from.id } : {}), ...(target ? { voiceTake: target.id } : {}) } },
    });
  });
}

async function callSidecar(route: string, body: Record<string, unknown>): Promise<Buffer> {
  const t = await ensureSidecar();
  const res = await longPost(
    `${t.url}${route}`,
    { Authorization: `Bearer ${t.token}`, 'Content-Type': 'application/json' },
    JSON.stringify(body),
    AbortSignal.timeout(SIDECAR_WAIT_MS),
  );
  const data = Buffer.from(await res.arrayBuffer());
  if (res.ok) return data;
  let message = `HTTP ${res.status}`;
  try {
    message = (JSON.parse(data.toString('utf8')) as { error: { message: string } }).error.message;
  } catch {
    /* not JSON */
  }
  throw new ProviderError(`Local models: ${message}`, res.status);
}

/* ------------------------------------------------------------------ dialect */

export interface DialectGuess {
  /** Region with the most weight: msa, egyptian, gulf, levantine, maghrebi, sudanese. */
  region: string;
  share: number;
  regions: { region: string; share: number }[];
}

/** Country labels of the model grouped into the regions people cast by. */
const REGIONS: Record<string, string> = {
  MSA: 'msa',
  EGY: 'egyptian',
  SUD: 'sudanese',
  KSA: 'gulf',
  UAE: 'gulf',
  KUW: 'gulf',
  OMA: 'gulf',
  QAT: 'gulf',
  YEM: 'gulf',
  IRA: 'gulf',
  SYR: 'levantine',
  PAL: 'levantine',
  LEB: 'levantine',
  JOR: 'levantine',
  MOR: 'maghrebi',
  ALG: 'maghrebi',
  LIB: 'maghrebi',
  MAU: 'maghrebi',
};

export function groupDialects(scores: { label: string; score: number }[]): DialectGuess {
  const sum = new Map<string, number>();
  for (const s of scores) {
    const r = REGIONS[s.label] ?? s.label.toLowerCase();
    sum.set(r, (sum.get(r) ?? 0) + s.score);
  }
  const regions = [...sum]
    .map(([region, share]) => ({ region, share: Math.round(share * 1000) / 1000 }))
    .sort((a, b) => b.share - a.share);
  return { region: regions[0]?.region ?? '', share: regions[0]?.share ?? 0, regions };
}

/** Which Arabic a take sounds like. A hint, never a verdict: short lines often have nothing to tell by. */
export async function guessDialect(takeId: string): Promise<DialectGuess> {
  const t = getTake(takeId);
  // The classifier always answers with some Arabic, also for English speech.
  const line = getLine(t.lineId);
  if (!hasArabic(t.textUsed || line.text))
    throw new Error(`Line "${line.key}" has no Arabic text, so it has no Arabic dialect.`);
  if (quranSpansOf(line.id).length || looksLikeQuran(t.textUsed || line.text))
    throw new Error(`Line "${line.key}" is Quran: a recitation has no dialect.`);
  if (!installedSidecarEngines().includes('dialect') && !process.env.RAWI_SIDECAR_URL)
    throw new Error('The dialect check is not installed. Add it in Settings → Local models.');
  const x = (await decodeFloat(t.file, 16000)) as [Float32Array];
  const r = await callSidecar('/dialect', {
    audio_base64: floatToWav([x[0].subarray(0, 20 * 16000)], 16000).toString('base64'),
  });
  return groupDialects((JSON.parse(r.toString('utf8')) as { labels: { label: string; score: number }[] }).labels);
}

/* -------------------------------------------------------------- wrong voice */

/** A take less like the character's other takes than this is probably another voice (cosine). */
export const OTHER_VOICE = 0.35;
const OTHERS = 12;

async function printOf(t: Take): Promise<Float32Array | null> {
  const stamp = stampOf(t.file);
  const hit = db()
    .prepare("SELECT vector FROM embeddings WHERE model = 'speaker' AND ref = ? AND stamp = ?")
    .get(t.file, stamp) as { vector: Uint8Array } | undefined;
  if (hit) return hit.vector.length ? new Float32Array(hit.vector.slice().buffer) : null;
  // Under a second of audio says too little about a voice.
  const v = (t.durationMs ?? 0) >= 1000 ? await filePrint(t.file) : null;
  db()
    .prepare("INSERT OR REPLACE INTO embeddings(model, ref, stamp, vector) VALUES ('speaker', ?, ?, ?)")
    .run(t.file, stamp, v ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array());
  return v;
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2
    ? (s[s.length >> 1] as number)
    : ((s[s.length / 2 - 1] as number) + (s[s.length / 2] as number)) / 2;
};

/** For each print, how much it sounds like the rest (median likeness); null when there are too few to say. */
export function voiceLikeness(prints: (Float32Array | null)[]): (number | null)[] {
  return prints.map((a, i) => {
    if (!a) return null;
    const rest = prints.flatMap((b, j) => (b && j !== i ? [dot(a, b)] : []));
    return rest.length >= 2 ? Math.round(median(rest) * 1000) / 1000 : null;
  });
}

const takeOf = (l: Line): Take | undefined => {
  const takes = listTakes(l.id);
  return takes.find((t) => t.id === l.approvedTakeId) ?? takes[0];
};

/**
 * How much each take sounds like the same character's takes on other lines. Lines with a voice of their own
 * are left out: they are meant to sound different.
 */
export async function voicesOf(projectId: string, takes: { line: Line; take: Take }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!modelReady('speaker')) return out;
  const own = (l: Line) => l.kind !== 'speech' || Boolean(l.voice?.voice || l.voice?.provider);
  const all = getLines(projectId).filter((l) => !own(l));
  const wanted = takes.filter((x) => !own(x.line));
  for (const who of new Set(wanted.map((x) => x.line.character ?? ''))) {
    const cast = all.filter((l) => (l.character ?? '') === who);
    if (cast.length < 3) continue;
    const others: { line: string; print: Float32Array }[] = [];
    for (const l of cast) {
      if (others.length > OTHERS) break;
      const t = takeOf(l);
      const print = t && fs.existsSync(t.file) ? await printOf(t) : null;
      if (print) others.push({ line: l.id, print });
    }
    for (const x of wanted.filter((w) => (w.line.character ?? '') === who)) {
      if (!fs.existsSync(x.take.file)) continue;
      const print = await printOf(x.take);
      if (!print) continue;
      const [like] = voiceLikeness([print, ...others.filter((o) => o.line !== x.line.id).map((o) => o.print)]);
      if (like !== null && like !== undefined) out.set(x.take.id, like);
    }
  }
  return out;
}

/* ---------------------------------------------------------------- best take */

export interface RankedTake {
  takeId: string;
  /** Higher is better; only comparable within a line. */
  score: number;
  naturalness?: number;
  heard?: number;
  flags: number;
}

/** Points of one take: words heard right come first, then problems found, then how natural it sounds. */
export function takeScore(t: Pick<Take, 'qa'>): number {
  const q = t.qa;
  const heard = q?.stt ? q.stt.score * 5 : 0;
  // Naturalness is 1–5; a tenth of a point there matters less than any missed word or flag.
  return Math.round((heard + (q?.natural ?? 0) - (q?.flags.length ?? 0) * 1.5) * 1000) / 1000;
}

/**
 * Order the takes of lines from best to worst, by the checks they went through. With `approve`, the best take
 * of each line that has no approved one yet is approved. Run checkTakes with `which: 'all'` first.
 */
export function rankTakes(
  projectId: string,
  o: { keys?: string[]; approve?: boolean } = {},
): { key: string; lineId: string; takes: RankedTake[]; approved?: string }[] {
  const p = getProject(projectId);
  const out: { key: string; lineId: string; takes: RankedTake[]; approved?: string }[] = [];
  for (const line of getLines(p.id, o.keys?.length ? { keys: o.keys } : {})) {
    const checked = listTakes(line.id).filter((t) => t.qa?.audio);
    if (!checked.length) continue;
    const takes = checked
      .map((t) => ({
        takeId: t.id,
        score: takeScore(t),
        ...(t.qa?.natural !== undefined ? { naturalness: t.qa.natural } : {}),
        ...(t.qa?.stt ? { heard: t.qa.stt.score } : {}),
        flags: t.qa?.flags.length ?? 0,
      }))
      .sort((a, b) => b.score - a.score);
    const best = takes[0] as RankedTake;
    const approve = o.approve && !line.approvedTakeId && best.flags === 0;
    if (approve) approveTake(best.takeId);
    out.push({ key: line.key, lineId: line.id, takes, ...(approve ? { approved: best.takeId } : {}) });
  }
  return out;
}

/* --------------------------------------------------------------- recitation */

export interface RecitationCheck {
  key: string;
  takeId: string;
  /** What was heard, without marks. */
  heard: string;
  /** Verified words not heard, or heard as another word (index into the passage's words). */
  doubts: { index: number; word: string; heard: string | null; ref: string }[];
  words: number;
}

/**
 * Compare what is heard in a take with the verified text of its Quran passage. It only points at words to
 * listen to again: it cannot judge tajweed or tashkeel, and what it misses is not thereby correct.
 */
export async function checkRecitation(takeId: string, o: { signal?: AbortSignal } = {}): Promise<RecitationCheck> {
  const t = getTake(takeId);
  const line = getLine(t.lineId);
  const spans = quranSpansOf(line.id);
  if (!spans.length) throw new Error(`Line "${line.key}" has no marked Quran passage. Mark it first (Tashkeel).`);
  const r = await transcribeLocal('whisper-quran', t.file, { language: 'ar', signal: o.signal });
  const verified = spans.flatMap((s) => words(s.text).map((w) => ({ w, ref: s.ref })));
  const c = compareRecitation(verified, r.text);
  const qa: TakeQa = { ...(getTake(takeId).qa ?? { flags: [] }), checkedAt: Date.now() };
  qa.recitation = { heard: c.heard, doubts: c.doubts, words: c.words, checkedAt: Date.now() };
  qa.flags = [...qa.flags.filter((f) => f !== 'recitation'), ...(c.doubts.length ? (['recitation'] as const) : [])];
  db().prepare('UPDATE takes SET qa = ? WHERE id = ?').run(JSON.stringify(qa), takeId);
  return { key: line.key, takeId, ...c };
}

/** Uthmani and ordinary spelling split some words differently ("يَٰٓأَيُّهَا" / "يا أيها"): joined words count. */
export function compareRecitation(
  verified: { w: string; ref: string }[],
  transcript: string,
): Pick<RecitationCheck, 'heard' | 'doubts' | 'words'> {
  // Pause signs stand alone as "words" without letters.
  const text = verified.map((v, index) => ({ ...v, index })).filter((v) => stripMarks(v.w).trim());
  const heard = words(transcript);
  const ops = alignWords(
    text.map((v) => v.w),
    heard,
  );
  const doubts: RecitationCheck['doubts'] = [];
  const joined = (list: string[]) => list.map(compareKey).join('');
  for (let i = 0; i < ops.length; i++) {
    if (ops[i]?.op === 'match') continue;
    // A run of differences is no difference when the letters are the same and only the word breaks are not.
    const run: typeof ops = [];
    while (i < ops.length && ops[i]?.op !== 'match') run.push(ops[i++] as (typeof ops)[number]);
    const said = run.flatMap((o) => ('s' in o ? [(text[o.s] as { w: string }).w] : []));
    const got = run.flatMap((o) => ('h' in o ? [heard[o.h] as string] : []));
    if (joined(said) === joined(got)) continue;
    for (const o of run) {
      if (o.op !== 'sub' && o.op !== 'del') continue;
      const v = text[o.s] as (typeof text)[number];
      doubts.push({ index: v.index, word: v.w, ref: v.ref, heard: o.op === 'sub' ? (heard[o.h] as string) : null });
    }
  }
  return { heard: transcript, doubts, words: text.length };
}

/* ------------------------------------------------------------------- search */

export interface FoundLine {
  key: string;
  lineId: string;
  text: string;
  character: string | null;
  /** Likeness of meaning; only the order means something. */
  score: number;
}

/**
 * Texts of one script lie close together whatever they say, which pushes the right line in another language down,
 * most of all for short queries. Taking each script's average out leaves the meaning. Needs a few lines of each.
 */
function centreByScript(texts: string[], vectors: Float32Array[], from: number): Float32Array[] {
  const groups = new Map<boolean, number[]>();
  for (let i = from; i < texts.length; i++) {
    const ar = hasArabic(texts[i] as string);
    groups.set(ar, [...(groups.get(ar) ?? []), i]);
  }
  const needed = new Set(texts.map(hasArabic));
  if ([...needed].some((k) => (groups.get(k)?.length ?? 0) < 5)) return vectors;
  const middle = new Map([...groups].map(([k, ids]) => [k, meanOf(ids.map((i) => vectors[i] as Float32Array))]));
  return vectors.map((v, i) => {
    const m = middle.get(hasArabic(texts[i] as string)) as Float64Array;
    return normalize(Float64Array.from(v, (x, k) => x - (m[k] as number)));
  });
}

function meanOf(list: Float32Array[]): Float64Array {
  const m = new Float64Array(list[0]?.length ?? 0);
  for (const v of list) for (let i = 0; i < m.length; i++) m[i] = (m[i] as number) + (v[i] as number) / list.length;
  return m;
}

const speech = (projectId: string) =>
  getLines(projectId).filter((l) => l.kind === 'speech' && words(l.text).length > 0);

/** Lines that mean something close to the query, in any language, best first. */
export async function searchLines(
  projectId: string,
  query: string,
  o: { limit?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<FoundLine[]> {
  if (!query.trim()) return [];
  const lines = speech(getProject(projectId).id);
  const texts = [query, ...lines.map((l) => stripMarks(l.text))];
  const [q, ...v] = centreByScript(texts, await textVectors(texts, o.onProgress), 1);
  return lines
    .map((l, i) => ({
      key: l.key,
      lineId: l.id,
      text: l.text,
      character: l.character,
      score: Math.round(dot(q as Float32Array, v[i] as Float32Array) * 1000) / 1000,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, o.limit ?? 20);
}

export interface SimilarPair {
  a: { key: string; text: string };
  b: { key: string; text: string };
  score: number;
}

/** Pairs of lines that say nearly the same thing: candidates for recording once. */
export async function similarLines(
  projectId: string,
  o: { min?: number; limit?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<SimilarPair[]> {
  const lines = speech(getProject(projectId).id);
  const v = await textVectors(
    lines.map((l) => stripMarks(l.text)),
    o.onProgress,
  );
  const min = o.min ?? 0.94;
  const out: SimilarPair[] = [];
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++) {
      const score = dot(v[i] as Float32Array, v[j] as Float32Array);
      if (score < min) continue;
      const [a, b] = [lines[i] as Line, lines[j] as Line];
      out.push({
        a: { key: a.key, text: a.text },
        b: { key: b.key, text: b.text },
        score: Math.round(score * 1000) / 1000,
      });
    }
  return out.sort((a, b) => b.score - a.score).slice(0, o.limit ?? 100);
}
