import { data } from 'react-router';
import { csv, isoTime, requireAdmin } from '../lib/admin.server';
import { exportComments, exportLines, exportVolunteers, getProject } from '../lib/crowd.server';
import type { Route } from './+types/export';

/** /admin/export/<lines|volunteers|comments>.csv[?project=slug]: CSV downloads for admins. */
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAdmin(request);
  const asked = new URL(request.url).searchParams.get('project') || null;
  const slug = asked && (await getProject(asked)) ? asked : null;
  const day = new Date().toISOString().slice(0, 10);
  const name = (what: string) => `crowd-${what}${slug ? `-${slug}` : ''}-${day}.csv`;

  if (params.kind === 'lines.csv') {
    const { header, rows } = await exportLines(slug);
    return csv(header, rows, name('lines'));
  }
  if (params.kind === 'volunteers.csv') {
    const { users, anonymous } = await exportVolunteers();
    return csv(
      [
        'name',
        'email',
        'credit_name',
        'joined',
        'terms_accepted',
        'blocked',
        'votes',
        'lines_reviewed',
        'suggestions',
        'recordings',
        'accepted',
        'hidden_by_moderators',
        'comments',
        'last_active',
      ],
      [
        ...users.map((u) => [
          u.name,
          u.email,
          u.credit_name,
          isoTime(u.created_at),
          isoTime(u.terms_at),
          Boolean(u.banned),
          u.votes,
          u.lines,
          u.suggestions,
          u.recordings,
          u.accepted,
          u.hidden,
          u.comments,
          isoTime(u.last_active),
        ]),
        // Anonymous voters have no account: one summary row.
        [`(anonymous voters: ${anonymous.people})`, '', '', '', '', '', anonymous.votes],
      ],
      `crowd-volunteers-${day}.csv`,
    );
  }
  if (params.kind === 'comments.csv') {
    const list = await exportComments(slug);
    return csv(
      ['project', 'key', 'name', 'email', 'credit_name', 'comment', 'hidden', 'created'],
      list.map((m) => [
        m.project_slug,
        m.key,
        m.name,
        m.email,
        m.credit_name,
        m.body,
        Boolean(m.hidden),
        isoTime(m.created_at),
      ]),
      name('comments'),
    );
  }
  throw data(null, { status: 404 });
}
