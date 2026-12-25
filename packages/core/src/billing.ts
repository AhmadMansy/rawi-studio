import { openDb } from './db.ts';
import { getAppSettings } from './engine.ts';
import { provider } from './providers/index.ts';
import type { ProviderBilling, ServiceTier } from './providers/types.ts';
import type { Source } from './types.ts';

/*
 * What generation costs and how providers count it. Prices come from Settings when the user gives one (per
 * 1,000 characters or per request), else from the provider's list prices. Amounts are estimates in USD at
 * list price: free tiers, credits and plans are not known to Rawi.
 */

const db = () => openDb();

export interface BillingInfo extends Omit<ProviderBilling, 'price' | 'flex' | 'lineBreak'> {
  /** USD per request or per 1,000 characters, when the user set one. */
  perRequest?: number;
  per1000?: number;
}

export function billingOf(providerId: string): BillingInfo {
  const s = getAppSettings();
  let base: ProviderBilling = { unit: 'characters' };
  try {
    const p = provider(providerId);
    base = p.billing ?? { unit: p.about?.local || p.local ? 'free' : 'characters' };
  } catch {
    /* unknown provider */
  }
  const perRequest = s['pricing.perRequest'][providerId];
  const per1000 = s.pricing[providerId];
  const { unit, requestQuota, quotaZone, audioTokensPerSecond } = base;
  const info: BillingInfo = { unit, requestQuota, quotaZone, audioTokensPerSecond };
  if (perRequest !== undefined) return { ...info, unit: 'requests', perRequest };
  if (per1000 !== undefined) return { ...info, unit: 'characters', per1000 };
  return info;
}

/** Whether putting several lines in one request helps: the provider bills or limits requests. */
export const countsRequests = (providerId: string): boolean => {
  const b = billingOf(providerId);
  return (
    b.unit === 'requests' || Boolean(b.requestQuota) || Boolean(getAppSettings()['quota.requestsPerDay'][providerId])
  );
};

export interface CostInput {
  provider: string;
  model: string;
  chars: number;
  requests: number;
  tier?: ServiceTier;
  /** What the provider counted; without it, tokens are estimated from `seconds` of audio. */
  tokens?: { input: number; output: number };
  seconds?: number;
  at?: Date;
}

/** Cost in USD, or null when no price is known. */
export function costOf(c: CostInput): number | null {
  const b = billingOf(c.provider);
  if (b.unit === 'free') return 0;
  if (b.perRequest !== undefined) return c.requests * b.perRequest;
  if (b.per1000 !== undefined) return (c.chars / 1000) * b.per1000;
  if (b.unit !== 'tokens') return null;
  const price = provider(c.provider).billing?.price?.(c.model, c.tier ?? 'standard', c.at ?? new Date());
  if (!price) return null;
  const tokens =
    c.tokens ??
    (c.seconds !== undefined
      ? { input: c.chars / 2.5, output: c.seconds * (b.audioTokensPerSecond ?? 25) }
      : undefined);
  return tokens ? (tokens.input * price.input + tokens.output * price.output) / 1e6 : null;
}

export const roundUsd = (n: number) => Math.round(n * 1e6) / 1e6;

const letters = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '').length;

/** Seconds of speech a text will take, at the pace of the provider's recent takes (else 12 letters a second). */
export function speechSeconds(providerId: string): (text: string) => number {
  const rows = db()
    .prepare(
      'SELECT text_used, duration_ms FROM takes WHERE provider = ? AND duration_ms > 500 ORDER BY created_at DESC LIMIT 60',
    )
    .all(providerId) as { text_used: string; duration_ms: number }[];
  let l = 0;
  let ms = 0;
  for (const r of rows) {
    l += letters(r.text_used);
    ms += r.duration_ms;
  }
  const rate = rows.length >= 5 && l > 100 ? Math.min(25, Math.max(5, l / (ms / 1000))) : 12;
  return (text) => letters(text) / rate + 0.3;
}

/* --------------------------------------------------------------------- usage */

export interface UsageRecord {
  provider: string;
  model?: string | null;
  chars: number;
  source: Source;
  projectId?: string | null;
  keyId?: string | null;
  requests?: number;
  /** Lines that got audio from it (more than one: they shared a request). */
  lines?: number;
  tokens?: { input: number; output: number };
  tier?: ServiceTier;
  durationMs?: number | null;
}

/** Record a paid call with its cost at today's prices. */
export function logUsage(u: UsageRecord): void {
  const requests = u.requests ?? 1;
  const cost = costOf({
    provider: u.provider,
    model: u.model ?? '',
    chars: u.chars,
    requests,
    tier: u.tier,
    tokens: u.tokens,
    seconds: u.durationMs ? u.durationMs / 1000 : undefined,
  });
  db()
    .prepare(
      `INSERT INTO usage(provider, model, chars, source, project_id, key_id, at, requests, lines, input_tokens, output_tokens, tier, cost)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      u.provider,
      u.model ?? null,
      u.chars,
      u.source,
      u.projectId ?? null,
      u.keyId ?? null,
      Date.now(),
      requests,
      u.lines ?? 1,
      u.tokens?.input ?? null,
      u.tokens?.output ?? null,
      u.tier ?? null,
      cost === null ? null : roundUsd(cost),
    );
}

/** Start of today in a time zone (default: this computer's), as a timestamp. */
export function dayStart(zone?: string, at = new Date()): number {
  if (!zone) return new Date(at).setHours(0, 0, 0, 0);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
      .formatToParts(at)
      .map((x) => [x.type, Number(x.value)]),
  );
  const past = (((p.hour ?? 0) * 60 + (p.minute ?? 0)) * 60 + (p.second ?? 0)) * 1000;
  return Math.floor(at.getTime() / 1000) * 1000 - past;
}

/** Requests sent to a provider today, counted from when its daily quota resets. */
export function requestsToday(providerId: string): number {
  const since = dayStart(billingOf(providerId).quotaZone);
  return (
    db()
      .prepare('SELECT coalesce(sum(requests), 0) AS n FROM usage WHERE provider = ? AND at >= ?')
      .get(providerId, since) as { n: number }
  ).n;
}

export interface UsageTotals {
  chars: number;
  requests: number;
  /** Requests avoided by putting several lines in one. */
  requestsSaved: number;
  cost: number;
  /** Characters with no known price: not in `cost`. */
  unpricedChars: number;
}

export interface UsageReport {
  days: number;
  total: UsageTotals;
  byDay: ({ day: string } & UsageTotals)[];
  byModel: ({ provider: string; model: string | null } & UsageTotals)[];
  byProject: ({ projectId: string | null; name: string | null } & UsageTotals)[];
  /** Providers that limit requests, with today's count and the limit from Settings. */
  quotas: { provider: string; label: string; used: number; limit: number | null }[];
  month: { cost: number; budget: number | null };
}

const SUMS = `sum(chars) AS chars, sum(requests) AS requests, coalesce(sum(cost), 0) AS cost,
  sum(CASE WHEN lines > requests THEN lines - requests ELSE 0 END) AS requestsSaved,
  sum(CASE WHEN cost IS NULL THEN chars ELSE 0 END) AS unpricedChars`;
const clean = <T extends object>(r: T): T => {
  const x = { ...r } as Record<string, unknown>;
  for (const k of ['chars', 'requests', 'cost', 'requestsSaved', 'unpricedChars']) x[k] = Number(x[k] ?? 0);
  x.cost = roundUsd(x.cost as number);
  return x as T;
};

export function monthCost(): number {
  const d = new Date();
  const since = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const r = db().prepare('SELECT coalesce(sum(cost), 0) AS c FROM usage WHERE at >= ?').get(since) as { c: number };
  return roundUsd(r.c);
}

/** `shared`: for agents and the API, which must not learn the names of projects hidden from them. */
export function usageReport(days = 30, o: { shared?: boolean } = {}): UsageReport {
  const n = Math.max(1, Math.min(days, 366));
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (n - 1));
  const since = start.getTime();
  const s = getAppSettings();
  const all = <T extends object>(sql: string) => (db().prepare(sql).all(since) as T[]).map(clean);
  const found = new Map(
    all<{ day: string } & UsageTotals>(
      `SELECT date(at / 1000, 'unixepoch', 'localtime') AS day, ${SUMS} FROM usage WHERE at >= ? GROUP BY day`,
    ).map((r) => [r.day, r]),
  );
  // Every day, also the quiet ones, so a chart has an even time axis.
  const byDay: UsageReport['byDay'] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    byDay.push(found.get(day) ?? { day, chars: 0, requests: 0, requestsSaved: 0, cost: 0, unpricedChars: 0 });
  }
  const byModel = all<UsageReport['byModel'][number]>(
    `SELECT provider, model, ${SUMS} FROM usage WHERE at >= ? GROUP BY provider, model ORDER BY cost DESC, chars DESC`,
  );
  const quotaIds = new Set([
    ...Object.keys(s['quota.requestsPerDay']),
    ...byModel.map((m) => m.provider).filter((id) => billingOf(id).requestQuota),
  ]);
  const labelOf = (id: string) => {
    try {
      return provider(id).label;
    } catch {
      return id;
    }
  };
  return {
    days: n,
    total: clean((db().prepare(`SELECT ${SUMS} FROM usage WHERE at >= ?`).get(since) ?? {}) as unknown as UsageTotals),
    byDay,
    byModel,
    byProject: all(
      `SELECT u.project_id AS projectId, p.name AS name, ${SUMS} FROM usage u LEFT JOIN projects p ON p.id = u.project_id
       WHERE u.at >= ? ${o.shared ? 'AND p.mcp_enabled = 1' : ''} GROUP BY u.project_id ORDER BY cost DESC, chars DESC`,
    ),
    quotas: [...quotaIds].map((id) => ({
      provider: id,
      label: labelOf(id),
      used: requestsToday(id),
      limit: s['quota.requestsPerDay'][id] ?? null,
    })),
    month: { cost: monthCost(), budget: s['budget.monthlyUsd'] || null },
  };
}
