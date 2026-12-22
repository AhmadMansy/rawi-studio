import { ProviderError } from './types.ts';

/* Helpers shared by the adapters: error mapping, timeouts, language guessing. */

export const TIMEOUT_MS = 180_000;
export const HOUR = 3_600_000;

/** Abort signal for a request: after `ms`, or as soon as the caller stops the job. */
export const deadline = (ms: number, signal?: AbortSignal): AbortSignal =>
  signal ? AbortSignal.any([AbortSignal.timeout(ms), signal]) : AbortSignal.timeout(ms);

export const hasArabic = (s: string) => /[؀-ۿݐ-ݿࢠ-ࣿ]/.test(s);

/** Retry-After header (seconds or HTTP date) in milliseconds. */
export function retryAfter(res: Response): number | undefined {
  const v = res.headers.get('retry-after');
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.ceil(n * 1000);
  const d = Date.parse(v);
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : undefined;
}

/** The human part of a JSON error body, whatever shape the provider uses. */
export function errorMessage(text: string): string {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const e = j.error as Record<string, unknown> | string | undefined;
    const d = j.detail as Record<string, unknown> | string | undefined;
    const pick =
      (typeof e === 'string' ? e : (e?.message as string | undefined)) ??
      (typeof d === 'string' ? d : (d?.message as string | undefined)) ??
      (j.message as string | undefined) ??
      (j.err_msg as string | undefined) ??
      (j.title as string | undefined);
    if (pick) return pick;
  } catch {
    /* not JSON */
  }
  return text.slice(0, 400);
}

export interface Classified {
  quota?: boolean;
  auth?: boolean;
  scope?: boolean;
  retryAfterMs?: number;
}

/** A restricted key that lacks the permission for this endpoint (ElevenLabs "missing_permissions"). */
export const missingPermission = (body: string) => /missing_permissions|missing the permission/i.test(body);

/**
 * Turn a failed response into a ProviderError. Default meaning of the status codes:
 * 401/403 → the key is unusable; 402 → out of credits (rest an hour); 429 → rate limit.
 * `classify` can override from the body.
 */
export async function failure(
  label: string,
  res: Response,
  classify?: (status: number, body: string) => Classified | undefined,
): Promise<ProviderError> {
  const body = await res.text();
  const c = classify?.(res.status, body) ?? {};
  const quota = c.quota ?? (res.status === 402 || res.status === 429);
  const scope = c.scope ?? (!quota && missingPermission(body));
  const auth = c.auth ?? (!quota && !scope && (res.status === 401 || res.status === 403));
  const retryAfterMs = c.retryAfterMs ?? retryAfter(res) ?? (res.status === 402 ? HOUR : quota ? 30_000 : undefined);
  const msg = errorMessage(body) || (res.status === 401 ? 'Invalid key' : res.statusText);
  return new ProviderError(`${label} HTTP ${res.status}: ${msg}`, res.status, quota, { auth, scope, retryAfterMs });
}

/** Google APIs (Gemini, Cloud TTS) share one error format. */
export function googleFailure(label: string, res: Response): Promise<ProviderError> {
  return failure(label, res, (status, text) => {
    const quota = status === 429 || /RESOURCE_EXHAUSTED/.test(text);
    const auth =
      !quota &&
      (status === 401 ||
        status === 403 ||
        /API_KEY_INVALID|API key not valid|API key expired|PERMISSION_DENIED|SERVICE_DISABLED|billing|location is not supported/i.test(
          text,
        ));
    const delay = Number(text.match(/"retryDelay":\s*"(\d+(?:\.\d+)?)s"/)?.[1] ?? Number.NaN);
    let retryAfterMs = Number.isFinite(delay) ? Math.ceil(delay * 1000) : undefined;
    if (quota && /PerDay/i.test(text)) retryAfterMs = Math.max(retryAfterMs ?? 0, HOUR);
    return { quota, auth, retryAfterMs: retryAfterMs ?? (quota ? 60_000 : undefined) };
  });
}

export async function getJson(label: string, url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw await failure(label, res);
  return res.json();
}

/** "a:b:c" keys (region, id, secret…) for providers that need more than one value. */
export function splitKey(label: string, key: string, parts: number, example: string): string[] {
  const out = key.split(':').map((s) => s.trim());
  if (out.length < parts || out.some((s) => !s))
    throw new ProviderError(`${label} key must look like "${example}".`, 400, false, { auth: true });
  // The secret is last and may itself contain ':'.
  return [...out.slice(0, parts - 1), out.slice(parts - 1).join(':')];
}

export const xmlEscape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** What a buffer of audio is, from its first bytes (for servers whose format is not fixed). */
export function sniffAudio(buf: Buffer, contentType = ''): { mime: string; ext: string } {
  const head = buf.subarray(0, 12).toString('latin1');
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE') return { mime: 'audio/wav', ext: 'wav' };
  if (head.startsWith('ID3') || (buf[0] === 0xff && ((buf[1] ?? 0) & 0xe0) === 0xe0)) {
    // 0xFFF1/0xFFF9 is AAC in ADTS, the rest of the 0xFFEx range is MPEG audio.
    if (((buf[1] ?? 0) & 0xf6) === 0xf0) return { mime: 'audio/aac', ext: 'aac' };
    return { mime: 'audio/mpeg', ext: 'mp3' };
  }
  if (head.startsWith('fLaC')) return { mime: 'audio/flac', ext: 'flac' };
  if (head.startsWith('OggS')) return { mime: 'audio/ogg', ext: 'ogg' };
  const ct = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  const byType: Record<string, string> = {
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/flac': 'flac',
    'audio/ogg': 'ogg',
    'audio/opus': 'ogg',
    'audio/aac': 'aac',
  };
  const ext = byType[ct];
  return ext ? { mime: ct, ext } : { mime: 'audio/mpeg', ext: 'mp3' };
}

/** An audio clip as a multipart file part. */
export const audioBlob = (data: Buffer, mime: string) => new Blob([new Uint8Array(data)], { type: mime });
