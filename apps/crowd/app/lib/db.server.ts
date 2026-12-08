import { env } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../db/schema';

export const getDb = () => drizzle(env.DB, { schema });
export type Db = ReturnType<typeof getDb>;
export { schema };

import { BASE } from './base';

export { BASE };

/** Absolute URL of a path under the app, e.g. url('media/ai/x.mp3'). */
export const publicUrl = (p: string) => `${env.PUBLIC_URL.replace(/\/+$/, '')}${BASE}${p.replace(/^\/+/, '')}`;

export const adminEmails = () =>
  env.ADMIN_EMAILS.split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
