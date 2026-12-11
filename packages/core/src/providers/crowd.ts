import type { KeyService } from './anthropic.ts';

/*
 * The publish token of a Rawi Crowd page (sanabel-contribute repo). It is not a voice provider: it only lets Rawi
 * publish projects to the page and read the results back. The page owner sets it as the Worker secret
 * PUBLISH_TOKEN (`wrangler secret put PUBLISH_TOKEN`) and adds the same value here.
 */
export const crowdKeys: KeyService = {
  id: 'crowd',
  label: 'Rawi Crowd (publish token)',
  envVar: 'RAWI_CROWD_TOKEN',
  keyUrl: 'https://developers.cloudflare.com/workers/configuration/secrets/',
  async verifyKey(key) {
    // The server is per project (crowd link), so the real check happens on the first publish.
    if (key.trim().length < 24) throw new Error('A publish token has at least 24 characters.');
  },
};
