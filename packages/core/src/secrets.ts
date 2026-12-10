import crypto from 'node:crypto';
import { Entry } from '@napi-rs/keyring';
import { openDb } from './db.ts';
import { KEY_SERVICES, PROVIDERS } from './providers/index.ts';

/*
 * API keys live in the operating-system keychain (Windows Credential Manager,
 * macOS Keychain, libsecret). They never go into the database, project files or
 * MCP responses. The database only keeps the list: label, last 4 characters,
 * order and on/off, so a provider can have several keys that are tried in order.
 *
 * Environment variables come first: each provider's envVar (GEMINI_API_KEY, …), plus
 * the plural form (GEMINI_API_KEYS) with several keys separated by commas.
 * RAWI_KEYSTORE=memory keeps secrets in memory (tests).
 */
const SERVICE = 'rawi-studio';
const envName = (provider: string) =>
  PROVIDERS.find((p) => p.id === provider)?.envVar ?? KEY_SERVICES.find((s) => s.id === provider)?.envVar;
/** Local engines (needsKey: false) get this stand-in key. */
export const LOCAL_KEY = { id: 'local', label: 'local', value: '' };
const keyless = (provider: string) => PROVIDERS.find((p) => p.id === provider)?.needsKey === false;

const memory = new Map<string, string>();
const useMemory = () => process.env.RAWI_KEYSTORE === 'memory';

function readSecret(account: string): string | null {
  if (useMemory()) return memory.get(account) ?? null;
  try {
    return new Entry(SERVICE, account).getPassword() ?? null;
  } catch {
    return null;
  }
}
function writeSecret(account: string, value: string): void {
  if (useMemory()) memory.set(account, value);
  else new Entry(SERVICE, account).setPassword(value);
}
function dropSecret(account: string): void {
  if (useMemory()) memory.delete(account);
  else
    try {
      new Entry(SERVICE, account).deletePassword();
    } catch {
      /* not stored */
    }
}

export interface KeyInfo {
  id: string;
  provider: string;
  label: string;
  /** Last 4 characters, to tell keys apart. */
  hint: string;
  enabled: boolean;
  fromEnv: boolean;
}

const hintOf = (v: string) => (v.length > 8 ? `…${v.slice(-4)}` : '…');

function envKeys(provider: string): { info: KeyInfo; value: string }[] {
  const name = envName(provider);
  if (!name) return [];
  const values = [process.env[name] ?? '', ...(process.env[`${name}S`] ?? '').split(/[\s,;]+/)]
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set(values)].map((value, i) => ({
    value,
    info: {
      id: `env:${provider}:${i + 1}`,
      provider,
      label: `${name}${i ? ` #${i + 1}` : ''}`,
      hint: hintOf(value),
      enabled: true,
      fromEnv: true,
    },
  }));
}

type KeyRow = { id: string; provider: string; label: string; hint: string; enabled: number; sort: number };

/* Before v2 one key per provider was stored under the account name = provider id. */
function adoptLegacy(provider: string): void {
  const db = openDb();
  const n = db.prepare('SELECT count(*) AS n FROM api_keys WHERE provider = ?').get(provider) as { n: number };
  if (n.n) return;
  const legacy = readSecret(provider);
  if (legacy)
    db.prepare(
      'INSERT INTO api_keys(id, provider, label, hint, enabled, sort, created_at) VALUES (?, ?, ?, ?, 1, 0, ?)',
    ).run(provider, provider, 'Key 1', hintOf(legacy), Date.now());
}

function storedRows(provider: string): KeyRow[] {
  adoptLegacy(provider);
  return openDb()
    .prepare('SELECT * FROM api_keys WHERE provider = ? ORDER BY sort, created_at')
    .all(provider) as KeyRow[];
}

/** Every key of a provider, in the order they are tried. Never includes the secret. */
export function listKeys(provider: string): KeyInfo[] {
  return [
    ...envKeys(provider).map((k) => k.info),
    ...storedRows(provider).map((r) => ({
      id: r.id,
      provider: r.provider,
      label: r.label,
      hint: r.hint,
      enabled: Boolean(r.enabled),
      fromEnv: false,
    })),
  ];
}

/** Enabled keys with their secrets, in order. Internal: never return this to the UI or MCP. */
export function activeKeys(provider: string): { id: string; label: string; value: string }[] {
  const out = envKeys(provider).map((k) => ({ id: k.info.id, label: k.info.label, value: k.value }));
  for (const r of storedRows(provider)) {
    if (!r.enabled) continue;
    const value = readSecret(r.id);
    if (value) out.push({ id: r.id, label: r.label, value });
  }
  if (!out.length && keyless(provider)) out.push(LOCAL_KEY);
  return out;
}

export function keySecret(id: string): string | null {
  if (id === LOCAL_KEY.id) return '';
  if (id.startsWith('env:')) {
    const [, provider = ''] = id.split(':');
    return envKeys(provider).find((k) => k.info.id === id)?.value ?? null;
  }
  return readSecret(id);
}

export function addKey(provider: string, value: string, label?: string): KeyInfo {
  const v = value.trim();
  if (!v) throw new Error('Empty key.');
  const rows = storedRows(provider);
  if ([...envKeys(provider).map((k) => k.value), ...rows.map((r) => readSecret(r.id))].includes(v))
    throw new Error('This key is already saved.');
  const db = openDb();
  const id = `${provider}:${crypto.randomUUID().slice(0, 8)}`;
  writeSecret(id, v);
  const info = {
    id,
    provider,
    label: label?.trim() || `Key ${rows.length + 1}`,
    hint: hintOf(v),
    enabled: true,
    fromEnv: false,
  };
  db.prepare(
    'INSERT INTO api_keys(id, provider, label, hint, enabled, sort, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
  ).run(id, provider, info.label, info.hint, Math.max(-1, ...rows.map((r) => r.sort)) + 1, Date.now());
  return info;
}

export function updateKey(id: string, patch: { label?: string; enabled?: boolean }): void {
  const db = openDb();
  if (patch.label?.trim()) db.prepare('UPDATE api_keys SET label = ? WHERE id = ?').run(patch.label.trim(), id);
  if (patch.enabled !== undefined)
    db.prepare('UPDATE api_keys SET enabled = ? WHERE id = ?').run(patch.enabled ? 1 : 0, id);
}

/** Move a stored key up (-1) or down (+1) in its provider's order. */
export function moveKey(id: string, delta: number): void {
  const db = openDb();
  const row = db.prepare('SELECT provider FROM api_keys WHERE id = ?').get(id) as { provider: string } | undefined;
  if (!row) return;
  const ids = storedRows(row.provider).map((r) => r.id);
  const i = ids.indexOf(id);
  const j = Math.max(0, Math.min(ids.length - 1, i + delta));
  ids.splice(i, 1);
  ids.splice(j, 0, id);
  const st = db.prepare('UPDATE api_keys SET sort = ? WHERE id = ?');
  ids.forEach((k, n) => {
    st.run(n, k);
  });
}

export function removeKey(id: string): void {
  dropSecret(id);
  const db = openDb();
  db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
  db.prepare('DELETE FROM key_health WHERE key_id = ?').run(id);
}

/* -------------------------------------------------------------- key health */

/* A key that hit a quota, a rate limit or an auth error rests until a time, for one model
 * ('' = every model). Kept in the database so the app, the CLI and MCP all skip it. */
export function markKey(provider: string, keyId: string, model: string, until: number, error: string): void {
  openDb()
    .prepare(
      `INSERT INTO key_health(provider, key_id, model, until, error, at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider, key_id, model) DO UPDATE SET until = excluded.until, error = excluded.error, at = excluded.at`,
    )
    .run(provider, keyId, model, until, error.slice(0, 300), Date.now());
}

export function clearKeyHealth(keyId: string): void {
  openDb().prepare('DELETE FROM key_health WHERE key_id = ?').run(keyId);
}

/** 0 when the key can be used for this model now, else the time it rests until. */
export function restingUntil(provider: string, keyId: string, model: string): number {
  const r = openDb()
    .prepare("SELECT max(until) AS u FROM key_health WHERE provider = ? AND key_id = ? AND model IN ('', ?)")
    .get(provider, keyId, model) as { u: number | null };
  return r.u && r.u > Date.now() ? r.u : 0;
}

export interface KeyHealth {
  keyId: string;
  model: string;
  until: number;
  error: string | null;
}

export function keyHealth(provider: string): KeyHealth[] {
  return openDb()
    .prepare(
      'SELECT key_id AS keyId, model, until, error FROM key_health WHERE provider = ? AND until > ? ORDER BY until',
    )
    .all(provider, Date.now()) as unknown as KeyHealth[];
}

/* ------------------------------------------------------------ simple access */

/** First enabled key that is not resting for every model (for listing voices, quota, …). */
export function getKey(provider: string): string | null {
  const keys = activeKeys(provider);
  return (keys.find((k) => !restingUntil(provider, k.id, '\u0000')) ?? keys[0])?.value ?? null;
}

export function hasKey(provider: string): boolean {
  return activeKeys(provider).length > 0;
}

/** Kept for the CLI: `key set` adds a key. */
export const setKey = (provider: string, value: string) => addKey(provider, value);

/** Remove every stored key of a provider. */
export function deleteKey(provider: string): void {
  for (const r of storedRows(provider)) removeKey(r.id);
}

/*
 * Other secrets Rawi owns (webhook signing secrets, the local API token): stored in the same keychain
 * service under their own account names. Internal to core; never returned to the UI except where a
 * secret is shown once on purpose (a new webhook secret, the API token on the Connect page).
 */
export function storeSecret(account: string, value: string): void {
  writeSecret(account, value);
}
export function storedSecret(account: string): string | null {
  return readSecret(account);
}
export function forgetSecret(account: string): void {
  dropSecret(account);
}
