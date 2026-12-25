import http from 'node:http';
import https from 'node:https';

/**
 * POST that may wait many minutes for its answer. Node's fetch gives up when no response headers arrive
 * within five minutes, which is shorter than a cheap "flex" request may take.
 */
export function longPost(
  url: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith('http:') ? http : https).request(
      url,
      { method: 'POST', headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) }, signal },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const h = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, String(v));
          resolve(new Response(new Uint8Array(Buffer.concat(chunks)), { status: res.statusCode ?? 500, headers: h }));
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}
