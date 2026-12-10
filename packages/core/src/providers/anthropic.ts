import Anthropic from '@anthropic-ai/sdk';
import { ProviderError } from './types.ts';

/*
 * Anthropic API keys, used by Claude tashkeel (not a voice provider). Through the official
 * SDK; checked 2026-12-07. Get a key at platform.claude.com.
 */
export interface KeyService {
  id: string;
  label: string;
  envVar: string;
  keyUrl: string;
  /** What to paste when the "key" is not a plain key (an address, `url|token`). */
  keyFormat?: string;
  verifyKey(key: string): Promise<void>;
}

export const anthropicClient = (key: string) => new Anthropic({ apiKey: key, maxRetries: 1, timeout: 180_000 });

/** Map SDK errors onto ProviderError so key rotation works as it does for speech. */
export function anthropicError(e: unknown): unknown {
  if (!(e instanceof Anthropic.APIError)) return e;
  const status = e.status ?? 0;
  const ra = Number(e.headers?.get?.('retry-after') ?? Number.NaN);
  const retryAfterMs = Number.isFinite(ra) ? ra * 1000 : undefined;
  const msg = `Claude HTTP ${status}: ${e.message}`;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return new ProviderError(msg, status, false, { auth: true });
  if (e instanceof Anthropic.RateLimitError)
    return new ProviderError(msg, status, true, { retryAfterMs: retryAfterMs ?? 30_000 });
  // 529 overloaded and 5xx are transient; the key loop retries them.
  return new ProviderError(msg, status, false, { retryAfterMs });
}

export const anthropicKeys: KeyService = {
  id: 'anthropic',
  label: 'Anthropic (Claude)',
  envVar: 'ANTHROPIC_API_KEY',
  keyUrl: 'https://platform.claude.com/settings/keys',
  async verifyKey(key) {
    try {
      await anthropicClient(key).models.list({ limit: 1 });
    } catch (e) {
      throw anthropicError(e);
    }
  },
};
