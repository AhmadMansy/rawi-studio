import fs from 'node:fs';
import path from 'node:path';
import { openDb } from './db.ts';
import { dot } from './dsp.ts';
import { soundTextVector, soundVector } from './embeddings.ts';
import {
  addAudioTake,
  getAppSettings,
  getLines,
  getProject,
  guardRemote,
  type LineInput,
  placeAfter,
  upsertLines,
} from './engine.ts';
import { currentHistory } from './history-context.ts';
import { askJson } from './text-ai.ts';
import type { LineKind, Source, Take } from './types.ts';

/*
 * Around sound lines: English versions of prompts for models that need them, ideas for sounds that a script
 * calls for, and finding a sound among the user's own by describing it.
 */

const db = () => openDb();

/* ------------------------------------------------------------------ prompts */

const PROMPT_RULES = `You write prompts for a text-to-sound model. Turn the description into one short English
prompt: the sound source, the action, the material, the place and distance, how it starts and ends. Keep
everything the description says and add no other sounds. No speech, no music unless asked for.`;

const latin = (s: string) => !/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(s);

/** The prompt in English. Latin-script prompts go as they are; others are translated once and remembered. */
export async function englishPrompt(text: string, source: Source = currentHistory.source() as Source): Promise<string> {
  const t = text.trim();
  if (!t || latin(t)) return t;
  const hit = db().prepare('SELECT english FROM sound_prompts WHERE text = ?').get(t) as
    | { english: string }
    | undefined;
  if (hit) return hit.english;
  let r: { data: { prompt: string }; engine: string };
  try {
    r = await askJson<{ prompt: string }>({
      small: true,
      system: PROMPT_RULES,
      user: t,
      schema: {
        type: 'object',
        properties: { prompt: { type: 'string' } },
        required: ['prompt'],
        additionalProperties: false,
      },
      source,
    });
  } catch (e) {
    throw new Error(
      `This sound model understands English only, and the prompt could not be translated: ${e instanceof Error ? e.message : e} You can also write the prompt in English.`,
    );
  }
  const english = r.data.prompt?.trim();
  if (!english) throw new Error('The prompt could not be translated. Write it in English.');
  db()
    .prepare('INSERT OR REPLACE INTO sound_prompts(text, english, engine, at) VALUES (?, ?, ?, ?)')
    .run(t, english, r.engine, Date.now());
  return english;
}

/* -------------------------------------------------------------------- ideas */

export interface SoundIdea {
  key: string;
  /** The line it belongs with; the sound goes right after it. */
  after: string;
  kind: Exclude<LineKind, 'speech'>;
  prompt: string;
  seconds: number;
  loop: boolean;
  why: string;
}

const IDEA_RULES = `You are a sound designer for games, apps, stories and audiobooks. Read the script and list the
sound effects and music that would help it most: things that happen (a door, footsteps, magic), places
(ambience that loops), and moments (a short sting). Be sparing: skip lines that need nothing, never more than
one sound for a line unless clearly needed, and do not repeat a sound that an earlier line already has.
- "after": the key of the line it belongs with, exactly as given.
- "prompt": an English prompt for a text-to-sound model: source, action, material, place, distance.
  No speech and no names of brands, artists or songs.
- "seconds": 0.5 to 12 for effects, 8 to 20 for ambience, 10 to 60 for music. Ambience has "loop": true.
- "why": a few words in the language of the script.
Never add music or effects to Quran recitation; leave lines that quote the Quran alone.`;

const IDEA_SCHEMA = {
  type: 'object',
  properties: {
    sounds: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          after: { type: 'string' },
          name: { type: 'string' },
          kind: { type: 'string', enum: ['sfx', 'music'] },
          prompt: { type: 'string' },
          seconds: { type: 'number' },
          loop: { type: 'boolean' },
          why: { type: 'string' },
        },
        required: ['after', 'name', 'kind', 'prompt', 'seconds', 'loop', 'why'],
        additionalProperties: false,
      },
    },
  },
  required: ['sounds'],
  additionalProperties: false,
};

/** Sounds the script calls for. Nothing is added to the project: pass the ones to keep to addSounds. */
export async function suggestSounds(
  projectId: string,
  o: { keys?: string[]; engine?: string; music?: boolean; source?: Source } = {},
): Promise<SoundIdea[]> {
  const p = getProject(projectId);
  const all = getLines(p.id);
  const wanted = o.keys?.length ? new Set(o.keys) : null;
  const script = all
    .filter((l) => l.text.trim() && (!wanted || wanted.has(l.key)))
    .slice(0, 400)
    .map((l) => ({
      key: l.key,
      kind: l.kind,
      text: l.text,
      ...(l.character ? { speaker: l.character } : {}),
      ...(l.section ? { scene: l.section } : {}),
    }));
  if (!script.some((l) => l.kind === 'speech')) throw new Error('There is no script to read yet.');
  guardRemote(
    p,
    o.source ?? 'ui',
    script.reduce((n, l) => n + l.text.length, 0),
  );
  const { data } = await askJson<{ sounds: (Omit<SoundIdea, 'key'> & { name: string })[] }>({
    engine: o.engine,
    system: o.music === false ? `${IDEA_RULES}\nOnly sound effects, no music.` : IDEA_RULES,
    user: JSON.stringify(script),
    schema: IDEA_SCHEMA,
    source: o.source,
    projectId: p.id,
  });
  const known = new Set(script.map((l) => l.key));
  const used = new Set(all.map((l) => l.key));
  const out: SoundIdea[] = [];
  for (const s of data.sounds ?? []) {
    if (!known.has(s.after) || !s.prompt?.trim()) continue;
    const kind = s.kind === 'music' ? 'music' : 'sfx';
    if (kind === 'music' && o.music === false) continue;
    const name =
      s.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40) || 'sound';
    let key = `${kind}_${name}`;
    for (let n = 2; used.has(key); n++) key = `${kind}_${name}_${n}`;
    used.add(key);
    out.push({
      key,
      after: s.after,
      kind,
      prompt: s.prompt.trim(),
      seconds: Math.max(0.5, Math.min(kind === 'music' ? 60 : 20, Number(s.seconds) || 4)),
      loop: Boolean(s.loop),
      why: s.why ?? '',
    });
  }
  return out;
}

/** Add suggested sounds as lines, each right after the line it belongs with. */
export function addSounds(projectId: string, ideas: SoundIdea[]): { added: number } {
  const p = getProject(projectId);
  const lines = new Map(getLines(p.id).map((l) => [l.key, l]));
  const fresh = ideas.filter((i) => !lines.has(i.key));
  const r = upsertLines(
    p.id,
    fresh.map((i): LineInput => {
      const at = lines.get(i.after);
      return {
        key: i.key,
        text: i.prompt,
        kind: i.kind,
        section: at?.section ?? null,
        ...(i.why ? { notes: i.why } : {}),
        voiceOverride: { settings: { durationSeconds: i.seconds, ...(i.loop ? { loop: true } : {}) } },
        // On a timeline the sound starts with its line.
        ...(at?.startMs != null ? { startMs: at.startMs, endMs: at.startMs + Math.round(i.seconds * 1000) } : {}),
      };
    }),
  );
  placeAfter(p.id, fresh);
  return { added: r.added };
}

/* ------------------------------------------------------------------- search */

const SOUND_FILE = /\.(wav|mp3|ogg|opus|m4a|flac|aif|aiff)$/i;
const MAX_FILES = 5000;

export interface FoundSound {
  file: string;
  name: string;
  /** How well it fits, 0–1 among the results' usual range. */
  score: number;
  takeId?: string;
  projectId?: string;
  project?: string;
  key?: string;
}

/** Sound files in a folder and below it; links are not followed. */
function soundFiles(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length >= MAX_FILES) break;
    const f = path.join(dir, e.name);
    if (e.isDirectory() && !e.name.startsWith('.')) soundFiles(f, out);
    else if (e.isFile() && SOUND_FILE.test(e.name)) out.push(f);
  }
  return out;
}

/** Whether a file is in one of the user's sound folders (the app only plays and copies those). */
export function inSoundFolders(file: string): boolean {
  if (!SOUND_FILE.test(file)) return false;
  // Where the file really is: a link inside a sound folder does not open the rest of the disk.
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return null;
    }
  };
  const full = real(file);
  return Boolean(
    full &&
      getAppSettings()['sounds.folders'].some((d) => {
        const dir = real(d);
        return dir !== null && full.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
      }),
  );
}

/**
 * Sounds that fit a description: sound takes of every project and the files in the user's sound folders.
 * The first search listens to each file once (about two seconds each); after that it is instant.
 */
export async function searchSounds(
  query: string,
  o: {
    limit?: number;
    /** Only projects shared with agents. */
    shared?: boolean;
    source?: Source;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
  } = {},
): Promise<FoundSound[]> {
  if (!query.trim()) throw new Error('Describe the sound to look for.');
  const target = await soundTextVector(await englishPrompt(query, o.source));
  const rows = db()
    .prepare(
      `SELECT t.id, t.file, l.key, p.id AS pid, p.name FROM takes t JOIN lines l ON l.id = t.line_id
       JOIN projects p ON p.id = l.project_id WHERE l.kind != 'speech'${o.shared ? ' AND p.mcp_enabled = 1' : ''}`,
    )
    .all() as { id: string; file: string; key: string; pid: string; name: string }[];
  const items: Omit<FoundSound, 'score'>[] = [
    ...rows.map((r) => ({
      file: r.file,
      name: r.key,
      takeId: r.id,
      projectId: r.pid,
      project: r.name,
      key: r.key,
    })),
    ...getAppSettings()['sounds.folders'].flatMap((d) =>
      soundFiles(d).map((f) => ({ file: f, name: path.basename(f) })),
    ),
  ];
  const found: FoundSound[] = [];
  for (const [n, i] of items.entries()) {
    o.signal?.throwIfAborted();
    try {
      const st = fs.statSync(i.file);
      const v = await soundVector(i.file, `${st.size}:${Math.round(st.mtimeMs)}`);
      found.push({ ...i, score: Math.round(dot(target, v) * 1000) / 1000 });
    } catch (e) {
      if (o.signal?.aborted) throw e;
      /* unreadable or gone: not a result */
    }
    o.onProgress?.(n + 1, items.length);
  }
  return found.sort((a, b) => b.score - a.score).slice(0, o.limit ?? 20);
}

/** Use a found sound for a line: it becomes one of the line's takes. */
export async function useSound(lineId: string, file: string, source: Source = 'ui'): Promise<Take> {
  // An agent only gets sounds of projects shared with it.
  const remote = source === 'mcp' || source === 'api';
  const isTake = db()
    .prepare(
      `SELECT 1 FROM takes t JOIN lines l ON l.id = t.line_id JOIN projects p ON p.id = l.project_id
       WHERE t.file = ?${remote ? ' AND p.mcp_enabled = 1' : ''}`,
    )
    .get(file);
  if (!isTake && !inSoundFolders(file)) throw new Error('This file is not in your sound folders.');
  return addAudioTake(lineId, fs.readFileSync(file), {
    ext: path.extname(file),
    provider: 'library',
    source,
    settings: { from: path.basename(file) },
  });
}
