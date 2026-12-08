import { cloudflare } from '@cloudflare/vite-plugin';
import { reactRouter } from '@react-router/dev/vite';
import { defineConfig } from 'vite';

// CROWD_BASE: path the page is served at (e.g. /contribute/). CROWD_CONFIG: your deployment's Wrangler file
// (a copy of wrangler.jsonc with your ids and vars, kept out of git), so this repo stays deployment-free.
const base = process.env.CROWD_BASE || '/';

export default defineConfig({
  base: base.endsWith('/') ? base : `${base}/`,
  plugins: [
    cloudflare({ viteEnvironment: { name: 'ssr' }, configPath: process.env.CROWD_CONFIG || 'wrangler.jsonc' }),
    reactRouter(),
  ],
  resolve: { tsconfigPaths: true },
});
