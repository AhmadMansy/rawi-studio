import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { durationMs, processAudio } from './audio.ts';
import {
  CROWD_PROTOCOL,
  CROWD_SLUG,
  type CrowdComment,
  type CrowdItemInput,
  type CrowdItemResult,
  type CrowdItemsReply,
  type CrowdKindResult,
  type CrowdProjectInput,
  type CrowdResults,
} from './crowd-protocol.ts';
import { openDb } from './db.ts';
import { approveTake, getLine, getLines, getProject, getTake, listTakes, upsertLines } from './engine.ts';
import { takesDir } from './paths.ts';
import { activeKeys } from './secrets.ts';
import type { Line, Take } from './types.ts';
import { emit } from './webhooks.ts';

/*
 * Crowd validation: publish a project to a Rawi Crowd page (sanabel-contribute repo) where volunteers who know the
 * language check the text (translation) and the audio, vote, suggest fixes and record their own takes.
 * Rawi stays the source: the page never changes a project. `pullCrowd` reads the results back; winning
 * recordings come in as takes (source "crowd"), and text fixes wait until someone applies them.
 */

const db = () => openDb();
const now = () => Date.now();
type Row = Record<string, unknown>;

export interface CrowdLink {
  projectId: string;
  /** Base URL of the crowd page, e.g. https://sanabelapps.com/contribute */
  server: string;
  slug: string;
  title: string;
  description: string | null;
  /** Project whose lines (same keys) hold the text this project was translated from. */
  sourceProjectId: string | null;
  sourceLang: string | null;
  approvals: number;
  open: boolean;
  publishedAt: number | null;
  pulledAt: number | null;
}

const toLink = (r: Row): CrowdLink => ({
  projectId: r.project_id as string,
  server: r.server as string,
  slug: r.slug as string,
  title: r.title as string,
  description: (r.description as string | null) ?? null,
  sourceProjectId: (r.source_project_id as string | null) ?? null,
  sourceLang: (r.source_lang as string | null) ?? null,
  approvals: r.approvals as number,
  open: Boolean(r.open),
  publishedAt: (r.published_at as number | null) ?? null,
  pulledAt: (r.pulled_at as number | null) ?? null,
});

export function getCrowdLink(projectId: string): CrowdLink | null {
  const p = getProject(projectId);
  const r = db().prepare('SELECT * FROM crowd_links WHERE project_id = ?').get(p.id) as Row | undefined;
  return r ? toLink(r) : null;
}

export interface CrowdLinkInput {
  server?: string;
  slug?: string;
  title?: string;
  description?: string | null;
  /** Project id or name; null to unlink. */
  sourceProject?: string | null;
  sourceLang?: string | null;
  approvals?: number;
  open?: boolean;
}

const cleanServer = (s: string) => {
  const u = new URL(s.trim());
  if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1')
    throw new Error('The crowd server must use https.');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
};

/** Create or change where a project is published. Nothing is sent until publishCrowd. */
export function setCrowdLink(projectId: string, input: CrowdLinkInput): CrowdLink {
  const p = getProject(projectId);
  const cur = getCrowdLink(p.id);
  const server = input.server !== undefined ? cleanServer(input.server) : cur?.server;
  if (!server) throw new Error('Give the crowd page address (server), e.g. https://example.com/contribute');
  const slug = (input.slug ?? cur?.slug ?? p.name)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!CROWD_SLUG.test(slug)) throw new Error(`"${slug}" is not a valid slug (a-z, 0-9 and dashes, 2–63).`);
  let sourceProjectId = cur?.sourceProjectId ?? null;
  let sourceLang = input.sourceLang !== undefined ? input.sourceLang : (cur?.sourceLang ?? null);
  if (input.sourceProject !== undefined) {
    if (input.sourceProject === null || input.sourceProject === '') sourceProjectId = null;
    else {
      const src = getProject(input.sourceProject);
      if (src.id === p.id) throw new Error('The source project must be another project.');
      sourceProjectId = src.id;
      if (input.sourceLang === undefined) sourceLang = src.language;
    }
  }
  const approvals = Math.round(input.approvals ?? cur?.approvals ?? 3);
  if (approvals < 1 || approvals > 50) throw new Error('Approvals needed must be between 1 and 50.');
  db()
    .prepare(
      `INSERT INTO crowd_links(project_id, server, slug, title, description, source_project_id, source_lang, approvals, open)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET server = excluded.server, slug = excluded.slug, title = excluded.title,
         description = excluded.description, source_project_id = excluded.source_project_id,
         source_lang = excluded.source_lang, approvals = excluded.approvals, open = excluded.open`,
    )
    .run(
      p.id,
      server,
      slug,
      (input.title ?? cur?.title ?? p.name).trim() || p.name,
      input.description !== undefined ? input.description || null : (cur?.description ?? null),
      sourceProjectId,
      sourceLang,
      approvals,
      Number(input.open ?? cur?.open ?? true),
    );
  return getCrowdLink(p.id) as CrowdLink;
}

export function removeCrowdLink(projectId: string): void {
  db().prepare('DELETE FROM crowd_links WHERE project_id = ?').run(getProject(projectId).id);
}

/* ---------------------------------------------------------------------- http */

/** The publish token for a server: a key labelled with its host, else the first crowd key. */
function tokenFor(server: string): string {
  const keys = activeKeys('crowd');
  const host = new URL(server).host;
  const k = keys.find((x) => x.label === host || x.label === server) ?? keys[0];
  if (!k) throw new Error('Add the crowd page publish token in Settings (Rawi Crowd), or set RAWI_CROWD_TOKEN.');
  return k.value;
}

type Fetch = typeof fetch;
let fetchImpl: Fetch = (...a) => fetch(...a);
/** Tests replace fetch here. */
export function setCrowdFetch(f: Fetch | null): void {
  fetchImpl = f ?? ((...a) => fetch(...a));
}

async function call<T>(link: CrowdLink, method: string, pathname: string, body?: unknown, raw?: Buffer): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${tokenFor(link.server)}` };
  let payload: BodyInit | undefined;
  if (raw) {
    headers['Content-Type'] = 'audio/mpeg';
    payload = new Uint8Array(raw);
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetchImpl(`${link.server}/api/v1${pathname}`, { method, headers, body: payload });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      msg = (JSON.parse(text) as { error?: string }).error ?? msg;
    } catch {}
    if (res.status === 401) throw new Error('The crowd page refused the publish token (check it in Settings).');
    throw new Error(`Crowd page HTTP ${res.status}: ${msg}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/* ------------------------------------------------------------------- publish */

/** The take a line publishes: the approved one, else the newest. */
function takeOf(line: Line): Take | undefined {
  return line.approvedTakeId ? getTake(line.approvedTakeId) : listTakes(line.id)[0];
}

/** Small MP3 for the page (same as the web export preset), cached per take. */
async function webMp3(
  projectId: string,
  take: Take,
): Promise<{ file: string; sha: string; durationMs: number | null }> {
  const dir = path.join(takesDir(projectId), '_crowd');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${take.id}.mp3`);
  if (!fs.existsSync(file)) {
    const tmp = `${file}.part.mp3`;
    await processAudio(take.file, tmp, {
      format: 'mp3',
      bitrateKbps: 64,
      sampleRate: 24000,
      mono: true,
      trimSilence: true,
      loudnessLufs: -16,
    });
    fs.renameSync(tmp, file);
  }
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return { file, sha, durationMs: await durationMs(file) };
}

export interface CrowdPublishResult {
  url: string;
  sent: number;
  skipped: { key: string; reason: string }[];
  uploaded: number;
  added: number;
  changed: number;
  removed: number;
}

/**
 * Send the project to its crowd page: project info, every line with text (its source text from the source
 * project, same key), and the audio of its approved (else newest) take. Only audio the server lacks is
 * uploaded. With `keys`, only those lines are sent and nothing is removed.
 */
export async function publishCrowd(
  projectId: string,
  opts: { keys?: string[]; onProgress?: (done: number, total: number) => void } = {},
): Promise<CrowdPublishResult> {
  const p = getProject(projectId);
  const link = getCrowdLink(p.id);
  if (!link) throw new Error('Set where to publish first (crowd link: server, slug, title).');
  const sourceLines = link.sourceProjectId
    ? new Map(getLines(link.sourceProjectId).map((l) => [l.key, l]))
    : new Map<string, Line>();
  const lines = getLines(p.id, opts.keys?.length ? { keys: opts.keys } : {});
  const skipped: CrowdPublishResult['skipped'] = [];
  const items: CrowdItemInput[] = [];
  const files = new Map<string, string>();
  let done = 0;
  for (const line of lines) {
    opts.onProgress?.(done++, lines.length);
    if (!line.text.trim()) {
      skipped.push({ key: line.key, reason: 'no text' });
      continue;
    }
    const take = takeOf(line);
    let audioSha: string | null = null;
    let audioFromCandidate: string | null = null;
    let ms: number | null = null;
    const fromCrowd = take?.source === 'crowd' ? (take.settings.crowdCandidateId as string | undefined) : undefined;
    if (fromCrowd) {
      audioFromCandidate = fromCrowd;
      ms = take?.durationMs ?? null;
    } else if (take) {
      const mp3 = await webMp3(p.id, take);
      audioSha = mp3.sha;
      ms = mp3.durationMs;
      files.set(mp3.sha, mp3.file);
    }
    const src = sourceLines.get(line.key);
    items.push({
      key: line.key,
      sourceText: src?.text.trim() ? src.text : null,
      text: line.text,
      audioSha,
      audioFromCandidate,
      durationMs: ms,
      note: [line.character, line.notes].filter(Boolean).join(' · ') || null,
    });
  }
  opts.onProgress?.(lines.length, lines.length);
  const project: CrowdProjectInput = {
    title: link.title,
    description: link.description,
    sourceLang: link.sourceLang,
    lang: p.language,
    approvalsNeeded: link.approvals,
    open: link.open,
  };
  await call(link, 'PUT', `/projects/${link.slug}`, project);
  const reply = await call<CrowdItemsReply>(link, 'PUT', `/projects/${link.slug}/items`, {
    items,
    prune: !opts.keys?.length,
  });
  let uploaded = 0;
  for (const sha of reply.missingAudio) {
    const file = files.get(sha);
    if (!file) continue;
    await call(link, 'PUT', `/audio/${sha}`, undefined, fs.readFileSync(file));
    uploaded++;
  }
  db().prepare('UPDATE crowd_links SET published_at = ? WHERE project_id = ?').run(now(), p.id);
  return {
    url: `${link.server}/p/${link.slug}`,
    sent: items.length,
    skipped,
    uploaded,
    added: reply.added,
    changed: reply.changed,
    removed: reply.removed,
  };
}

/* ---------------------------------------------------------------------- pull */

export interface CrowdLineSummary {
  key: string;
  lineId: string | null;
  status: CrowdItemResult['status'];
  textVerified: boolean;
  audioVerified: boolean;
  /** A volunteer's text that is winning and differs from the line's text. */
  textFix: { text: string; by: string | null; score: number; verified: boolean } | null;
  /** A volunteer recording that is winning. */
  audioFix: { candidateId: string; by: string | null; score: number; verified: boolean; takeId: string | null } | null;
  votes: number;
  /** Why volunteers voted the AI's text and audio down: reason id (CROWD_REASONS) -> count. */
  aiIssues: { text: Record<string, number>; audio: Record<string, number> };
  comments: CrowdComment[];
}

export interface CrowdStatus {
  link: CrowdLink | null;
  url: string | null;
  totals: { items: number; verified: number; disputed: number; open: number; textFixes: number; recordings: number };
  lines: CrowdLineSummary[];
}

function crowdTakes(lineId: string): Map<string, Take> {
  const m = new Map<string, Take>();
  for (const t of listTakes(lineId))
    if (t.source === 'crowd' && typeof t.settings.crowdCandidateId === 'string') m.set(t.settings.crowdCandidateId, t);
  return m;
}

function summarize(projectId: string, results: CrowdResults | null): CrowdStatus {
  const link = getCrowdLink(projectId);
  const byKey = new Map(getLines(projectId).map((l) => [l.key, l]));
  const lines: CrowdLineSummary[] = (results?.items ?? []).map((it) => {
    const line = byKey.get(it.key);
    const tw = it.text.winner;
    const aw = it.audio.winner;
    const votes = [...it.text.candidates, ...it.audio.candidates].reduce((n, c) => n + c.up + c.down, 0);
    const aiReasons = (k: CrowdKindResult) => k.candidates.find((c) => c.origin === 'ai')?.reasons ?? {};
    return {
      key: it.key,
      lineId: line?.id ?? null,
      status: it.status,
      textVerified: it.text.verified,
      audioVerified: it.audio.verified,
      textFix:
        tw && tw.origin === 'volunteer' && tw.text && tw.text.trim() !== line?.text.trim()
          ? { text: tw.text, by: tw.by, score: tw.up - tw.down, verified: it.text.verified }
          : null,
      audioFix:
        aw && aw.origin === 'volunteer'
          ? {
              candidateId: aw.id,
              by: aw.by,
              score: aw.up - aw.down,
              verified: it.audio.verified,
              takeId: line ? (crowdTakes(line.id).get(aw.id)?.id ?? null) : null,
            }
          : null,
      votes,
      aiIssues: { text: aiReasons(it.text), audio: aiReasons(it.audio) },
      comments: it.comments ?? [],
    };
  });
  const count = (s: CrowdItemResult['status']) => lines.filter((l) => l.status === s).length;
  return {
    link,
    url: link ? `${link.server}/p/${link.slug}` : null,
    totals: {
      items: lines.length,
      verified: count('verified'),
      disputed: count('disputed'),
      open: count('open'),
      textFixes: lines.filter((l) => l.textFix).length,
      recordings: lines.filter((l) => l.audioFix).length,
    },
    lines,
  };
}

/** The last results read back, without calling the server. */
export function crowdStatus(projectId: string): CrowdStatus {
  const p = getProject(projectId);
  const r = db().prepare('SELECT results FROM crowd_links WHERE project_id = ?').get(p.id) as Row | undefined;
  return summarize(p.id, r?.results ? (JSON.parse(r.results as string) as CrowdResults) : null);
}

export interface CrowdPullOptions {
  /** Approve the take of lines whose audio the crowd verified (the AI take, or the imported recording). */
  approveVerified?: boolean;
}

/**
 * Read the results back. Winning volunteer recordings (score above zero) are downloaded once and added as
 * takes (provider "crowd"); text fixes are only listed (apply them with applyCrowdText).
 */
export async function pullCrowd(
  projectId: string,
  opts: CrowdPullOptions = {},
): Promise<CrowdStatus & { imported: number; approved: number }> {
  const p = getProject(projectId);
  const link = getCrowdLink(p.id);
  if (!link) throw new Error('This project is not published to a crowd page.');
  const results = await call<CrowdResults>(link, 'GET', `/projects/${link.slug}/results`);
  if (results.protocol !== CROWD_PROTOCOL)
    throw new Error(`The crowd page speaks protocol ${results.protocol}; this Rawi speaks ${CROWD_PROTOCOL}.`);
  const byKey = new Map(getLines(p.id).map((l) => [l.key, l]));
  let imported = 0;
  let approved = 0;
  for (const it of results.items) {
    const line = byKey.get(it.key);
    if (!line) continue;
    const w = it.audio.winner;
    let takeId: string | null = null;
    if (w && w.origin === 'volunteer' && w.audioUrl && w.up - w.down > 0) {
      const have = crowdTakes(line.id).get(w.id);
      if (have) takeId = have.id;
      else {
        takeId = await importRecording(p.id, line, w.id, w.audioUrl, w.by, link);
        imported++;
      }
    }
    if (opts.approveVerified && it.audio.verified) {
      // The AI audio won: approve the take that was published (approved one, else newest).
      const id = takeId ?? (w?.origin === 'ai' ? (takeOf(line)?.id ?? null) : null);
      // Not when the crowd prefers another text: the audio says the old one.
      const textFixed = it.text.winner?.origin === 'volunteer' && it.text.winner.text?.trim() !== line.text.trim();
      if (id && line.approvedTakeId !== id && !textFixed) {
        approveTake(id);
        approved++;
      }
    }
  }
  db()
    .prepare('UPDATE crowd_links SET pulled_at = ?, results = ? WHERE project_id = ?')
    .run(now(), JSON.stringify(results), p.id);
  emit('crowd.pulled', { projectId: p.id, project: p.name, imported, approved });
  return { ...summarize(p.id, results), imported, approved };
}

const EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/wav': 'wav',
};

async function importRecording(
  projectId: string,
  line: Line,
  candidateId: string,
  url: string,
  by: string | null,
  link: CrowdLink,
): Promise<string> {
  // Only fetch audio from the linked server.
  if (!url.startsWith(`${new URL(link.server).origin}/`)) throw new Error(`Unexpected audio address ${url}`);
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Could not download a recording (HTTP ${res.status}).`);
  const mime = (res.headers.get('content-type') ?? 'audio/webm').split(';')[0]?.trim() || 'audio/webm';
  const buf = Buffer.from(await res.arrayBuffer());
  const id = crypto.randomUUID();
  const file = path.join(takesDir(projectId), `${id}.${EXT[mime] ?? 'webm'}`);
  fs.writeFileSync(file, buf);
  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
  db()
    .prepare(
      `INSERT INTO takes(id, line_id, provider, model, voice, settings, text_used, hash, file, mime, duration_ms, chars, source, created_at)
       VALUES (?, ?, 'crowd', NULL, ?, ?, ?, ?, ?, ?, ?, 0, 'crowd', ?)`,
    )
    .run(
      id,
      line.id,
      by,
      JSON.stringify({ crowdCandidateId: candidateId, by, server: link.server }),
      line.text,
      hash,
      file,
      mime,
      await durationMs(file),
      now(),
    );
  db()
    .prepare("UPDATE lines SET status = CASE WHEN status = 'draft' THEN 'generated' ELSE status END WHERE id = ?")
    .run(line.id);
  return id;
}

/** Use the crowd's winning text for a line. Like any text edit, it drops the line's tashkeel and approval. */
export function applyCrowdText(projectId: string, key: string): Line {
  const p = getProject(projectId);
  const fix = crowdStatus(p.id).lines.find((l) => l.key === key)?.textFix;
  if (!fix) throw new Error(`No crowd text fix for "${key}" (pull the results first).`);
  upsertLines(p.id, [{ key, text: fix.text, tashkeel: null }]);
  const line = getLines(p.id, { keys: [key] })[0];
  if (!line) throw new Error(`No line "${key}".`);
  return getLine(line.id);
}
