import { pickLang } from '../i18n';
import { BASE } from '../lib/db.server';
import { go } from '../lib/nav.server';
import type { Route } from './+types/lang';

/** Switch the UI language (cookie) and go back where the visitor was. */
export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const next = pickLang(request) === 'ar' ? 'en' : 'ar';
  return go(String(form.get('back') ?? '/'), {
    headers: { 'Set-Cookie': `crowd_lang=${next}; Path=${BASE}; Max-Age=31536000; SameSite=Lax` },
  });
}

export const loader = () => go('/');
