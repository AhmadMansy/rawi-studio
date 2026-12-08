/*
 * Volunteer progress: stats, streaks and badges. Client-safe (no server imports): the server fills Stats,
 * and both sides use these to decide which badges are earned.
 */

export interface Stats {
  /** Votes cast (up and down). */
  votes: number;
  /** Lines they voted on. */
  lines: number;
  /** Votes today (UTC). */
  today: number;
  /** Consecutive UTC days with any activity, ending today or yesterday. */
  streak: number;
  bestStreak: number;
  suggestions: number;
  recordings: number;
  /** Their suggestions and recordings that reached the project's approvals. */
  accepted: number;
  /** Verified lines whose winner they voted up. */
  helpedVerify: number;
  comments: number;
}

export const EMPTY_STATS: Stats = {
  votes: 0,
  lines: 0,
  today: 0,
  streak: 0,
  bestStreak: 0,
  suggestions: 0,
  recordings: 0,
  accepted: 0,
  helpedVerify: 0,
  comments: 0,
};

/** Lines per session goal. */
export const SESSION_GOAL = 10;

export interface Badge {
  id: string;
  icon: string;
  earned: (s: Stats) => boolean;
}

/** Milestones, easiest first. Names and descriptions are i18n keys badge_<id> / badgeHint_<id>. */
export const BADGES: Badge[] = [
  { id: 'firstVote', icon: '🌱', earned: (s) => s.votes >= 1 },
  { id: 'votes10', icon: '🌿', earned: (s) => s.votes >= 10 },
  { id: 'votes50', icon: '🌾', earned: (s) => s.votes >= 50 },
  { id: 'votes200', icon: '🌳', earned: (s) => s.votes >= 200 },
  { id: 'votes1000', icon: '🏛️', earned: (s) => s.votes >= 1000 },
  { id: 'streak3', icon: '🔥', earned: (s) => s.bestStreak >= 3 },
  { id: 'streak7', icon: '📅', earned: (s) => s.bestStreak >= 7 },
  { id: 'streak30', icon: '🌙', earned: (s) => s.bestStreak >= 30 },
  { id: 'verifier', icon: '✅', earned: (s) => s.helpedVerify >= 10 },
  { id: 'firstFix', icon: '✏️', earned: (s) => s.suggestions >= 1 },
  { id: 'firstVoice', icon: '🎙️', earned: (s) => s.recordings >= 1 },
  { id: 'accepted', icon: '⭐', earned: (s) => s.accepted >= 1 },
  { id: 'accepted10', icon: '🏅', earned: (s) => s.accepted >= 10 },
  { id: 'talker', icon: '💬', earned: (s) => s.comments >= 5 },
];

export const earnedBadges = (s: Stats) => BADGES.filter((b) => b.earned(s)).map((b) => b.id);

const DAY = 86_400_000;

/** Current and best run of consecutive days, from distinct day numbers (ms / DAY). */
export function streaks(days: number[], now = Date.now()): { streak: number; bestStreak: number } {
  const sorted = [...new Set(days)].sort((a, b) => b - a);
  const today = Math.floor(now / DAY);
  let best = 0;
  let run = 0;
  let prev: number | null = null;
  for (const d of sorted) {
    run = prev !== null && prev - d === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  let streak = 0;
  if (sorted.length && today - (sorted[0] ?? 0) <= 1) {
    streak = 1;
    for (let i = 1; i < sorted.length && (sorted[i - 1] ?? 0) - (sorted[i] ?? 0) === 1; i++) streak++;
  }
  return { streak, bestStreak: best };
}

/** Leaderboard points: a vote is 1, a suggestion or recording 3, one the crowd accepted 10 more. */
export const points = (r: { votes: number; contributions: number; accepted: number }) =>
  r.votes + 3 * r.contributions + 10 * r.accepted;
