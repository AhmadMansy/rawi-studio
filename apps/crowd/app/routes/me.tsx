import { Form, Link, useActionData } from 'react-router';
import type { StringKey } from '../i18n';
import { currentUser, getAuth } from '../lib/auth.server';
import { signInWithGoogle } from '../lib/auth-client';
import { deleteAccount, setProfile, voterStats } from '../lib/crowd.server';
import { go } from '../lib/nav.server';
import { BADGES } from '../lib/progress';
import { who } from '../lib/voter.server';
import { useRoot } from '../root';
import type { Route } from './+types/me';

/** Progress for every volunteer (anonymous ones too), plus account settings when signed in. */
export async function loader({ request }: Route.LoaderArgs) {
  const w = await who(request);
  const stats = await voterStats(w.voter, w.user && !w.user.banned ? w.user.id : null);
  return {
    stats,
    account: w.user
      ? { creditName: w.user.creditName, termsAccepted: Boolean(w.user.termsAt), email: w.user.email }
      : null,
  };
}

export async function action({ request }: Route.ActionArgs) {
  const user = await currentUser(request);
  if (!user) throw go('/me');
  const form = await request.formData();
  if (form.get('intent') === 'delete') {
    // Sign out first so the session cookies are cleared, then delete everything.
    const out = await getAuth().api.signOut({ headers: request.headers, asResponse: true });
    await deleteAccount(user.id);
    const headers = new Headers();
    for (const c of out.headers.getSetCookie()) headers.append('Set-Cookie', c);
    return go('/', { headers });
  }
  await setProfile(user.id, String(form.get('credit') ?? ''), form.get('accept') === 'on');
  return { saved: true };
}

export function meta() {
  return [{ name: 'robots', content: 'noindex' }];
}

export default function Me({ loaderData }: Route.ComponentProps) {
  const { t, lang, signInEnabled } = useRoot();
  const saved = useActionData<typeof action>();
  const { stats: s, account } = loaderData;
  const nf = (n: number) => n.toLocaleString(lang);
  const tiles: [string, number, StringKey][] = [
    ['🗳️', s.votes, 'statVotes'],
    ['📄', s.lines, 'statLines'],
    ['☀️', s.today, 'statToday'],
    ['✅', s.helpedVerify, 'statHelped'],
  ];
  const made: [string, number, StringKey][] = [
    ['✏️', s.suggestions, 'statSuggestions'],
    ['🎙️', s.recordings, 'statRecordings'],
    ['⭐', s.accepted, 'statAccepted'],
  ];
  return (
    <>
      <p className="eyebrow">{account?.creditName || t('volunteer')}</p>
      <h1>{t('myProgress')}</h1>

      {s.votes === 0 && s.suggestions + s.recordings === 0 ? (
        <p className="lead">
          {t('noStatsYet')} <Link to="/">{t('start')}</Link>
        </p>
      ) : (
        <>
          <section className="streak card" aria-label={t('statStreak')}>
            <span className="flame" aria-hidden="true">
              🔥
            </span>
            <span>
              <span className="streak-n">{nf(s.streak)}</span> {t('statStreak')}
              <br />
              <span className="small muted">{t('statBest', { n: nf(s.bestStreak) })}</span>
            </span>
          </section>
          <ul className="tiles">
            {(account ? [...tiles, ...made] : tiles).map(([icon, n, k]) => (
              <li key={k} className="tile">
                <span aria-hidden="true">{icon}</span>
                <strong>{nf(n)}</strong>
                <span className="small muted">{t(k)}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <section aria-labelledby="badges-h">
        <h2 id="badges-h">{t('badges')}</h2>
        <ul className="badges">
          {BADGES.map((b) => {
            const has = b.earned(s);
            return (
              <li key={b.id} className={has ? 'earned' : 'locked'}>
                <span className="medal" aria-hidden="true">
                  {b.icon}
                </span>
                <strong>{t(`badge_${b.id}` as StringKey)}</strong>
                <span className="small muted">{t(`badgeHint_${b.id}` as StringKey)}</span>
                <span className="visually-hidden">{has ? '✓' : '—'}</span>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="account-h">
        <h2 id="account-h">{t('account')}</h2>
        {!account ? (
          <div className="card">
            <p>{t('statsAnonNote')}</p>
            {signInEnabled && (
              <button type="button" className="primary" onClick={() => signInWithGoogle()}>
                {t('signIn')}
              </button>
            )}
          </div>
        ) : (
          <>
            <p className="muted" dir="ltr">
              {account.email}
            </p>
            <Form method="post" className="card stack">
              <label>
                {t('creditName')}
                <input name="credit" maxLength={60} defaultValue={account.creditName ?? ''} />
                <span className="small muted">{t('creditHint')}</span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  name="accept"
                  defaultChecked={account.termsAccepted}
                  disabled={account.termsAccepted}
                />
                <span>
                  {t('acceptTerms', { link: '' })}
                  <Link to="/terms">{t('termsLink')}</Link>
                </span>
              </label>
              <div className="row">
                <button type="submit" className="primary">
                  {t('save')}
                </button>
                {saved && 'saved' in saved && (
                  <span className="notice small" role="status">
                    {t('saved')}
                  </span>
                )}
              </div>
            </Form>
            <Form
              method="post"
              className="card danger-zone"
              onSubmit={(e) => {
                if (!confirm(t('deleteConfirm'))) e.preventDefault();
              }}
            >
              <input type="hidden" name="intent" value="delete" />
              <button type="submit" className="danger">
                {t('deleteAccount')}
              </button>
            </Form>
          </>
        )}
      </section>
    </>
  );
}

export function headers() {
  return { 'Cache-Control': 'private, no-store' };
}
