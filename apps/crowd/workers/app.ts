import { env } from 'cloudflare:workers';
import { CROWD_SLUG, type CrowdItemsInput, type CrowdProjectInput } from '@rawi/core/crowd-protocol';
import { createRequestHandler } from 'react-router';
import { getAuth, signInOn } from '../app/lib/auth.server';
import { media, publishItems, putAiAudio, results, upsertProject } from '../app/lib/crowd.server';
import { BASE } from '../app/lib/db.server';
import { issueVoter } from '../app/lib/voter.server';

const requestHandler = createRequestHandler(() => import('virtual:react-router/server-build'), import.meta.env.MODE);

const json = (data: unknown, status = 200) => Response.json(data, { status });

/** Constant-time comparison of the publish token. */
async function authorized(request: Request): Promise<boolean> {
  const got = (request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const want = env.PUBLISH_TOKEN ?? '';
  if (want.length < 24 || !got) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(got)),
    crypto.subtle.digest('SHA-256', enc.encode(want)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** Rawi Studio's API (crowd-protocol.ts). */
async function publisherApi(request: Request, rest: string): Promise<Response> {
  if (!(await authorized(request))) return json({ error: 'unauthorized' }, 401);
  const m = rest.match(/^projects\/([^/]+)(\/items|\/results)?$/);
  if (m) {
    const slug = m[1] ?? '';
    if (!CROWD_SLUG.test(slug)) return json({ error: 'bad slug' }, 400);
    if (!m[2] && request.method === 'PUT') {
      const p = (await request.json()) as CrowdProjectInput;
      if (!p?.title || !p.lang) return json({ error: 'title and lang are required' }, 400);
      await upsertProject(slug, p);
      return json({ ok: true });
    }
    if (m[2] === '/items' && request.method === 'PUT') {
      const body = (await request.json()) as CrowdItemsInput;
      if (!Array.isArray(body?.items)) return json({ error: 'items must be a list' }, 400);
      if (body.items.length > 20_000) return json({ error: 'too many items in one call' }, 400);
      return json(await publishItems(slug, body.items, Boolean(body.prune)));
    }
    if (m[2] === '/results' && request.method === 'GET') {
      const r = await results(slug);
      return r ? json(r) : json({ error: 'no such project' }, 404);
    }
  }
  const a = rest.match(/^audio\/([a-f0-9]{64})$/);
  if (a && request.method === 'PUT') {
    const body = await request.arrayBuffer();
    if (body.byteLength > 10 * 1024 * 1024) return json({ error: 'audio too large' }, 413);
    await putAiAudio(a[1] ?? '', body);
    return json({ ok: true });
  }
  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length) : null;
    try {
      if (path?.startsWith('api/v1/')) return await publisherApi(request, path.slice('api/v1/'.length));
      if (path?.startsWith('api/auth/')) {
        if (!signInOn()) return json({ error: 'sign-in is not set up' }, 503);
        return await getAuth().handler(request);
      }
      if (path === 'api/voter' && request.method === 'POST') return await issueVoter(request);
      if (path?.startsWith('media/') && (request.method === 'GET' || request.method === 'HEAD'))
        return await media(path.slice('media/'.length), request);
    } catch (e) {
      if (e instanceof Response) return e;
      console.error(e);
      return json({ error: 'server error' }, 500);
    }
    return requestHandler(request);
  },
} satisfies ExportedHandler<Env>;
