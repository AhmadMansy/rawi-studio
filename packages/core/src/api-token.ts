import crypto from 'node:crypto';
import { forgetSecret, storedSecret, storeSecret } from './secrets.ts';

/*
 * The token that guards the local HTTP API (REST, OpenAI-compatible speech, MCP over HTTP). Kept in
 * the system keychain like provider keys. The Connect page shows it so the user can paste it into a
 * tool; it is never logged or returned over MCP. RAWI_API_TOKEN overrides it (CI, Docker, scripts).
 */
const ACCOUNT = 'local-api-token';

export function apiToken(): string {
  const env = process.env.RAWI_API_TOKEN?.trim();
  if (env) return env;
  const cur = storedSecret(ACCOUNT);
  if (cur) return cur;
  return rotateApiToken();
}

export function rotateApiToken(): string {
  const t = `rawi_${crypto.randomBytes(24).toString('base64url')}`;
  storeSecret(ACCOUNT, t);
  return t;
}

export function forgetApiToken(): void {
  forgetSecret(ACCOUNT);
}

/** Constant-time check of a presented token. */
export function checkApiToken(presented: string | undefined | null): boolean {
  if (!presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(apiToken());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
