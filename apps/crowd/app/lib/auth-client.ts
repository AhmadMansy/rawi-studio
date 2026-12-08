import { createAuthClient } from 'better-auth/react';

import { BASE } from './base';

export const authClient = createAuthClient({ basePath: `${BASE}api/auth` });

export async function signInWithGoogle() {
  // Local development without Google: sign in to a test account (created on first use).
  if (document.documentElement.hasAttribute('data-dev-signin')) {
    const who = { email: 'tester@localhost.test', password: 'local-test-only' };
    const r = await authClient.signIn.email(who);
    if (r.error) await authClient.signUp.email({ ...who, name: 'Local tester' });
    window.location.reload();
    return;
  }
  await authClient.signIn.social({ provider: 'google', callbackURL: window.location.href });
}

export async function signOut() {
  await authClient.signOut();
  window.location.reload();
}
