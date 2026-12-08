import { data, Link } from 'react-router';
import { langName } from '../i18n';
import { getProject, projectCredits } from '../lib/crowd.server';
import { useRoot } from '../root';
import type { Route } from './+types/credits';

/** A thank-you page per project: how many helped, and the volunteers who chose to be named. */
export async function loader({ params }: Route.LoaderArgs) {
  const project = await getProject(params.slug);
  if (!project) throw data(null, { status: 404 });
  return { project, ...(await projectCredits(project.slug)) };
}

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.project.title ?? '' }];
}

export default function Credits({ loaderData }: Route.ComponentProps) {
  const { t, lang } = useRoot();
  const { project, people, helpers } = loaderData;
  const nf = (n: number) => n.toLocaleString(lang);
  return (
    <>
      <p className="crumbs small">
        <Link to="/">{t('back')}</Link>
        <span aria-hidden="true"> / </span>
        <Link to={`/p/${project.slug}/all`}>{project.title}</Link>
      </p>
      <p className="eyebrow">{langName(project.lang, lang)}</p>
      <h1>{t('credits')}</h1>
      <p className="lead">{t('creditsIntro', { n: nf(helpers) })} 💚</p>
      {people.length === 0 ? (
        <p className="muted">{t('noCredits')}</p>
      ) : (
        <>
          <h2 className="label">{t('creditsNamed')}</h2>
          <ul className="roll">
            {people.map((p) => (
              <li key={p.name}>
                <strong>{p.name}</strong>
                <span className="small muted">
                  {[
                    p.voices ? t('creditVoices', { n: nf(p.voices) }) : '',
                    p.texts ? t('creditTexts', { n: nf(p.texts) }) : '',
                    p.votes ? t('creditVotes', { n: nf(p.votes) }) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
