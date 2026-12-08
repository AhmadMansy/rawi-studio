import type { Config } from '@react-router/dev/config';

// CROWD_BASE: where the page is served, e.g. "/contribute/" behind sanabelapps.com. Default "/".
const base = process.env.CROWD_BASE || '/';

export default {
  ssr: true,
  basename: base.endsWith('/') ? base : `${base}/`,
} satisfies Config;
