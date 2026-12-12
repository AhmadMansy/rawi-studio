/*
 * Rawi Crowd protocol: what Rawi Studio sends to a crowd page (the sanabel-contribute repo keeps a
 * copy of this file: change both together) and what it reads back.
 * Shared by both sides; keep it free of Node and Cloudflare imports.
 *
 * Publisher API (Authorization: Bearer <publish token>), all under <server>/api/v1:
 *   PUT  /projects/:slug            CrowdProjectInput           -> { ok: true }
 *   PUT  /projects/:slug/items      CrowdItemsInput             -> CrowdItemsReply
 *   PUT  /audio/:sha                audio/mpeg bytes            -> { ok: true }
 *   GET  /projects/:slug/results                                -> CrowdResults
 *   GET  /media/<path>              any candidate's audio (public, except hidden recordings)
 */

export const CROWD_PROTOCOL = 1;

/** Project slug: lowercase letters, digits and dashes (it is part of the public URL). */
export const CROWD_SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;

export interface CrowdProjectInput {
  title: string;
  description?: string | null;
  /** Language the volunteers translate from (BCP 47, e.g. "ar"); null when nothing was translated. */
  sourceLang: string | null;
  /** Language of the text and audio being checked, e.g. "en". */
  lang: string;
  /** Net votes (up minus down) a candidate needs to count as verified. */
  approvalsNeeded: number;
  /** Closed projects stay readable but take no new votes or contributions. */
  open: boolean;
}

export interface CrowdItemInput {
  /** The line key in Rawi; stable across publishes. */
  key: string;
  /** Text in the source language (what was translated), if any. */
  sourceText: string | null;
  /** Text in the project language, as the AI (or the team) wrote it. */
  text: string;
  /** SHA-256 (hex) of the MP3 uploaded with PUT /audio/:sha. */
  audioSha: string | null;
  /** When the audio is a volunteer recording Rawi pulled and approved, its candidate id instead of a sha. */
  audioFromCandidate?: string | null;
  durationMs?: number | null;
  /** A short note for volunteers (context, character, tone). */
  note?: string | null;
}

export interface CrowdItemsInput {
  items: CrowdItemInput[];
  /** Hide items whose key is not in this list. */
  prune?: boolean;
}

export interface CrowdItemsReply {
  /** Audio the server does not have yet: upload each with PUT /audio/:sha, then the items are live. */
  missingAudio: string[];
  added: number;
  changed: number;
  removed: number;
}

export type CrowdKind = 'text' | 'audio';

export interface CrowdCandidate {
  id: string;
  kind: CrowdKind;
  origin: 'ai' | 'volunteer';
  text: string | null;
  /** Absolute URL of the audio, for audio candidates. */
  audioUrl: string | null;
  /** Volunteer's credit name, when they gave one. */
  by: string | null;
  up: number;
  down: number;
  createdAt: number;
  /** Why volunteers voted it down: reason id (CROWD_REASONS) -> count. Missing from older pages. */
  reasons?: Record<string, number>;
}

export interface CrowdKindResult {
  /** Best candidate (highest up minus down; the AI one wins ties), or null if none. */
  winner: CrowdCandidate | null;
  verified: boolean;
  candidates: CrowdCandidate[];
}

export type CrowdItemStatus = 'open' | 'verified' | 'disputed';

export interface CrowdItemResult {
  key: string;
  status: CrowdItemStatus;
  text: CrowdKindResult;
  audio: CrowdKindResult;
  /** Volunteers' discussion of the line, oldest first (visible ones only). Missing from older pages. */
  comments?: CrowdComment[];
}

export interface CrowdComment {
  by: string | null;
  body: string;
  createdAt: number;
}

/** Reasons a volunteer can give with a down vote, per kind. */
export const CROWD_REASONS: Record<CrowdKind, readonly string[]> = {
  text: ['meaning', 'spelling', 'grammar', 'unnatural', 'tone', 'other'],
  audio: ['mispronounced', 'wrongWords', 'robotic', 'speed', 'noise', 'cutOff', 'other'],
};

export interface CrowdResults {
  protocol: number;
  slug: string;
  approvalsNeeded: number;
  items: CrowdItemResult[];
}

export const candidateScore = (c: { up: number; down: number }) => c.up - c.down;

/**
 * The winner of one kind: highest score, then AI before volunteers, then the oldest.
 * Verified once its score reaches the threshold.
 */
export function pickWinner<T extends { up: number; down: number; origin: 'ai' | 'volunteer'; createdAt: number }>(
  candidates: T[],
  approvalsNeeded: number,
): { winner: T | null; verified: boolean; rejectedAi: boolean } {
  const sorted = [...candidates].sort(
    (a, b) =>
      candidateScore(b) - candidateScore(a) ||
      (a.origin === b.origin ? 0 : a.origin === 'ai' ? -1 : 1) ||
      a.createdAt - b.createdAt,
  );
  const winner = sorted[0] ?? null;
  const ai = candidates.find((c) => c.origin === 'ai');
  return {
    winner,
    verified: winner !== null && candidateScore(winner) >= approvalsNeeded,
    rejectedAi: ai !== undefined && candidateScore(ai) <= -approvalsNeeded,
  };
}

/**
 * Item status: verified when every kind it has is verified; disputed when the AI version of a kind was
 * voted down to the threshold and nothing better is verified yet; otherwise open.
 */
export function itemStatus(kinds: { has: boolean; verified: boolean; rejectedAi: boolean }[]): CrowdItemStatus {
  const present = kinds.filter((k) => k.has);
  if (present.length && present.every((k) => k.verified)) return 'verified';
  if (present.some((k) => !k.verified && k.rejectedAi)) return 'disputed';
  return 'open';
}
