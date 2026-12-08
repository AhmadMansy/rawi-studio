import { Link } from 'react-router';
import { leaderboard } from '../lib/crowd.server';
import { who } from '../lib/voter.server';
import { useRoot } from '../root';
import type { Route } from './+types/leaders';

export async function loader({ request }: Route.LoaderArgs) {
  const period = new URL(request.url).searchParams.get('period') === 'all' ? 'all' : 'month';
  const d = new Date();
  const since = period === 'all' ? 0 : Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const w = await who(request);
  return { period, rows: await leaderboard(since, w.user?.id ?? null) };
}

export default function Leaders({ loaderData }: Route.ComponentProps) {
  const { t, lang } = useRoot();
  const { period, rows } = loaderData;
  const nf = (n: number) => n.toLocaleString(lang);
  const medal = ['🥇', '🥈', '🥉'];
  return (
    <>
      <p className="eyebrow">{t('credits')}</p>
      <h1>{t('leaders')}</h1>
      <p className="lead">{t('leadersIntro')}</p>
      <nav className="chips" aria-label={t('leaders')}>
        <Link className="chip" to="?period=month" aria-current={period === 'month' ? 'true' : undefined}>
          {t('thisMonth')}
        </Link>
        <Link className="chip" to="?period=all" aria-current={period === 'all' ? 'true' : undefined}>
          {t('allTime')}
        </Link>
      </nav>
      {rows.length === 0 ? (
        <p className="card">{t('noLeaders')}</p>
      ) : (
        <ol className="podium">
          {rows.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the list is a ranking; the place is the identity
            <li key={i} className={r.me ? 'me' : ''}>
              <span className="place">{medal[i] ?? nf(i + 1)}</span>
              <span className="who-name">
                <strong>{r.name}</strong>
                {r.me && <span className="badge">{t('you')}</span>}
                <br />
                <span className="small muted">
                  {t('creditVotes', { n: nf(r.votes) })} · {nf(r.contributions)} {t('contributions')} · {nf(r.accepted)}{' '}
                  {t('accepted')}
                </span>
              </span>
              <span className="pts">
                <strong>{nf(r.points)}</strong>
                <span className="small muted">{t('points')}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="small muted">{t('joinLeaders')}</p>
    </>
  );
}
