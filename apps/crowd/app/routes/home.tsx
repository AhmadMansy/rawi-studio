import { data, Link } from 'react-router';
import { Ring } from '../components/Progress';
import { langName } from '../i18n';
import { listProjects } from '../lib/crowd.server';
import { BASE } from '../lib/db.server';
import { useRoot } from '../root';
import type { Route } from './+types/home';

const COOKIE = 'crowd_flang';

/** ?lang=xx filters the projects by target language and is remembered in a cookie; ?lang=all clears it. */
export async function loader({ request }: Route.LoaderArgs) {
  const projects = await listProjects();
  const asked = new URL(request.url).searchParams.get('lang');
  const saved = (request.headers.get('Cookie') ?? '').match(/(?:^|;\s*)crowd_flang=([a-zA-Z-]{2,20})/)?.[1] ?? null;
  const pick = asked ?? saved;
  const langs = [...new Set(projects.map((p) => p.lang))].map((code) => {
    const of = projects.filter((p) => p.lang === code);
    return {
      code,
      items: of.reduce((n, p) => n + p.item_count, 0),
      verified: of.reduce((n, p) => n + p.verified_count, 0),
    };
  });
  const filter = pick && langs.some((l) => l.code === pick) ? pick : null;
  const headers = new Headers();
  if (asked !== null)
    headers.set(
      'Set-Cookie',
      filter
        ? `${COOKIE}=${filter}; Path=${BASE}; Max-Age=31536000; SameSite=Lax`
        : `${COOKIE}=; Path=${BASE}; Max-Age=0; SameSite=Lax`,
    );
  return data(
    {
      projects: filter ? projects.filter((p) => p.lang === filter) : projects,
      langs: langs.sort((a, b) => b.items - a.items),
      filter,
      totals: {
        items: projects.reduce((n, p) => n + p.item_count, 0),
        verified: projects.reduce((n, p) => n + p.verified_count, 0),
      },
    },
    { headers },
  );
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const { t, lang } = useRoot();
  const { projects, langs, filter, totals } = loaderData;
  return (
    <>
      <section className="hero">
        <p className="eyebrow">{t('eyebrow')}</p>
        <h1>{t('tagline')}</h1>
        <p className="lead">{t('intro')}</p>
        {totals.items > 0 && (
          <p className="hero-stat">
            <Ring
              value={Math.round((totals.verified / totals.items) * 100)}
              max={100}
              label={t('progress', { done: totals.verified, total: totals.items })}
              text={t('progress', { done: totals.verified, total: totals.items })}
              display={`${Math.round((totals.verified / totals.items) * 100)}%`}
            />
            <span>
              {t('progress', { done: totals.verified.toLocaleString(lang), total: totals.items.toLocaleString(lang) })}
            </span>
          </p>
        )}
      </section>

      <section aria-labelledby="how-h" className="how-wrap">
        <h2 id="how-h" className="label">
          {t('howTitle')}
        </h2>
        <ol className="how">
          <li>{t('how1')}</li>
          <li>{t('how2')}</li>
          <li>{t('how3')}</li>
        </ol>
      </section>

      <section aria-labelledby="projects-h">
        <div className="row between">
          <h2 id="projects-h">{t('projectsTitle')}</h2>
          <Link to="/leaders" className="small">
            {t('leaders')}{' '}
            <span className="arrow" aria-hidden="true">
              →
            </span>
          </Link>
        </div>
        {langs.length > 1 && (
          <nav className="chips lang-filter" aria-label={t('langFilter')}>
            <Link className="chip" to="?lang=all" aria-current={filter === null ? 'true' : undefined}>
              {t('allLangs')}
            </Link>
            {langs.map((l) => (
              <Link
                key={l.code}
                className="chip"
                to={`?lang=${encodeURIComponent(l.code)}`}
                aria-current={filter === l.code ? 'true' : undefined}
              >
                {langName(l.code, lang)}{' '}
                <span className="n">{l.items ? Math.round((l.verified / l.items) * 100) : 0}%</span>
              </Link>
            ))}
          </nav>
        )}
        {projects.length === 0 ? (
          <p className="muted">{t('noProjects')}</p>
        ) : (
          <ul className="projects">
            {projects.map((p) => {
              const pct = p.item_count ? Math.round((p.verified_count / p.item_count) * 100) : 0;
              const pair = p.source_lang && p.source_lang !== p.lang;
              return (
                <li key={p.slug} className="card project">
                  <p className="pair">
                    {pair && (
                      <>
                        <span>{langName(p.source_lang, lang)}</span>
                        <span className="arrow" aria-hidden="true">
                          {' → '}
                        </span>
                      </>
                    )}
                    <strong>{langName(p.lang, lang)}</strong>
                  </p>
                  <h3>{p.title}</h3>
                  {p.description && <p className="muted">{p.description}</p>}
                  <div className="meter">
                    <progress
                      value={pct}
                      max={100}
                      aria-label={t('progress', { done: p.verified_count, total: p.item_count })}
                    />
                    <span className="small muted">
                      {t('progress', { done: p.verified_count, total: p.item_count })}
                    </span>
                  </div>
                  <div className="row">
                    <Link className="button primary" to={`/p/${p.slug}`}>
                      {t('start')}{' '}
                      <span className="arrow" aria-hidden="true">
                        →
                      </span>
                    </Link>
                    <Link className="button ghost" to={`/p/${p.slug}/all`}>
                      {t('browse')}
                    </Link>
                    <Link className="small" to={`/p/${p.slug}/credits`}>
                      {t('credits')}
                    </Link>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
