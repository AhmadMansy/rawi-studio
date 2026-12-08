import { env } from 'cloudflare:workers';
import { currentUser, type SessionUser } from './auth.server';
import { BASE } from './db.server';

/*
 * Who is voting. Signed-in volunteers vote as u:<user id>. Anyone else first passes a Turnstile check and
 * gets a signed cookie with a random id (a:<id>); no personal data is kept for it.
 */

const COOKIE = 'crowd_voter';
const enc = new TextEncoder();

async function hmac(value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(`voter:${env.BETTER_AUTH_SECRET}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(value)));
  return btoa(String.fromCharCode(...sig))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get('Cookie') ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

async function anonId(request: Request): Promise<string | null> {
  const c = readCookie(request, COOKIE);
  if (!c) return null;
  const [id, sig] = c.split('.');
  if (!id || !sig || !/^[a-zA-Z0-9-]{20,64}$/.test(id)) return null;
  return (await hmac(id)) === sig ? id : null;
}

export interface Who {
  user: SessionUser | null;
  /** The vote key, or null when the visitor still has to pass the human check. */
  voter: string | null;
}

export async function who(request: Request): Promise<Who> {
  const user = await currentUser(request);
  if (user) return { user, voter: user.banned ? null : `u:${user.id}` };
  const a = await anonId(request);
  return { user: null, voter: a ? `a:${a}` : null };
}

/** True when anonymous voting needs no check (local dev without Turnstile keys). */
export const turnstileOff = () => !env.TURNSTILE_SITE_KEY && import.meta.env.DEV;

/** POST <base>api/voter { token }: check Turnstile, then set the anonymous voter cookie. */
export async function issueVoter(request: Request): Promise<Response> {
  if (!turnstileOff()) {
    const { token } = (await request.json().catch(() => ({}))) as { token?: string };
    if (!token || !env.TURNSTILE_SECRET) return Response.json({ error: 'check failed' }, { status: 400 });
    const form = new FormData();
    form.append('secret', env.TURNSTILE_SECRET);
    form.append('response', token);
    const ip = request.headers.get('CF-Connecting-IP');
    if (ip) form.append('remoteip', ip);
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    const out = (await r.json()) as { success?: boolean };
    if (!out.success) return Response.json({ error: 'check failed' }, { status: 403 });
  }
  const id = crypto.randomUUID();
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return Response.json(
    { ok: true },
    {
      headers: {
        'Set-Cookie': `${COOKIE}=${id}.${await hmac(id)}; Path=${BASE}; Max-Age=${60 * 60 * 24 * 365}; HttpOnly; SameSite=Lax${secure}`,
      },
    },
  );
}
