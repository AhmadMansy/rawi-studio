import { data, Link, useSearchParams } from 'react-router';
import { langName } from '../i18n';
import { getProject, listItems } from '../lib/crowd.server';
import { useRoot } from '../root';
import type { Route } from './+types/list';

const STATUSES = ['open', 'disputed', 'verified'] as const;

export async function loader({ request, params }: Route.LoaderArgs) {
  const project = await getProject(params.slug);
  if (!project) throw data(null, { status: 404 });
  const url = new URL(request.url);
  const s = url.searchParams.get('status');
  const status = STATUSES.includes(s as (typeof STATUSES)[number]) ? s : null;
  const page = Math.max(0, Number(url.searchParams.get('page')) || 0);
  return { project, items: await listItems(project.slug, status, page), status, page };
}

export default function List({ loaderData }: Route.ComponentProps) {
  const { t, lang } = useRoot();
  const { project, items, status, page } = loaderData;
  const [sp] = useSearchParams();
  const href = (patch: Record<string, string | number | null>) => {
    const q = new URLSearchParams(sp);
    q.delete('done');
    for (const [k, v] of Object.entries(patch)) v === null ? q.delete(k) : q.set(k, String(v));
    return `?${q}`;
  };
  return (
    <>
      <p className="crumbs small">
        <Link to="/">{t('back')}</Link>
      </p>
      <h1>{project.title}</h1>
      <p>
        <Link className="button primary" to={`/p/${project.slug}`}>
          {t('start')}{' '}
          <span className="arrow" aria-hidden="true">
            →
          </span>
        </Link>
      </p>
      <p className="pair row">
        {langName(project.lang, lang)} · <Link to={`/p/${project.slug}/credits`}>{t('credits')}</Link>
      </p>
      {sp.get('done') && (
        <p className="card notice" role="status">
          {t('allDone')}
        </p>
      )}
      <nav className="chips" aria-label={t('status')}>
        <Link
          className="chip"
          aria-current={status === null ? 'true' : undefined}
          to={href({ status: null, page: null })}
        >
          {t('allStatuses')}
        </Link>
        {STATUSES.map((s) => (
          <Link
            key={s}
            className="chip"
            aria-current={status === s ? 'true' : undefined}
            to={href({ status: s, page: null })}
          >
            {t(s)}
          </Link>
        ))}
      </nav>
      <ul className="items">
        {items.map((i) => (
          <li key={i.id}>
            <Link to={`/p/${project.slug}/i/${encodeURIComponent(i.key)}`}>
              <span className={`badge ${i.status}`}>{t(i.status as (typeof STATUSES)[number])}</span>
              <span className="grow">{i.lead_text ?? i.key}</span>
              <span className="small muted">{t('votes', { n: i.votes })}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="row">
        {page > 0 && <Link to={href({ page: page - 1 })}>←</Link>}
        {items.length === 50 && <Link to={href({ page: page + 1 })}>→</Link>}
      </div>
    </>
  );
}
