import { env } from 'cloudflare:workers';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { BASE, getDb, schema } from './db.server';

/*
 * Google sign-in (Better Auth). Volunteers only need it to record a voice or suggest a text fix;
 * voting works with an anonymous voter id (voter.server.ts). Only name, email and picture are kept.
 */
/**
 * Local development without a Google client: a test account (email + password) so suggesting, recording and
 * commenting can be tried. Never on in a build.
 */
export const devSignIn = () => !env.GOOGLE_CLIENT_ID && import.meta.env.DEV;

/** Whether volunteers can sign in at all. */
export const signInOn = () => Boolean(env.GOOGLE_CLIENT_ID) || devSignIn();

function makeAuth() {
  return betterAuth({
    appName: env.SITE_NAME,
    baseURL: env.PUBLIC_URL,
    basePath: `${BASE}api/auth`,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(getDb(), {
      provider: 'sqlite',
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
      },
    }),
    socialProviders: env.GOOGLE_CLIENT_ID
      ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
      : {},
    emailAndPassword: { enabled: devSignIn() },
    user: {
      additionalFields: {
        creditName: { type: 'string', required: false, input: false },
        termsAt: { type: 'date', required: false, input: false },
        banned: { type: 'boolean', required: false, defaultValue: false, input: false },
      },
    },
    session: { expiresIn: 60 * 60 * 24 * 60, updateAge: 60 * 60 * 24 },
    // No telemetry (it is off by default; keep it off explicitly).
    telemetry: { enabled: false },
  });
}

let auth: ReturnType<typeof makeAuth> | null = null;
export const getAuth = () => {
  auth ??= makeAuth();
  return auth;
};

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  image: string | null;
  creditName: string | null;
  termsAt: Date | null;
  banned: boolean;
}

export async function currentUser(request: Request): Promise<SessionUser | null> {
  if (!signInOn()) return null;
  const s = await getAuth().api.getSession({ headers: request.headers });
  if (!s) return null;
  const u = s.user as typeof s.user & { creditName?: string | null; termsAt?: Date | null; banned?: boolean | null };
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    image: u.image ?? null,
    creditName: u.creditName ?? null,
    termsAt: u.termsAt ?? null,
    banned: Boolean(u.banned),
  };
}
