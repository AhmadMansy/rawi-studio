import { data } from 'react-router';
import { getProject, nextItemKey } from '../lib/crowd.server';
import { go } from '../lib/nav.server';
import { who } from '../lib/voter.server';
import type { Route } from './+types/next';

/** /p/:slug sends the volunteer to their next line; ?skip=a,b leaves out lines they skipped. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const project = await getProject(params.slug);
  if (!project) throw data(null, { status: 404 });
  const url = new URL(request.url);
  const skip = (url.searchParams.get('skip') ?? '').split(',').filter(Boolean).slice(-50);
  const { voter } = await who(request);
  const key = await nextItemKey(project.slug, voter, skip);
  if (!key) return go(`/p/${project.slug}/all?done=1`);
  const q = new URLSearchParams({ flow: '1' });
  if (skip.length) q.set('skip', skip.join(','));
  return go(`/p/${project.slug}/i/${encodeURIComponent(key)}?${q}`);
}
