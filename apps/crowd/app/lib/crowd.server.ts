import { env } from 'cloudflare:workers';
import {
  CROWD_PROTOCOL,
  CROWD_REASONS,
  type CrowdCandidate,
  type CrowdComment,
  type CrowdItemInput,
  type CrowdItemResult,
  type CrowdItemsReply,
  type CrowdKind,
  type CrowdProjectInput,
  type CrowdResults,
  itemStatus,
  pickWinner,
} from '@rawi/core/crowd-protocol';
import { publicUrl } from './db.server';
import { EMPTY_STATS, points, type Stats, streaks } from './progress';

/*
 * The crowd's data on D1 (raw SQL; the schema and migrations come from app/db/schema.ts).
 * A candidate is one version of an item's text or audio: the AI's (from Rawi) or a volunteer's.
 * Votes go to candidates; counts are cached on candidates, items and projects for cheap reads.
 */

const D = () => env.DB;
const now = () => Date.now();
const uid = () => crypto.randomUUID();

export const LIMITS = {
  textChars: 1000,
  recordingBytes: 3 * 1024 * 1024,
  recordingSeconds: 45,
  votesPerDay: { anon: 300, user: 2000 },
  contributionsPerDay: 150,
  commentChars: 500,
  commentsPerDay: 50,
};

export const AUDIO_TYPES: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
};

export interface ProjectRow {
  slug: string;
  title: string;
  description: string | null;
  source_lang: string | null;
  lang: string;
  approvals_needed: number;
  open: number;
  item_count: number;
  verified_count: number;
  updated_at: number;
}

export interface ItemRow {
  id: string;
  project_slug: string;
  key: string;
  sort: number;
  source_text: string | null;
  note: string | null;
  duration_ms: number | null;
  status: string;
  votes: number;
  removed: number;
}

export interface CandidateRow {
  id: string;
  item_id: string;
  kind: CrowdKind;
  origin: 'ai' | 'volunteer';
  text: string | null;
  audio_key: string | null;
  audio_mime: string | null;
  user_id: string | null;
  current: number;
  hidden: number;
  up: number;
  down: number;
  created_at: number;
  credit_name?: string | null;
}

const LISTED = 'c.current = 1 AND c.hidden = 0';
const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();

/* ------------------------------------------------------------------ projects */

export async function listProjects(): Promise<ProjectRow[]> {
  const r = await D()
    .prepare('SELECT * FROM projects WHERE open = 1 AND item_count > 0 ORDER BY updated_at DESC')
    .all<ProjectRow>();
  return r.results;
}

export async function getProject(slug: string): Promise<ProjectRow | null> {
  return D().prepare('SELECT * FROM projects WHERE slug = ?').bind(slug).first<ProjectRow>();
}

export async function upsertProject(slug: string, p: CrowdProjectInput): Promise<void> {
  const approvals = Math.min(50, Math.max(1, Math.round(p.approvalsNeeded)));
  const prev = await getProject(slug);
  await D()
    .prepare(
      `INSERT INTO projects(slug, title, description, source_lang, lang, approvals_needed, open, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET title = excluded.title, description = excluded.description,
         source_lang = excluded.source_lang, lang = excluded.lang, approvals_needed = excluded.approvals_needed,
         open = excluded.open, updated_at = excluded.updated_at`,
    )
    .bind(
      slug,
      p.title.slice(0, 200),
      p.description?.slice(0, 2000) ?? null,
      p.sourceLang,
      p.lang,
      approvals,
      p.open ? 1 : 0,
      now(),
      now(),
    )
    .run();
  // A new threshold changes which items are verified.
  if (prev && prev.approvals_needed !== approvals) {
    const ids = await D()
      .prepare('SELECT id FROM items WHERE project_slug = ? AND removed = 0')
      .bind(slug)
      .all<{ id: string }>();
    for (const { id } of ids.results) await recomputeItem(id, approvals);
    await recomputeProject(slug);
  }
}

async function recomputeProject(slug: string): Promise<void> {
  await D()
    .prepare(
      `UPDATE projects SET
         item_count = (SELECT count(*) FROM items WHERE project_slug = ?1 AND removed = 0),
         verified_count = (SELECT count(*) FROM items WHERE project_slug = ?1 AND removed = 0 AND status = 'verified')
       WHERE slug = ?1`,
    )
    .bind(slug)
    .run();
}

/* --------------------------------------------------------------------- items */

async function listed(itemId: string): Promise<CandidateRow[]> {
  const r = await D()
    .prepare(
      `SELECT c.*, u.credit_name FROM candidates c LEFT JOIN user u ON u.id = c.user_id
       WHERE c.item_id = ? AND ${LISTED} ORDER BY c.created_at`,
    )
    .bind(itemId)
    .all<CandidateRow>();
  return r.results;
}

const asWin = (c: CandidateRow) => ({ ...c, createdAt: c.created_at });

/** Cache the item's status and vote count from its listed candidates. */
async function recomputeItem(itemId: string, approvals: number): Promise<void> {
  const cs = await listed(itemId);
  const kinds = (['text', 'audio'] as const).map((k) => {
    const of = cs.filter((c) => c.kind === k).map(asWin);
    return { has: of.length > 0, ...pickWinner(of, approvals) };
  });
  const votes = cs.reduce((n, c) => n + c.up + c.down, 0);
  await D()
    .prepare('UPDATE items SET status = ?, votes = ?, updated_at = ? WHERE id = ?')
    .bind(itemStatus(kinds), votes, now(), itemId)
    .run();
}

/** Rawi publishes lines. AI text/audio that changed replaces the old AI version (votes start again). */
export async function publishItems(slug: string, input: CrowdItemInput[], prune: boolean): Promise<CrowdItemsReply> {
  const project = await getProject(slug);
  if (!project) throw new Response('Publish the project first', { status: 404 });
  const existing = new Map(
    (await D().prepare('SELECT * FROM items WHERE project_slug = ?').bind(slug).all<ItemRow>()).results.map((i) => [
      i.key,
      i,
    ]),
  );
  const have = new Set(
    (await D().prepare('SELECT sha FROM ai_audio').all<{ sha: string }>()).results.map((r) => r.sha),
  );
  const missing = new Set<string>();
  let added = 0;
  let changed = 0;
  const seen = new Set<string>();
  const touched: string[] = [];

  for (const [sort, it] of input.entries()) {
    const key = String(it.key ?? '').slice(0, 200);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const text = norm(String(it.text ?? '')).slice(0, 5000);
    const audioSha = it.audioSha && /^[a-f0-9]{64}$/.test(it.audioSha) ? it.audioSha : null;
    let item = existing.get(key);
    const stmts: D1PreparedStatement[] = [];
    if (!item) {
      const id = uid();
      await D()
        .prepare(
          `INSERT INTO items(id, project_slug, key, sort, source_text, note, duration_ms, status, votes, removed, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'open', 0, 0, ?)`,
        )
        .bind(id, slug, key, sort, it.sourceText ?? null, it.note ?? null, it.durationMs ?? null, now())
        .run();
      item = {
        id,
        project_slug: slug,
        key,
        sort,
        source_text: null,
        note: null,
        duration_ms: null,
        status: 'open',
        votes: 0,
        removed: 0,
      };
      added++;
    } else {
      stmts.push(
        D()
          .prepare('UPDATE items SET sort = ?, source_text = ?, note = ?, duration_ms = ?, removed = 0 WHERE id = ?')
          .bind(sort, it.sourceText ?? null, it.note ?? null, it.durationMs ?? null, item.id),
      );
    }
    const cs = (
      await D().prepare('SELECT * FROM candidates WHERE item_id = ? AND current = 1').bind(item.id).all<CandidateRow>()
    ).results;
    let didChange = false;

    // Text: the AI's current version, unless a volunteer's identical text already stands for it.
    const aiText = cs.find((c) => c.kind === 'text' && c.origin === 'ai');
    const sameVolunteer = cs.find((c) => c.kind === 'text' && c.origin === 'volunteer' && norm(c.text ?? '') === text);
    if (text && (!aiText || norm(aiText.text ?? '') !== text)) {
      if (aiText) stmts.push(D().prepare('UPDATE candidates SET current = 0 WHERE id = ?').bind(aiText.id));
      if (!sameVolunteer)
        stmts.push(
          D()
            .prepare(
              `INSERT INTO candidates(id, item_id, kind, origin, text, current, hidden, up, down, created_at)
               VALUES (?, ?, 'text', 'ai', ?, 1, 0, 0, 0, ?)`,
            )
            .bind(uid(), item.id, text, now()),
        );
      didChange = true;
    }

    // Audio: a new sha replaces the AI take; a pulled volunteer recording simply stays as it is.
    const aiAudio = cs.find((c) => c.kind === 'audio' && c.origin === 'ai');
    const wantKey = audioSha ? `ai/${audioSha}.mp3` : null;
    if ((aiAudio?.audio_key ?? null) !== wantKey) {
      if (aiAudio) stmts.push(D().prepare('UPDATE candidates SET current = 0 WHERE id = ?').bind(aiAudio.id));
      if (wantKey && audioSha) {
        const ready = have.has(audioSha);
        if (!ready) missing.add(audioSha);
        stmts.push(
          D()
            .prepare(
              `INSERT INTO candidates(id, item_id, kind, origin, audio_key, audio_mime, current, hidden, up, down, created_at)
               VALUES (?, ?, 'audio', 'ai', ?, 'audio/mpeg', 1, ?, 0, 0, ?)`,
            )
            .bind(uid(), item.id, wantKey, ready ? 0 : 1, now()),
        );
      }
      didChange = true;
    }
    if (stmts.length) await D().batch(stmts);
    if (didChange && existing.has(key)) changed++;
    touched.push(item.id);
  }

  let removed = 0;
  if (prune) {
    const gone = [...existing.values()].filter((i) => !seen.has(i.key) && !i.removed);
    for (const i of gone) await D().prepare('UPDATE items SET removed = 1 WHERE id = ?').bind(i.id).run();
    removed = gone.length;
  }
  for (const id of touched) await recomputeItem(id, project.approvals_needed);
  await recomputeProject(slug);
  return { missingAudio: [...missing], added, changed, removed };
}

/** Store AI audio uploaded by Rawi; its candidates become visible. */
export async function putAiAudio(sha: string, body: ArrayBuffer): Promise<void> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  const hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== sha) throw new Response('The audio does not match its sha', { status: 400 });
  await env.AUDIO.put(`ai/${sha}.mp3`, body, { httpMetadata: { contentType: 'audio/mpeg' } });
  await D().batch([
    D()
      .prepare('INSERT OR IGNORE INTO ai_audio(sha, size, created_at) VALUES (?, ?, ?)')
      .bind(sha, body.byteLength, now()),
    D().prepare("UPDATE candidates SET hidden = 0 WHERE audio_key = ? AND origin = 'ai'").bind(`ai/${sha}.mp3`),
  ]);
  const items = await D()
    .prepare(
      `SELECT DISTINCT i.id, i.project_slug, p.approvals_needed FROM candidates c JOIN items i ON i.id = c.item_id
       JOIN projects p ON p.slug = i.project_slug WHERE c.audio_key = ?`,
    )
    .bind(`ai/${sha}.mp3`)
    .all<{ id: string; project_slug: string; approvals_needed: number }>();
  for (const i of items.results) await recomputeItem(i.id, i.approvals_needed);
  for (const slug of new Set(items.results.map((i) => i.project_slug))) await recomputeProject(slug);
}

/* ------------------------------------------------------------------- results */

const toCandidate = (c: CandidateRow): CrowdCandidate => ({
  id: c.id,
  kind: c.kind,
  origin: c.origin,
  text: c.text,
  audioUrl: c.audio_key ? publicUrl(`media/${c.audio_key}`) : null,
  by: c.credit_name ?? null,
  up: c.up,
  down: c.down,
  createdAt: c.created_at,
});

export async function results(slug: string): Promise<CrowdResults | null> {
  const project = await getProject(slug);
  if (!project) return null;
  const items = (
    await D()
      .prepare('SELECT * FROM items WHERE project_slug = ? AND removed = 0 ORDER BY sort')
      .bind(slug)
      .all<ItemRow>()
  ).results;
  const cs = (
    await D()
      .prepare(
        `SELECT c.*, u.credit_name FROM candidates c JOIN items i ON i.id = c.item_id LEFT JOIN user u ON u.id = c.user_id
         WHERE i.project_slug = ? AND i.removed = 0 AND ${LISTED} ORDER BY c.created_at`,
      )
      .bind(slug)
      .all<CandidateRow>()
  ).results;
  const byItem = new Map<string, CandidateRow[]>();
  for (const c of cs) byItem.set(c.item_id, [...(byItem.get(c.item_id) ?? []), c]);
  const why = (
    await D()
      .prepare(
        `SELECT v.candidate_id, v.reason, count(*) AS n FROM votes v JOIN candidates c ON c.id = v.candidate_id
         JOIN items i ON i.id = c.item_id WHERE i.project_slug = ? AND v.value = -1 AND v.reason IS NOT NULL
         GROUP BY v.candidate_id, v.reason`,
      )
      .bind(slug)
      .all<{ candidate_id: string; reason: string; n: number }>()
  ).results;
  const reasons = new Map<string, Record<string, number>>();
  for (const r of why) reasons.set(r.candidate_id, { ...(reasons.get(r.candidate_id) ?? {}), [r.reason]: r.n });
  const talk = (
    await D()
      .prepare(
        `SELECT m.item_id, m.body, m.created_at, u.credit_name FROM comments m JOIN items i ON i.id = m.item_id
         JOIN user u ON u.id = m.user_id WHERE i.project_slug = ? AND m.hidden = 0 ORDER BY m.created_at`,
      )
      .bind(slug)
      .all<{ item_id: string; body: string; created_at: number; credit_name: string | null }>()
  ).results;
  const commentsOf = new Map<string, CrowdComment[]>();
  for (const m of talk)
    commentsOf.set(m.item_id, [
      ...(commentsOf.get(m.item_id) ?? []),
      { by: m.credit_name, body: m.body, createdAt: m.created_at },
    ]);
  const toResult = (c: CandidateRow): CrowdCandidate => {
    const r = reasons.get(c.id);
    return r ? { ...toCandidate(c), reasons: r } : toCandidate(c);
  };
  return {
    protocol: CROWD_PROTOCOL,
    slug,
    approvalsNeeded: project.approvals_needed,
    items: items.map((i): CrowdItemResult => {
      const of = (k: CrowdKind) => {
        const list = (byItem.get(i.id) ?? []).filter((c) => c.kind === k);
        const w = pickWinner(list.map(asWin), project.approvals_needed);
        const winner = w.winner ? (list.find((c) => c.id === w.winner?.id) ?? null) : null;
        return { winner: winner ? toResult(winner) : null, verified: w.verified, candidates: list.map(toResult) };
      };
      return {
        key: i.key,
        status: i.status as CrowdItemResult['status'],
        text: of('text'),
        audio: of('audio'),
        comments: commentsOf.get(i.id) ?? [],
      };
    }),
  };
}

/* ---------------------------------------------------------------- volunteers */

type ViewCandidate = CandidateRow & { myVote: number; myReason: string | null; reasons: Record<string, number> };

export interface ItemView {
  item: ItemRow;
  text: ViewCandidate[];
  audio: ViewCandidate[];
  winners: { text: string | null; audio: string | null };
}

export async function itemView(slug: string, key: string, voter: string | null): Promise<ItemView | null> {
  const project = await getProject(slug);
  const item = await D()
    .prepare('SELECT * FROM items WHERE project_slug = ? AND key = ? AND removed = 0')
    .bind(slug, key)
    .first<ItemRow>();
  if (!project || !item) return null;
  const cs = await listed(item.id);
  const mine = new Map<string, { value: number; reason: string | null }>();
  if (voter) {
    const r = await D()
      .prepare(
        'SELECT v.candidate_id, v.value, v.reason FROM votes v JOIN candidates c ON c.id = v.candidate_id WHERE c.item_id = ? AND v.voter = ?',
      )
      .bind(item.id, voter)
      .all<{ candidate_id: string; value: number; reason: string | null }>();
    for (const v of r.results) mine.set(v.candidate_id, { value: v.value, reason: v.reason });
  }
  const why = await D()
    .prepare(
      `SELECT v.candidate_id, v.reason, count(*) AS n FROM votes v JOIN candidates c ON c.id = v.candidate_id
       WHERE c.item_id = ? AND v.value = -1 AND v.reason IS NOT NULL GROUP BY v.candidate_id, v.reason`,
    )
    .bind(item.id)
    .all<{ candidate_id: string; reason: string; n: number }>();
  const reasons = new Map<string, Record<string, number>>();
  for (const r of why.results) reasons.set(r.candidate_id, { ...(reasons.get(r.candidate_id) ?? {}), [r.reason]: r.n });
  const withVote = (c: CandidateRow): ViewCandidate => ({
    ...c,
    myVote: mine.get(c.id)?.value ?? 0,
    myReason: mine.get(c.id)?.reason ?? null,
    reasons: reasons.get(c.id) ?? {},
  });
  const win = (k: CrowdKind) =>
    pickWinner(cs.filter((c) => c.kind === k).map(asWin), project.approvals_needed).winner?.id ?? null;
  return {
    item,
    text: cs.filter((c) => c.kind === 'text').map(withVote),
    audio: cs.filter((c) => c.kind === 'audio').map(withVote),
    winners: { text: win('text'), audio: win('audio') },
  };
}

/** The next item for this voter: not verified, not yet voted on by them, quietest first. */
export async function nextItemKey(slug: string, voter: string | null, skip: string[]): Promise<string | null> {
  const skipSql = skip.length ? `AND i.key NOT IN (${skip.map(() => '?').join(',')})` : '';
  const r = await D()
    .prepare(
      `SELECT i.key FROM items i WHERE i.project_slug = ? AND i.removed = 0 AND i.status != 'verified'
       AND EXISTS (SELECT 1 FROM candidates c WHERE c.item_id = i.id AND ${LISTED})
       AND NOT EXISTS (SELECT 1 FROM votes v JOIN candidates c ON c.id = v.candidate_id WHERE c.item_id = i.id AND v.voter = ?)
       ${skipSql} ORDER BY i.votes, i.sort LIMIT 1`,
    )
    .bind(slug, voter ?? '', ...skip)
    .first<{ key: string }>();
  return r?.key ?? null;
}

export async function listItems(slug: string, status: string | null, page: number) {
  const where = status ? 'AND status = ?' : '';
  const args: (string | number)[] = [slug, ...(status ? [status] : []), 50, page * 50];
  const r = await D()
    .prepare(
      `SELECT items.*, (SELECT c.text FROM candidates c WHERE c.item_id = items.id AND c.kind = 'text' AND ${LISTED}
         ORDER BY c.up - c.down DESC, c.origin = 'ai' DESC, c.created_at LIMIT 1) AS lead_text
       FROM items WHERE project_slug = ? AND removed = 0 ${where} ORDER BY sort LIMIT ? OFFSET ?`,
    )
    .bind(...args)
    .all<ItemRow & { lead_text: string | null }>();
  return r.results;
}

async function candidateContext(candidateId: string) {
  return D()
    .prepare(
      `SELECT c.*, i.project_slug, p.approvals_needed, p.open FROM candidates c JOIN items i ON i.id = c.item_id
       JOIN projects p ON p.slug = i.project_slug WHERE c.id = ? AND ${LISTED} AND i.removed = 0`,
    )
    .bind(candidateId)
    .first<CandidateRow & { project_slug: string; approvals_needed: number; open: number }>();
}

async function countSince(sql: string, ...args: (string | number)[]): Promise<number> {
  return (
    (
      await D()
        .prepare(sql)
        .bind(...args)
        .first<{ n: number }>()
    )?.n ?? 0
  );
}

/**
 * value 1 = up, -1 = down, 0 = take the vote back; a down vote may say why (CROWD_REASONS of its kind).
 * Returns an error message, or null.
 */
export async function vote(
  candidateId: string,
  voter: string,
  userId: string | null,
  value: number,
  reason: string | null = null,
): Promise<string | null> {
  if (![1, -1, 0].includes(value)) return 'bad vote';
  const c = await candidateContext(candidateId);
  if (!c) return 'gone';
  const why = value === -1 && reason && CROWD_REASONS[c.kind]?.includes(reason) ? reason : null;
  if (!c.open) return 'closed';
  if (userId && c.user_id === userId) return 'own';
  const cap = voter.startsWith('u:') ? LIMITS.votesPerDay.user : LIMITS.votesPerDay.anon;
  if (
    value !== 0 &&
    (await countSince(
      'SELECT count(*) AS n FROM votes WHERE voter = ? AND created_at > ?',
      voter,
      now() - 86_400_000,
    )) >= cap
  )
    return 'limit';
  const write =
    value === 0
      ? D().prepare('DELETE FROM votes WHERE candidate_id = ? AND voter = ?').bind(candidateId, voter)
      : D()
          .prepare(
            `INSERT INTO votes(candidate_id, voter, value, reason, created_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(candidate_id, voter) DO UPDATE SET value = excluded.value, reason = excluded.reason`,
          )
          .bind(candidateId, voter, value, why, now());
  await D().batch([
    write,
    D()
      .prepare(
        `UPDATE candidates SET up = (SELECT count(*) FROM votes WHERE candidate_id = ?1 AND value = 1),
           down = (SELECT count(*) FROM votes WHERE candidate_id = ?1 AND value = -1) WHERE id = ?1`,
      )
      .bind(candidateId),
  ]);
  await recomputeItem(c.item_id, c.approvals_needed);
  await recomputeProject(c.project_slug);
  return null;
}

export async function itemFor(slug: string, key: string) {
  return D()
    .prepare(
      `SELECT i.*, p.approvals_needed, p.open FROM items i JOIN projects p ON p.slug = i.project_slug
       WHERE i.project_slug = ? AND i.key = ? AND i.removed = 0`,
    )
    .bind(slug, key)
    .first<ItemRow & { approvals_needed: number; open: number }>();
}

const contributionsToday = (userId: string) =>
  countSince(
    "SELECT count(*) AS n FROM candidates WHERE user_id = ? AND origin = 'volunteer' AND created_at > ?",
    userId,
    now() - 86_400_000,
  );

/** A volunteer's version of the text. If someone already suggested the same text, it counts as an up vote. */
export async function suggestText(slug: string, key: string, userId: string, raw: string): Promise<string | null> {
  const text = norm(raw);
  if (!text) return 'empty';
  if (text.length > LIMITS.textChars) return 'long';
  const item = await itemFor(slug, key);
  if (!item) return 'gone';
  if (!item.open) return 'closed';
  if ((await contributionsToday(userId)) >= LIMITS.contributionsPerDay) return 'limit';
  const same = (await listed(item.id)).find((c) => c.kind === 'text' && norm(c.text ?? '') === text);
  if (same) {
    await vote(same.id, `u:${userId}`, userId, 1);
    return null;
  }
  await D()
    .prepare(
      `INSERT INTO candidates(id, item_id, kind, origin, text, user_id, current, hidden, up, down, created_at)
       VALUES (?, ?, 'text', 'volunteer', ?, ?, 1, 0, 0, 0, ?)`,
    )
    .bind(uid(), item.id, text, userId, now())
    .run();
  await recomputeItem(item.id, item.approvals_needed);
  return null;
}

/** A volunteer's own recording of the line. */
export async function addRecording(slug: string, key: string, userId: string, file: File): Promise<string | null> {
  const mime = file.type.split(';')[0]?.trim() ?? '';
  const ext = AUDIO_TYPES[mime];
  if (!ext) return 'type';
  if (file.size < 1000) return 'empty';
  if (file.size > LIMITS.recordingBytes) return 'long';
  const item = await itemFor(slug, key);
  if (!item) return 'gone';
  if (!item.open) return 'closed';
  if ((await contributionsToday(userId)) >= LIMITS.contributionsPerDay) return 'limit';
  const id = uid();
  const audioKey = `rec/${id}.${ext}`;
  await env.AUDIO.put(audioKey, await file.arrayBuffer(), { httpMetadata: { contentType: mime } });
  await D()
    .prepare(
      `INSERT INTO candidates(id, item_id, kind, origin, audio_key, audio_mime, user_id, current, hidden, up, down, created_at)
       VALUES (?, ?, 'audio', 'volunteer', ?, ?, ?, 1, 0, 0, 0, ?)`,
    )
    .bind(id, item.id, audioKey, mime, userId, now())
    .run();
  await recomputeItem(item.id, item.approvals_needed);
  return null;
}

/* --------------------------------------------------------------------- media */

/** Audio of a listed candidate (hidden recordings are not served). */
export async function media(key: string, request: Request): Promise<Response> {
  if (!/^(ai\/[a-f0-9]{64}\.mp3|rec\/[a-f0-9-]{36}\.(webm|ogg|m4a|mp3|wav))$/.test(key))
    return new Response('Not found', { status: 404 });
  if (key.startsWith('rec/')) {
    const ok = await D().prepare('SELECT 1 AS ok FROM candidates WHERE audio_key = ? AND hidden = 0').bind(key).first();
    if (!ok) return new Response('Not found', { status: 404 });
  }
  const range = request.headers.get('Range');
  const obj = await env.AUDIO.get(key, range ? { range: request.headers } : undefined);
  if (!obj) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', key.startsWith('ai/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
  if (range && 'range' in obj && obj.range && 'offset' in obj.range) {
    const off = obj.range.offset ?? 0;
    const len = obj.range.length ?? obj.size - off;
    headers.set('Content-Range', `bytes ${off}-${off + len - 1}/${obj.size}`);
    headers.set('Content-Length', String(len));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(obj.size));
  return new Response(obj.body, { headers });
}

/* --------------------------------------------------------------- moderation */

export async function recentContributions(limit = 100) {
  return (
    await D()
      .prepare(
        `SELECT c.*, i.key AS item_key, i.project_slug, u.name AS user_name, u.email AS user_email, u.banned AS user_banned
         FROM candidates c JOIN items i ON i.id = c.item_id LEFT JOIN user u ON u.id = c.user_id
         WHERE c.origin = 'volunteer' ORDER BY c.created_at DESC LIMIT ?`,
      )
      .bind(limit)
      .all<
        CandidateRow & {
          item_key: string;
          project_slug: string;
          user_name: string | null;
          user_email: string | null;
          user_banned: number | null;
        }
      >()
  ).results;
}

async function recomputeCandidatesOf(where: string, arg: string) {
  const r = await D()
    .prepare(
      `SELECT DISTINCT i.id, i.project_slug, p.approvals_needed FROM candidates c JOIN items i ON i.id = c.item_id
       JOIN projects p ON p.slug = i.project_slug WHERE ${where}`,
    )
    .bind(arg)
    .all<{ id: string; project_slug: string; approvals_needed: number }>();
  for (const i of r.results) await recomputeItem(i.id, i.approvals_needed);
  for (const s of new Set(r.results.map((i) => i.project_slug))) await recomputeProject(s);
}

export async function setHidden(candidateId: string, hidden: boolean) {
  await D()
    .prepare("UPDATE candidates SET hidden = ? WHERE id = ? AND origin = 'volunteer'")
    .bind(hidden ? 1 : 0, candidateId)
    .run();
  await recomputeCandidatesOf('c.id = ?', candidateId);
}

/** Block an account and hide everything it contributed (votes stay counted only while not banned). */
export async function setBanned(userId: string, banned: boolean) {
  await D().batch([
    D()
      .prepare('UPDATE user SET banned = ? WHERE id = ?')
      .bind(banned ? 1 : 0, userId),
    D()
      .prepare("UPDATE candidates SET hidden = ? WHERE user_id = ? AND origin = 'volunteer'")
      .bind(banned ? 1 : 0, userId),
    D()
      .prepare('UPDATE comments SET hidden = ? WHERE user_id = ?')
      .bind(banned ? 1 : 0, userId),
  ]);
  if (banned) {
    await D().prepare('DELETE FROM votes WHERE voter = ?').bind(`u:${userId}`).run();
    await D()
      .prepare(
        `UPDATE candidates SET up = (SELECT count(*) FROM votes v WHERE v.candidate_id = candidates.id AND v.value = 1),
         down = (SELECT count(*) FROM votes v WHERE v.candidate_id = candidates.id AND v.value = -1)`,
      )
      .run();
  }
  await recomputeCandidatesOf('c.user_id = ?', userId);
}

/* ------------------------------------------------------------------ accounts */

export async function setProfile(userId: string, creditName: string | null, acceptTerms: boolean) {
  const name = creditName ? creditName.trim().slice(0, 60) : null;
  await D()
    .prepare(
      `UPDATE user SET credit_name = ?, terms_at = CASE WHEN ? = 1 AND terms_at IS NULL THEN ? ELSE terms_at END WHERE id = ?`,
    )
    .bind(name || null, acceptTerms ? 1 : 0, now(), userId)
    .run();
}

/** Delete an account with its votes, suggestions and recordings. */
export async function deleteAccount(userId: string) {
  const recs = await D()
    .prepare('SELECT audio_key FROM candidates WHERE user_id = ? AND audio_key IS NOT NULL')
    .bind(userId)
    .all<{ audio_key: string }>();
  if (recs.results.length) await env.AUDIO.delete(recs.results.map((r) => r.audio_key));
  const items = await D()
    .prepare(
      `SELECT DISTINCT i.id, i.project_slug, p.approvals_needed FROM candidates c JOIN items i ON i.id = c.item_id
       JOIN projects p ON p.slug = i.project_slug WHERE c.user_id = ?1
       OR c.id IN (SELECT candidate_id FROM votes WHERE voter = ?2)`,
    )
    .bind(userId, `u:${userId}`)
    .all<{ id: string; project_slug: string; approvals_needed: number }>();
  const voted = await D()
    .prepare('SELECT candidate_id FROM votes WHERE voter = ?')
    .bind(`u:${userId}`)
    .all<{ candidate_id: string }>();
  await D().batch([
    D().prepare('DELETE FROM votes WHERE voter = ?').bind(`u:${userId}`),
    D().prepare("DELETE FROM candidates WHERE user_id = ? AND origin = 'volunteer'").bind(userId),
    D().prepare('DELETE FROM comments WHERE user_id = ?').bind(userId),
    D().prepare('DELETE FROM user WHERE id = ?').bind(userId),
  ]);
  for (const { candidate_id } of voted.results)
    await D()
      .prepare(
        `UPDATE candidates SET up = (SELECT count(*) FROM votes WHERE candidate_id = ?1 AND value = 1),
         down = (SELECT count(*) FROM votes WHERE candidate_id = ?1 AND value = -1) WHERE id = ?1`,
      )
      .bind(candidate_id)
      .run();
  for (const i of items.results) await recomputeItem(i.id, i.approvals_needed);
  for (const s of new Set(items.results.map((i) => i.project_slug))) await recomputeProject(s);
}

/* ------------------------------------------------------------------ comments */

export interface CommentRow {
  id: string;
  user_id: string;
  body: string;
  created_at: number;
  credit_name: string | null;
}

export async function itemComments(itemId: string): Promise<CommentRow[]> {
  return (
    await D()
      .prepare(
        `SELECT m.id, m.user_id, m.body, m.created_at, u.credit_name FROM comments m JOIN user u ON u.id = m.user_id
         WHERE m.item_id = ? AND m.hidden = 0 ORDER BY m.created_at`,
      )
      .bind(itemId)
      .all<CommentRow>()
  ).results;
}

export async function addComment(slug: string, key: string, userId: string, raw: string): Promise<string | null> {
  const body = raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!body) return 'empty';
  if (body.length > LIMITS.commentChars) return 'long';
  const item = await itemFor(slug, key);
  if (!item) return 'gone';
  if (!item.open) return 'closed';
  const today = await countSince(
    'SELECT count(*) AS n FROM comments WHERE user_id = ? AND created_at > ?',
    userId,
    now() - 86_400_000,
  );
  if (today >= LIMITS.commentsPerDay) return 'limit';
  await D()
    .prepare('INSERT INTO comments(id, item_id, user_id, body, hidden, created_at) VALUES (?, ?, ?, ?, 0, ?)')
    .bind(uid(), item.id, userId, body, now())
    .run();
  return null;
}

/** A volunteer removes their own comment. */
export async function deleteComment(id: string, userId: string) {
  await D().prepare('DELETE FROM comments WHERE id = ? AND user_id = ?').bind(id, userId).run();
}

export async function setCommentHidden(id: string, hidden: boolean) {
  await D()
    .prepare('UPDATE comments SET hidden = ? WHERE id = ?')
    .bind(hidden ? 1 : 0, id)
    .run();
}

export async function recentComments(limit = 100) {
  return (
    await D()
      .prepare(
        `SELECT m.*, i.key AS item_key, i.project_slug, u.name AS user_name, u.email AS user_email, u.banned AS user_banned
         FROM comments m JOIN items i ON i.id = m.item_id JOIN user u ON u.id = m.user_id
         ORDER BY m.created_at DESC LIMIT ?`,
      )
      .bind(limit)
      .all<{
        id: string;
        user_id: string;
        body: string;
        hidden: number;
        created_at: number;
        item_key: string;
        project_slug: string;
        user_name: string;
        user_email: string;
        user_banned: number;
      }>()
  ).results;
}

/* ------------------------------------------------------------------ progress */

const DAY = 86_400_000;

/** Stats for a voter (anonymous or signed in); contributions only count for accounts. */
export async function voterStats(voter: string | null, userId: string | null): Promise<Stats> {
  if (!voter && !userId) return { ...EMPTY_STATS };
  const v = voter ?? '';
  const u = userId ?? '';
  const startOfDay = Math.floor(now() / DAY) * DAY;
  const [counts, days] = await D().batch([
    D()
      .prepare(
        `SELECT
           (SELECT count(*) FROM votes WHERE voter = ?1) AS votes,
           (SELECT count(DISTINCT c.item_id) FROM votes v JOIN candidates c ON c.id = v.candidate_id WHERE v.voter = ?1) AS lines,
           (SELECT count(*) FROM votes WHERE voter = ?1 AND created_at >= ?3) AS today,
           (SELECT count(*) FROM candidates WHERE user_id = ?2 AND origin = 'volunteer' AND kind = 'text') AS suggestions,
           (SELECT count(*) FROM candidates WHERE user_id = ?2 AND origin = 'volunteer' AND kind = 'audio') AS recordings,
           (SELECT count(*) FROM candidates c JOIN items i ON i.id = c.item_id JOIN projects p ON p.slug = i.project_slug
              WHERE c.user_id = ?2 AND c.origin = 'volunteer' AND c.hidden = 0 AND c.up - c.down >= p.approvals_needed) AS accepted,
           (SELECT count(DISTINCT c.item_id) FROM votes v JOIN candidates c ON c.id = v.candidate_id
              JOIN items i ON i.id = c.item_id WHERE v.voter = ?1 AND v.value = 1 AND i.status = 'verified') AS helpedVerify,
           (SELECT count(*) FROM comments WHERE user_id = ?2) AS comments`,
      )
      .bind(v, u, startOfDay),
    D()
      .prepare(
        `SELECT DISTINCT d FROM (
           SELECT created_at / 86400000 AS d FROM votes WHERE voter = ?1
           UNION SELECT created_at / 86400000 FROM candidates WHERE user_id = ?2 AND origin = 'volunteer'
           UNION SELECT created_at / 86400000 FROM comments WHERE user_id = ?2
         ) ORDER BY d DESC LIMIT 400`,
      )
      .bind(v, u),
  ]);
  const c = (counts?.results[0] ?? {}) as Partial<Stats>;
  const s = streaks((days?.results ?? []).map((r) => Number((r as { d: number }).d)));
  return { ...EMPTY_STATS, ...c, ...s };
}

export interface LeaderRow {
  name: string;
  votes: number;
  contributions: number;
  accepted: number;
  points: number;
  me: boolean;
}

/** Volunteers who chose a credit name, ranked by points since `since` (0 = all time). */
export async function leaderboard(since: number, meId: string | null, limit = 50): Promise<LeaderRow[]> {
  const r = await D()
    .prepare(
      `SELECT u.id, u.credit_name AS name,
         (SELECT count(*) FROM votes v WHERE v.voter = 'u:' || u.id AND v.created_at >= ?1) AS votes,
         (SELECT count(*) FROM candidates c WHERE c.user_id = u.id AND c.origin = 'volunteer' AND c.hidden = 0
            AND c.created_at >= ?1) AS contributions,
         (SELECT count(*) FROM candidates c JOIN items i ON i.id = c.item_id JOIN projects p ON p.slug = i.project_slug
            WHERE c.user_id = u.id AND c.origin = 'volunteer' AND c.hidden = 0 AND c.created_at >= ?1
            AND c.up - c.down >= p.approvals_needed) AS accepted
       FROM user u WHERE u.credit_name IS NOT NULL AND u.credit_name != '' AND u.banned = 0`,
    )
    .bind(since)
    .all<{ id: string; name: string; votes: number; contributions: number; accepted: number }>();
  return r.results
    .map((x) => ({
      name: x.name,
      votes: x.votes,
      contributions: x.contributions,
      accepted: x.accepted,
      points: points(x),
      me: x.id === meId,
    }))
    .filter((x) => x.points > 0)
    .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Who helped a project: named volunteers with what they did, and how many people helped in all. */
export async function projectCredits(slug: string) {
  const [named, total] = await D().batch([
    D()
      .prepare(
        `SELECT u.credit_name AS name,
           (SELECT count(*) FROM votes v JOIN candidates c ON c.id = v.candidate_id JOIN items i ON i.id = c.item_id
              WHERE v.voter = 'u:' || u.id AND i.project_slug = ?1) AS votes,
           (SELECT count(*) FROM candidates c JOIN items i ON i.id = c.item_id WHERE c.user_id = u.id
              AND c.origin = 'volunteer' AND c.hidden = 0 AND c.kind = 'text' AND i.project_slug = ?1) AS texts,
           (SELECT count(*) FROM candidates c JOIN items i ON i.id = c.item_id WHERE c.user_id = u.id
              AND c.origin = 'volunteer' AND c.hidden = 0 AND c.kind = 'audio' AND i.project_slug = ?1) AS voices
         FROM user u WHERE u.credit_name IS NOT NULL AND u.credit_name != '' AND u.banned = 0`,
      )
      .bind(slug),
    D()
      .prepare(
        `SELECT count(DISTINCT v.voter) AS n FROM votes v JOIN candidates c ON c.id = v.candidate_id
         JOIN items i ON i.id = c.item_id WHERE i.project_slug = ?`,
      )
      .bind(slug),
  ]);
  const people = ((named?.results ?? []) as { name: string; votes: number; texts: number; voices: number }[])
    .filter((p) => p.votes + p.texts + p.voices > 0)
    .sort((a, b) => b.voices + b.texts - (a.voices + a.texts) || b.votes - a.votes);
  return { people, helpers: Number((total?.results[0] as { n: number } | undefined)?.n ?? 0) };
}

/* -------------------------------------------------------------------- export */

/** Every project, open or closed (for admins). */
export async function allProjects(): Promise<ProjectRow[]> {
  return (await D().prepare('SELECT * FROM projects ORDER BY title').all<ProjectRow>()).results;
}

/** One row per line: source, AI and winning versions, votes, down-vote reasons, counts. */
export async function exportLines(slug: string | null) {
  const projects = slug ? [await getProject(slug)].filter((p) => p !== null) : await allProjects();
  const rows: (string | number | boolean | null)[][] = [];
  const reasonText = (r: Record<string, number> | undefined) =>
    Object.entries(r ?? {})
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k}:${n}`)
      .join('; ');
  for (const p of projects) {
    const res = await results(p.slug);
    if (!res) continue;
    const sources = new Map(
      (
        await D()
          .prepare('SELECT key, source_text, note FROM items WHERE project_slug = ? AND removed = 0')
          .bind(p.slug)
          .all<{ key: string; source_text: string | null; note: string | null }>()
      ).results.map((i) => [i.key, i]),
    );
    for (const it of res.items) {
      const aiText = it.text.candidates.find((c) => c.origin === 'ai');
      const aiAudio = it.audio.candidates.find((c) => c.origin === 'ai');
      const tw = it.text.winner;
      const aw = it.audio.winner;
      const all = [...it.text.candidates, ...it.audio.candidates];
      rows.push([
        p.slug,
        p.title,
        p.source_lang,
        p.lang,
        it.key,
        it.status,
        sources.get(it.key)?.source_text ?? null,
        sources.get(it.key)?.note ?? null,
        aiText?.text ?? null,
        aiText ? aiText.up : null,
        aiText ? aiText.down : null,
        reasonText(aiText?.reasons),
        tw?.text ?? null,
        tw ? tw.origin : null,
        tw?.by ?? null,
        it.text.verified,
        aiAudio ? aiAudio.up : null,
        aiAudio ? aiAudio.down : null,
        reasonText(aiAudio?.reasons),
        aw ? aw.origin : null,
        aw?.by ?? null,
        aw?.audioUrl ?? null,
        it.audio.verified,
        it.text.candidates.filter((c) => c.origin === 'volunteer').length,
        it.audio.candidates.filter((c) => c.origin === 'volunteer').length,
        all.reduce((n, c) => n + c.up + c.down, 0),
        it.comments?.length ?? 0,
      ]);
    }
  }
  return {
    header: [
      'project',
      'project_title',
      'source_lang',
      'lang',
      'key',
      'status',
      'source_text',
      'note',
      'ai_text',
      'ai_text_up',
      'ai_text_down',
      'ai_text_reasons',
      'best_text',
      'best_text_from',
      'best_text_by',
      'text_verified',
      'ai_audio_up',
      'ai_audio_down',
      'ai_audio_reasons',
      'best_audio_from',
      'best_audio_by',
      'best_audio_url',
      'audio_verified',
      'volunteer_texts',
      'volunteer_recordings',
      'votes',
      'comments',
    ],
    rows,
  };
}

/** Signed-in volunteers with what they did. Anonymous voters are only counted. */
export async function exportVolunteers() {
  const r = await D()
    .prepare(
      `SELECT u.id, u.name, u.email, u.credit_name, u.created_at, u.terms_at, u.banned,
         (SELECT count(*) FROM votes WHERE voter = 'u:' || u.id) AS votes,
         (SELECT count(DISTINCT c.item_id) FROM votes v JOIN candidates c ON c.id = v.candidate_id
            WHERE v.voter = 'u:' || u.id) AS lines,
         (SELECT count(*) FROM candidates WHERE user_id = u.id AND origin = 'volunteer' AND kind = 'text') AS suggestions,
         (SELECT count(*) FROM candidates WHERE user_id = u.id AND origin = 'volunteer' AND kind = 'audio') AS recordings,
         (SELECT count(*) FROM candidates c JOIN items i ON i.id = c.item_id JOIN projects p ON p.slug = i.project_slug
            WHERE c.user_id = u.id AND c.origin = 'volunteer' AND c.hidden = 0 AND c.up - c.down >= p.approvals_needed) AS accepted,
         (SELECT count(*) FROM candidates WHERE user_id = u.id AND origin = 'volunteer' AND hidden = 1) AS hidden,
         (SELECT count(*) FROM comments WHERE user_id = u.id) AS comments,
         max(coalesce((SELECT max(created_at) FROM votes WHERE voter = 'u:' || u.id), 0),
             coalesce((SELECT max(created_at) FROM candidates WHERE user_id = u.id), 0),
             coalesce((SELECT max(created_at) FROM comments WHERE user_id = u.id), 0)) AS last_active
       FROM user u ORDER BY last_active DESC`,
    )
    .all<{
      id: string;
      name: string;
      email: string;
      credit_name: string | null;
      created_at: number;
      terms_at: number | null;
      banned: number;
      votes: number;
      lines: number;
      suggestions: number;
      recordings: number;
      accepted: number;
      hidden: number;
      comments: number;
      last_active: number;
    }>();
  const anon = await D()
    .prepare("SELECT count(DISTINCT voter) AS people, count(*) AS votes FROM votes WHERE voter LIKE 'a:%'")
    .first<{ people: number; votes: number }>();
  return { users: r.results, anonymous: { people: anon?.people ?? 0, votes: anon?.votes ?? 0 } };
}

/** Every comment, hidden ones included (marked). */
export async function exportComments(slug: string | null) {
  return (
    await D()
      .prepare(
        `SELECT m.id, m.body, m.hidden, m.created_at, i.key, i.project_slug, u.name, u.email, u.credit_name
         FROM comments m JOIN items i ON i.id = m.item_id JOIN user u ON u.id = m.user_id
         ${slug ? 'WHERE i.project_slug = ?' : ''} ORDER BY i.project_slug, i.sort, m.created_at`,
      )
      .bind(...(slug ? [slug] : []))
      .all<{
        id: string;
        body: string;
        hidden: number;
        created_at: number;
        key: string;
        project_slug: string;
        name: string;
        email: string;
        credit_name: string | null;
      }>()
  ).results;
}
