import { env } from 'cloudflare:workers';
import {
  Form,
  isRouteErrorResponse,
  Link,
  Links,
  Meta,
  NavLink,
  Outlet,
  Scripts,
  ScrollRestoration,
  useLocation,
  useRouteLoaderData,
} from 'react-router';
import type { Route } from './+types/root';
import './app.css';
import { type Lang, pickLang, translator } from './i18n';
import { devSignIn, signInOn } from './lib/auth.server';
import { signInWithGoogle, signOut } from './lib/auth-client';
import { adminEmails } from './lib/db.server';
import { who } from './lib/voter.server';

export async function loader({ request }: Route.LoaderArgs) {
  const lang = pickLang(request);
  const w = await who(request);
  return {
    lang,
    siteName: env.SITE_NAME,
    publisher: { name: env.PUBLISHER_NAME, url: env.PUBLISHER_URL, contact: env.CONTACT_EMAIL },
    user: w.user
      ? { name: w.user.name, image: w.user.image, termsAccepted: Boolean(w.user.termsAt), banned: w.user.banned }
      : null,
    isAdmin: Boolean(w.user && adminEmails().includes(w.user.email.toLowerCase())),
    signInEnabled: signInOn(),
    devSignIn: devSignIn(),
  };
}

export type RootData = Awaited<ReturnType<typeof loader>>;

/** Root data and a translator for components. */
export function useRoot() {
  const d = useRouteLoaderData<RootData>('root');
  const lang: Lang = d?.lang ?? 'ar';
  return { ...(d as RootData), lang, t: translator(lang) };
}

export function Layout({ children }: { children: React.ReactNode }) {
  const d = useRouteLoaderData<RootData>('root');
  const lang = d?.lang ?? 'ar';
  return (
    <html lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} data-dev-signin={d?.devSignIn ? '' : undefined}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

function Header() {
  const { t, siteName, user, isAdmin, signInEnabled } = useRoot();
  const loc = useLocation();
  return (
    <header className="top">
      <div className="top-in">
        <Link to="/" className="brand">
          <span className="mark" aria-hidden="true">
            ✦
          </span>
          {siteName}
        </Link>
        <nav className="row nav" aria-label={siteName}>
          <NavLink to="/leaders">{t('leaders')}</NavLink>
          <NavLink to="/me" className="who">
            {user?.image && <img src={user.image} alt="" width={24} height={24} referrerPolicy="no-referrer" />}
            {t('myProgress')}
          </NavLink>
          {isAdmin && <NavLink to="/admin">{t('admin')}</NavLink>}
          {user ? (
            <button type="button" className="link" onClick={() => signOut()}>
              {t('signOut')}
            </button>
          ) : (
            signInEnabled && (
              <button type="button" className="link" onClick={() => signInWithGoogle()}>
                {t('signIn')}
              </button>
            )
          )}
          <Form method="post" action="/lang">
            <input type="hidden" name="back" value={loc.pathname + loc.search} />
            <button type="submit" className="lang-btn" lang={t('lang') === 'English' ? 'en' : 'ar'}>
              {t('lang')}
            </button>
          </Form>
        </nav>
      </div>
    </header>
  );
}
function Footer() {
  const { t, publisher } = useRoot();
  return (
    <footer className="foot muted small">
      <Link to="/terms">{t('termsTitle')}</Link>
      {publisher.name && (
        <span>
          {' · '}
          {publisher.url ? (
            <a href={publisher.url}>{t('publishedBy', { name: publisher.name })}</a>
          ) : (
            t('publishedBy', { name: publisher.name })
          )}
        </span>
      )}
    </footer>
  );
}

export function meta({ loaderData }: Route.MetaArgs) {
  const t = translator(loaderData?.lang ?? 'ar');
  return [
    { title: `${loaderData?.siteName ?? 'Rawi Crowd'} · ${t('tagline')}` },
    { name: 'description', content: t('intro') },
  ];
}

export default function App() {
  return (
    <>
      <Header />
      <main className="wrap">
        <Outlet />
      </main>
      <Footer />
    </>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const lang = useRouteLoaderData<RootData>('root')?.lang ?? 'ar';
  const t = translator(lang);
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    <main className="wrap">
      <h1>{notFound ? '404' : ':('}</h1>
      <p>{notFound ? t('notFound') : t('error')}</p>
      {import.meta.env.DEV && error instanceof Error && <pre dir="ltr">{error.stack}</pre>}
      <Link to="/">{t('back')}</Link>
    </main>
  );
}
