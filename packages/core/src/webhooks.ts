import crypto from 'node:crypto';
import { openDb } from './db.ts';
import { forgetSecret, storedSecret, storeSecret } from './secrets.ts';

/*
 * Webhooks: Rawi calls your URL when something finishes, from the app, the CLI, MCP or the HTTP API
 * alike (the events are raised in the engine). Each delivery is a JSON POST:
 *
 *   { "id": "<delivery uuid>", "event": "generation.completed", "at": "<ISO time>", "data": { … } }
 *
 * Headers: X-Rawi-Event, X-Rawi-Delivery, X-Rawi-Timestamp (ms) and, when the hook has a secret,
 * X-Rawi-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>" with the secret>. Receivers should
 * check the signature and reject old timestamps. Failures (network, 5xx, 429) are retried 3 times
 * (1 s, 5 s, 25 s); every attempt is logged. The payload never contains API keys or audio, only ids,
 * keys, counts and file paths.
 */

export const WEBHOOK_EVENTS = [
  'generation.completed',
  'take.approved',
  'export.completed',
  'qa.completed',
  'translation.completed',
  'assemble.completed',
  'voice.created',
  'crowd.pulled',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export interface Webhook {
  id: string;
  url: string;
  /** Events it receives; ['*'] for all. */
  events: (WebhookEvent | '*')[];
  enabled: boolean;
  hasSecret: boolean;
  createdAt: number;
  last: WebhookDelivery | null;
}

export interface WebhookDelivery {
  id: number;
  event: string;
  status: number | null;
  error: string | null;
  attempts: number;
  at: number;
}

type Row = Record<string, unknown>;
const account = (id: string) => `webhook:${id}`;

function checkUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new Error('Give a full URL, e.g. https://example.com/hooks/rawi');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Webhook URLs must be http or https.');
  return u.toString();
}

function checkEvents(events?: string[]): (WebhookEvent | '*')[] {
  const list = events?.length ? events : ['*'];
  for (const e of list)
    if (e !== '*' && !WEBHOOK_EVENTS.includes(e as WebhookEvent))
      throw new Error(`Unknown event "${e}". Known: ${WEBHOOK_EVENTS.join(', ')} or *`);
  return list as (WebhookEvent | '*')[];
}

const toDelivery = (r: Row): WebhookDelivery => ({
  id: r.id as number,
  event: r.event as string,
  status: (r.status as number | null) ?? null,
  error: (r.error as string | null) ?? null,
  attempts: r.attempts as number,
  at: r.at as number,
});

export function listWebhooks(): Webhook[] {
  const d = openDb();
  return (d.prepare('SELECT * FROM webhooks ORDER BY created_at').all() as Row[]).map((r) => {
    const last = d
      .prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 1')
      .get(r.id as string) as Row | undefined;
    return {
      id: r.id as string,
      url: r.url as string,
      events: JSON.parse(r.events as string),
      enabled: Boolean(r.enabled),
      hasSecret: storedSecret(account(r.id as string)) !== null,
      createdAt: r.created_at as number,
      last: last ? toDelivery(last) : null,
    };
  });
}

/** Adds a hook. The signing secret is returned once (generated unless given) and then kept in the keychain. */
export function addWebhook(input: { url: string; events?: string[]; secret?: string | null }): {
  webhook: Webhook;
  secret: string | null;
} {
  const id = crypto.randomUUID();
  const url = checkUrl(input.url);
  const events = checkEvents(input.events);
  const secret = input.secret === null ? null : input.secret?.trim() || crypto.randomBytes(24).toString('base64url');
  openDb()
    .prepare('INSERT INTO webhooks(id, url, events, enabled, created_at) VALUES (?, ?, ?, 1, ?)')
    .run(id, url, JSON.stringify(events), Date.now());
  if (secret) storeSecret(account(id), secret);
  return { webhook: listWebhooks().find((w) => w.id === id) as Webhook, secret };
}

export function updateWebhook(id: string, patch: { url?: string; events?: string[]; enabled?: boolean }): Webhook {
  const cur = listWebhooks().find((w) => w.id === id);
  if (!cur) throw new Error(`No webhook ${id}`);
  openDb()
    .prepare('UPDATE webhooks SET url = ?, events = ?, enabled = ? WHERE id = ?')
    .run(
      patch.url ? checkUrl(patch.url) : cur.url,
      JSON.stringify(patch.events ? checkEvents(patch.events) : cur.events),
      Number(patch.enabled ?? cur.enabled),
      id,
    );
  return listWebhooks().find((w) => w.id === id) as Webhook;
}

export function removeWebhook(id: string): void {
  openDb().prepare('DELETE FROM webhooks WHERE id = ?').run(id);
  forgetSecret(account(id));
}

export function webhookDeliveries(id: string, limit = 50): WebhookDelivery[] {
  return (
    openDb()
      .prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ?')
      .all(id, limit) as Row[]
  ).map(toDelivery);
}

/** Signature a receiver can recompute: HMAC-SHA256 of "<timestamp>.<body>". */
export function signWebhook(secret: string, timestamp: string, body: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

const pending = new Set<Promise<void>>();
const RETRY_MS = [1000, 5000, 25000];
/** Tests shorten the waits. */
export const webhookTiming = { retryMs: RETRY_MS, timeoutMs: 10_000 };

async function deliver(hook: { id: string; url: string }, event: string, data: unknown): Promise<void> {
  const d = openDb();
  const deliveryId = crypto.randomUUID();
  const body = JSON.stringify({ id: deliveryId, event, at: new Date().toISOString(), data });
  const logId = Number(
    d
      .prepare('INSERT INTO webhook_deliveries(webhook_id, event, attempts, at) VALUES (?, ?, 0, ?)')
      .run(hook.id, event, Date.now()).lastInsertRowid,
  );
  const secret = storedSecret(account(hook.id));
  let status: number | null = null;
  let error: string | null = null;
  let attempts = 0;
  const log = () =>
    d
      .prepare('UPDATE webhook_deliveries SET status = ?, error = ?, attempts = ? WHERE id = ?')
      .run(status, error, attempts, logId);
  for (;;) {
    const ts = String(Date.now());
    attempts++;
    let retry = true;
    try {
      const res = await fetch(hook.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'RawiStudio-Webhook/1',
          'X-Rawi-Event': event,
          'X-Rawi-Delivery': deliveryId,
          'X-Rawi-Timestamp': ts,
          ...(secret ? { 'X-Rawi-Signature': signWebhook(secret, ts, body) } : {}),
        },
        body,
        signal: AbortSignal.timeout(webhookTiming.timeoutMs),
        redirect: 'manual',
      });
      status = res.status;
      error = res.ok ? null : (await res.text().catch(() => '')).slice(0, 300) || res.statusText;
      // Success, or a client error that a retry will not fix.
      retry = !res.ok && (res.status >= 500 || res.status === 429);
    } catch (e) {
      status = null;
      error = e instanceof Error ? e.message : String(e);
    }
    log();
    const wait = webhookTiming.retryMs[attempts - 1];
    if (!retry || wait === undefined) break;
    await new Promise((r) => setTimeout(r, wait));
  }
  // Keep the log short.
  d.prepare(
    'DELETE FROM webhook_deliveries WHERE webhook_id = ? AND id NOT IN (SELECT id FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 200)',
  ).run(hook.id, hook.id);
}

/**
 * Raise an event. Never throws and never waits: deliveries run in the background. A short-lived
 * process (the CLI) calls flushWebhooks() before it exits.
 */
export function emit(event: WebhookEvent, data: Record<string, unknown>): void {
  let hooks: Row[];
  try {
    hooks = openDb().prepare('SELECT id, url, events FROM webhooks WHERE enabled = 1').all() as Row[];
  } catch {
    return;
  }
  for (const h of hooks) {
    const events = JSON.parse(h.events as string) as string[];
    if (!events.includes('*') && !events.includes(event)) continue;
    const p = deliver({ id: h.id as string, url: h.url as string }, event, data).catch(() => {});
    pending.add(p);
    p.finally(() => pending.delete(p));
  }
}

/** Wait for deliveries in flight (with their retries), at most `ms`. */
export async function flushWebhooks(ms = 40_000): Promise<void> {
  if (!pending.size) return;
  await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, ms))]);
}

/** Send a test event to one hook now and report the result. */
export async function testWebhook(id: string): Promise<WebhookDelivery> {
  const hook = listWebhooks().find((w) => w.id === id);
  if (!hook) throw new Error(`No webhook ${id}`);
  await deliver(hook, 'ping', { message: 'Rawi Studio webhook test', events: hook.events });
  return webhookDeliveries(id, 1)[0] as WebhookDelivery;
}
