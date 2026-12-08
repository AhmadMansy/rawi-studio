import { Form, Link } from 'react-router';
import { requireAdmin } from '../lib/admin.server';
import { BASE } from '../lib/base';
import {
  allProjects,
  recentComments,
  recentContributions,
  setBanned,
  setCommentHidden,
  setHidden,
} from '../lib/crowd.server';
import { useRoot } from '../root';
import type { Route } from './+types/admin';

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request);
  const [rows, comments, projects] = await Promise.all([recentContributions(150), recentComments(100), allProjects()]);
  return { rows, comments, projects: projects.map((p) => ({ slug: p.slug, title: p.title })) };
}

export async function action({ request }: Route.ActionArgs) {
  const admin = await requireAdmin(request);
  const form = await request.formData();
  const intent = String(form.get('intent'));
  if (intent === 'hide' || intent === 'unhide') await setHidden(String(form.get('id')), intent === 'hide');
  if (intent === 'hideComment' || intent === 'unhideComment')
    await setCommentHidden(String(form.get('id')), intent === 'hideComment');
  if (intent === 'ban' || intent === 'unban') {
    const userId = String(form.get('user'));
    if (userId !== admin.id) await setBanned(userId, intent === 'ban');
  }
  return { ok: true };
}

export default function Admin({ loaderData }: Route.ComponentProps) {
  const { t } = useRoot();
  return (
    <>
      <h1>{t('admin')}</h1>
      <section className="card" aria-labelledby="export-h">
        <h2 id="export-h">{t('exportTitle')}</h2>
        <p className="small muted">{t('exportHint')}</p>
        {/* A plain form: the browser downloads the file instead of the router navigating. */}
        <form method="get" className="stack">
          <label>
            {t('exportProject')}
            <select name="project" defaultValue="">
              <option value="">{t('allProjects')}</option>
              {loaderData.projects.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            <button type="submit" className="primary" formAction={`${BASE}admin/export/lines.csv`}>
              {t('exportLines')}
            </button>
            <button type="submit" className="ghost" formAction={`${BASE}admin/export/comments.csv`}>
              {t('exportComments')}
            </button>
            <button type="submit" className="ghost" formAction={`${BASE}admin/export/volunteers.csv`}>
              {t('exportVolunteers')}
            </button>
          </div>
        </form>
      </section>
      <h2>{t('recentContributions')}</h2>
      <table className="admin">
        <tbody>
          {loaderData.rows.map((r) => (
            <tr key={r.id} className={r.hidden ? 'dim' : ''}>
              <td className="small">
                <Link to={`/p/${r.project_slug}/i/${encodeURIComponent(r.item_key)}`}>
                  {r.project_slug}/{r.item_key}
                </Link>
                <br />
                <span className="muted">{new Date(r.created_at).toISOString().slice(0, 16).replace('T', ' ')}</span>
              </td>
              <td>
                {r.kind === 'text' ? (
                  <span dir="auto">{r.text}</span>
                ) : (
                  // biome-ignore lint/a11y/useMediaCaption: moderation preview
                  <audio controls preload="none" src={`${BASE}media/${r.audio_key}`} />
                )}
                <div className="small muted">
                  👍 {r.up} 👎 {r.down} {r.hidden ? `· ${t('hidden')}` : ''}
                </div>
              </td>
              <td className="small" dir="ltr">
                {r.user_name}
                <br />
                <span className="muted">{r.user_email}</span>
              </td>
              <td>
                <Form method="post" className="row">
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="user" value={r.user_id ?? ''} />
                  <button type="submit" name="intent" value={r.hidden ? 'unhide' : 'hide'}>
                    {r.hidden ? t('unhide') : t('hide')}
                  </button>
                  {r.user_id && (
                    <button type="submit" name="intent" value={r.user_banned ? 'unban' : 'ban'} className="danger">
                      {r.user_banned ? t('unban') : t('ban')}
                    </button>
                  )}
                </Form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>{t('comments')}</h2>
      <table className="admin">
        <tbody>
          {loaderData.comments.map((m) => (
            <tr key={m.id} className={m.hidden ? 'dim' : ''}>
              <td className="small">
                <Link to={`/p/${m.project_slug}/i/${encodeURIComponent(m.item_key)}`}>
                  {m.project_slug}/{m.item_key}
                </Link>
                <br />
                <span className="muted">{new Date(m.created_at).toISOString().slice(0, 16).replace('T', ' ')}</span>
              </td>
              <td dir="auto">{m.body}</td>
              <td className="small" dir="ltr">
                {m.user_name}
                <br />
                <span className="muted">{m.user_email}</span>
              </td>
              <td>
                <Form method="post" className="row">
                  <input type="hidden" name="id" value={m.id} />
                  <input type="hidden" name="user" value={m.user_id} />
                  <button type="submit" name="intent" value={m.hidden ? 'unhideComment' : 'hideComment'}>
                    {m.hidden ? t('unhide') : t('hide')}
                  </button>
                  <button type="submit" name="intent" value={m.user_banned ? 'unban' : 'ban'} className="danger">
                    {m.user_banned ? t('unban') : t('ban')}
                  </button>
                </Form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
