import { redirect } from 'react-router';

/** Redirect within the app. `to` is an app path ("/p/x"); React Router adds the basename itself. */
export const go = (to: string, init?: ResponseInit) =>
  redirect(to.startsWith('/') && !to.startsWith('//') ? to : '/', init);
