import { index, type RouteConfig, route } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  route('lang', 'routes/lang.ts'),
  route('terms', 'routes/terms.tsx'),
  route('me', 'routes/me.tsx'),
  route('admin', 'routes/admin.tsx'),
  route('admin/export/:kind', 'routes/export.ts'),
  route('leaders', 'routes/leaders.tsx'),
  route('p/:slug', 'routes/next.ts'),
  route('p/:slug/all', 'routes/list.tsx'),
  route('p/:slug/credits', 'routes/credits.tsx'),
  route('p/:slug/i/:key', 'routes/item.tsx'),
] satisfies RouteConfig;
