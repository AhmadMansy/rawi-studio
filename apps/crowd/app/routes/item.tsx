import { env } from 'cloudflare:workers';
import { CROWD_REASONS } from '@rawi/core/crowd-protocol';
import { useEffect, useRef, useState } from 'react';
import { data, Link, useFetcher, useSearchParams } from 'react-router';
import { HumanCheck } from '../components/HumanCheck';
import { BadgeToasts, SessionGoal } from '../components/Progress';
import { Recorder } from '../components/Recorder';
import { langName, type StringKey } from '../i18n';
import { signInWithGoogle } from '../lib/auth-client';
import { BASE } from '../lib/base';
import {
  addComment,
  addRecording,
  deleteComment,
  getProject,
  itemComments,
  itemView,
  LIMITS,
  setProfile,
  suggestText,
  vote,
  voterStats,
} from '../lib/crowd.server';
import { earnedBadges } from '../lib/progress';
import { turnstileOff, who } from '../lib/voter.server';
import { useRoot } from '../root';
import type { Route } from './+types/item';

export async function loader({ request, params }: Route.LoaderArgs) {
  const project = await getProject(params.slug);
  if (!project) throw data(null, { status: 404 });
  const w = await who(request);
  const view = await itemView(project.slug, params.key, w.voter);
  if (!view) throw data(null, { status: 404 });
  const [comments, stats] = await Promise.all([
    itemComments(view.item.id),
    voterStats(w.voter, w.user && !w.user.banned ? w.user.id : null),
  ]);
  return {
    project,
    view,
    comments,
    badges: earnedBadges(stats),
    canVote: Boolean(w.voter),
    needsCheck: !w.voter && !w.user,
    userId: w.user?.id ?? null,
    turnstileKey: turnstileOff() ? '' : env.TURNSTILE_SITE_KEY,
    maxSeconds: LIMITS.recordingSeconds,
    maxChars: LIMITS.textChars,
    maxComment: LIMITS.commentChars,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const form = await request.formData();
  const intent = String(form.get('intent'));
  const w = await who(request);
  const fail = (error: string) => ({ ok: false as const, error });
  if (intent === 'vote') {
    if (!w.voter) return fail(w.user?.banned ? 'banned' : 'voter');
    const e = await vote(
      String(form.get('candidate')),
      w.voter,
      w.user?.id ?? null,
      Number(form.get('value')),
      form.get('reason') ? String(form.get('reason')) : null,
    );
    return e ? fail(e) : { ok: true as const, done: 'thanks' };
  }
  // Everything else needs an account that accepted the terms.
  if (!w.user) return fail('voter');
  if (w.user.banned) return fail('banned');
  if (intent === 'terms') {
    await setProfile(w.user.id, String(form.get('credit') ?? '') || w.user.creditName, form.get('accept') === 'on');
    return { ok: true as const, done: 'saved' };
  }
  if (intent === 'uncomment') {
    await deleteComment(String(form.get('id')), w.user.id);
    return { ok: true as const, done: 'saved' };
  }
  if (!w.user.termsAt) return fail('terms');
  let e: string | null = 'gone';
  if (intent === 'suggest') e = await suggestText(params.slug, params.key, w.user.id, String(form.get('text') ?? ''));
  if (intent === 'comment') e = await addComment(params.slug, params.key, w.user.id, String(form.get('body') ?? ''));
  if (intent === 'record') {
    const file = form.get('audio');
    e = file instanceof File ? await addRecording(params.slug, params.key, w.user.id, file) : 'empty';
  }
  return e ? fail(e) : { ok: true as const, done: 'sent' };
}

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.project.title ?? '' }];
}

type Data = Route.ComponentProps['loaderData'];
type Cand = Data['view']['text'][number];

function Votes({ c, disabled, mine }: { c: Cand; disabled: boolean; mine: boolean }) {
  const { t } = useRoot();
  const f = useFetcher<typeof action>();
  const pendingValue = f.state !== 'idle' ? Number(f.formData?.get('value')) : null;
  const pendingReason = f.state !== 'idle' ? ((f.formData?.get('reason') as string | null) ?? null) : undefined;
  const my = pendingValue ?? c.myVote;
  const myReason = pendingReason === undefined ? c.myReason : pendingReason;
  const send = (value: number, reason?: string) =>
    f.submit(
      { intent: 'vote', candidate: c.id, value: String(value), ...(reason ? { reason } : {}) },
      { method: 'post' },
    );
  if (mine) return null;
  return (
    <>
      <div className="votes">
        <button
          type="button"
          className={my === 1 ? 'vote up on' : 'vote up'}
          aria-pressed={my === 1}
          disabled={disabled}
          onClick={() => send(my === 1 ? 0 : 1)}
        >
          <span aria-hidden="true">👍</span> {t('up')} <span className="n">{c.up}</span>
        </button>
        <button
          type="button"
          className={my === -1 ? 'vote down on' : 'vote down'}
          aria-pressed={my === -1}
          disabled={disabled}
          onClick={() => send(my === -1 ? 0 : -1)}
        >
          <span aria-hidden="true">👎</span> {t('down')} <span className="n">{c.down}</span>
        </button>
        {f.data && !f.data.ok && <span className="error small">{t(`err_${f.data.error}` as StringKey)}</span>}
      </div>
      {my === -1 && (
        <fieldset className="reasons">
          <legend className="small muted">{t('whyWrong')}</legend>
          <div className="chips">
            {CROWD_REASONS[c.kind].map((r) => (
              <button
                key={r}
                type="button"
                className="chip"
                aria-pressed={myReason === r}
                onClick={() => send(-1, myReason === r ? undefined : r)}
              >
                {t(`reason_${r}` as StringKey)}
              </button>
            ))}
          </div>
        </fieldset>
      )}
    </>
  );
}

function Reasons({ c }: { c: Cand }) {
  const { t } = useRoot();
  const list = Object.entries(c.reasons).sort((a, b) => b[1] - a[1]);
  if (!list.length) return null;
  return (
    <p className="why small">
      <span className="muted">{t('reasonsSummary')}</span>{' '}
      {list.map(([r, n]) => (
        <span key={r} className="tag">
          {t(`reason_${r}` as StringKey)} <span className="n">×{n}</span>
        </span>
      ))}
    </p>
  );
}

function Origin({ c }: { c: Cand }) {
  const { t } = useRoot();
  return (
    <span className={`origin ${c.origin}`}>
      <span aria-hidden="true">{c.origin === 'ai' ? '✦' : '●'}</span>{' '}
      {c.origin === 'ai' ? t('ai') : c.credit_name ? t('by', { name: c.credit_name }) : t('volunteer')}
    </span>
  );
}

/** Account step before contributing: sign in, then accept the terms once. */
function ContributeGate({ children }: { children: React.ReactNode }) {
  const { t, user, signInEnabled } = useRoot();
  const f = useFetcher<typeof action>();
  if (!signInEnabled) return null;
  if (!user)
    return (
      <p className="small gate">
        <button type="button" className="link" onClick={() => signInWithGoogle()}>
          {t('signIn')}
        </button>{' '}
        — {t('signInToContribute')}
      </p>
    );
  if (user.banned) return <p className="error small">{t('err_banned')}</p>;
  if (!user.termsAccepted)
    return (
      <f.Form method="post" className="terms-gate stack">
        <input type="hidden" name="intent" value="terms" />
        <label className="check">
          <input type="checkbox" name="accept" required />
          <span>
            {t('acceptTerms', { link: '' })}
            <Link to="/terms" target="_blank">
              {t('termsLink')}
            </Link>
          </span>
        </label>
        <label>
          {t('creditName')}
          <input name="credit" maxLength={60} />
          <span className="small muted">{t('creditHint')}</span>
        </label>
        <div>
          <button type="submit" className="primary">
            {t('save')}
          </button>
        </div>
      </f.Form>
    );
  return <>{children}</>;
}

function Suggest({ maxChars, initial }: { maxChars: number; initial: string }) {
  const { t } = useRoot();
  const [open, setOpen] = useState(false);
  const f = useFetcher<typeof action>();
  useEffect(() => {
    if (f.data?.ok && f.state === 'idle') setOpen(false);
  }, [f.data, f.state]);
  return (
    <div className="contribute">
      {f.data?.ok && <p className="notice small">{t('sent')}</p>}
      {f.data && !f.data.ok && <p className="error small">{t(`err_${f.data.error}` as StringKey)}</p>}
      {open ? (
        <f.Form method="post" className="stack">
          <input type="hidden" name="intent" value="suggest" />
          <textarea
            name="text"
            required
            maxLength={maxChars}
            rows={3}
            defaultValue={initial}
            placeholder={t('suggestPh')}
            aria-label={t('suggest')}
          />
          <div className="row">
            <button type="submit" className="primary" disabled={f.state !== 'idle'}>
              {t('send')}
            </button>
            <button type="button" className="ghost" onClick={() => setOpen(false)}>
              {t('cancel')}
            </button>
          </div>
        </f.Form>
      ) : (
        <div>
          <button type="button" className="ghost" onClick={() => setOpen(true)}>
            <span aria-hidden="true">✏️</span> {t('suggest')}
          </button>
        </div>
      )}
    </div>
  );
}

function Record({ maxSeconds }: { maxSeconds: number }) {
  const { t } = useRoot();
  const [open, setOpen] = useState(false);
  const f = useFetcher<typeof action>();
  return (
    <div className="contribute">
      {f.data?.ok && <p className="notice small">{t('sent')}</p>}
      {f.data && !f.data.ok && <p className="error small">{t(`err_${f.data.error}` as StringKey)}</p>}
      {open ? (
        <>
          <p className="small muted">{t('recordHint', { s: maxSeconds })}</p>
          <Recorder
            maxSeconds={maxSeconds}
            busy={f.state !== 'idle'}
            labels={{
              start: t('recStart'),
              stop: t('recStop'),
              again: t('recAgain'),
              send: t('send'),
              noMic: t('recNoMic'),
            }}
            onSend={(blob) => {
              const fd = new FormData();
              fd.set('intent', 'record');
              fd.set('audio', new File([blob], 'take', { type: blob.type }));
              f.submit(fd, { method: 'post', encType: 'multipart/form-data' });
              setOpen(false);
            }}
          />
        </>
      ) : (
        <div>
          <button type="button" className="ghost" onClick={() => setOpen(true)}>
            <span aria-hidden="true">🎙️</span> {t('record')}
          </button>
        </div>
      )}
    </div>
  );
}

function Comments({ list, userId, max }: { list: Data['comments']; userId: string | null; max: number }) {
  const { t, lang } = useRoot();
  const f = useFetcher<typeof action>();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (f.state === 'idle' && f.data?.ok) form.current?.reset();
  }, [f.state, f.data]);
  const when = (ms: number) =>
    new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  return (
    <section className="card comments" aria-labelledby="comments-h">
      <h2 id="comments-h">
        <span aria-hidden="true">💬</span> {t('comments')} <span className="count">{list.length}</span>
      </h2>
      {list.length === 0 ? (
        <p className="muted small">{t('noComments')}</p>
      ) : (
        <ol className="thread">
          {list.map((m) => (
            <li key={m.id}>
              <p className="meta small">
                <strong>{m.credit_name || t('volunteer')}</strong> ·{' '}
                <time dateTime={new Date(m.created_at).toISOString()}>{when(m.created_at)}</time>
                {m.user_id === userId && (
                  <f.Form method="post" className="inline">
                    <input type="hidden" name="intent" value="uncomment" />
                    <input type="hidden" name="id" value={m.id} />
                    <button type="submit" className="link small">
                      {t('deleteComment')}
                    </button>
                  </f.Form>
                )}
              </p>
              <p className="body" dir="auto">
                {m.body}
              </p>
            </li>
          ))}
        </ol>
      )}
      <ContributeGate>
        <f.Form method="post" className="stack" ref={form}>
          <input type="hidden" name="intent" value="comment" />
          <textarea
            name="body"
            required
            maxLength={max}
            rows={2}
            placeholder={t('commentPh')}
            aria-label={t('commentSend')}
          />
          <div className="row">
            <button type="submit" className="ghost" disabled={f.state !== 'idle'}>
              {t('commentSend')}
            </button>
            {f.data && !f.data.ok && <span className="error small">{t(`err_${f.data.error}` as StringKey)}</span>}
          </div>
        </f.Form>
      </ContributeGate>
    </section>
  );
}

export default function Item({ loaderData }: Route.ComponentProps) {
  const { t, lang } = useRoot();
  const { project, view, comments, badges, canVote, needsCheck, userId, turnstileKey, maxSeconds, maxChars } =
    loaderData;
  const [sp] = useSearchParams();
  const flow = sp.get('flow') === '1';
  const skip = (sp.get('skip') ?? '').split(',').filter(Boolean);
  const translated = Boolean(project.source_lang && project.source_lang !== project.lang && view.item.source_text);
  const target = langName(project.lang, lang);
  const best = view.text.find((c) => c.id === view.winners.text)?.text ?? '';
  const voted = [...view.text, ...view.audio].some((c) => c.myVote !== 0);
  const nextHref = `/p/${project.slug}${skip.length ? `?skip=${skip.join(',')}` : ''}`;
  const skipHref = `/p/${project.slug}?skip=${[...skip, view.item.key].slice(-50).map(encodeURIComponent).join(',')}`;
  const textDir = (s: string | null) => (s && /[؀-ۿ]/.test(s) ? 'rtl' : 'auto');
  const status = view.item.status as 'open' | 'verified' | 'disputed';

  return (
    <article className="task">
      <BadgeToasts earned={badges} t={t} />
      <header className="task-head">
        <p className="crumbs small">
          <Link to="/">{t('back')}</Link>
          <span aria-hidden="true"> / </span>
          <Link to={`/p/${project.slug}/all`}>{project.title}</Link>
        </p>
        <div className="row between">
          <h1 tabIndex={-1}>
            <span className="eyebrow">
              {translated ? `${langName(project.source_lang, lang)} → ${target}` : target}
            </span>
            <span className="key" dir="ltr">
              {view.item.key}
            </span>
          </h1>
          <span className={`badge ${status}`}>{t(status)}</span>
        </div>
      </header>

      {needsCheck && <HumanCheck siteKey={turnstileKey} lang={lang} label={t('humanCheck')} />}

      {view.item.note && (
        <p className="note small">
          <strong>{t('note')}:</strong> {view.item.note}
        </p>
      )}

      {translated && (
        <section className="source">
          <h2 className="label">{t('sourceText', { lang: langName(project.source_lang, lang) })}</h2>
          <p className="quote" dir={textDir(view.item.source_text)} lang={project.source_lang ?? undefined}>
            {view.item.source_text}
          </p>
        </section>
      )}

      <section className="card step">
        <h2>
          <span className="num" aria-hidden="true">
            1
          </span>
          {translated ? t('isTextRight') : t('isTextRightSame')}
        </h2>
        <p className="small muted">
          {translated ? t('translation', { lang: target }) : t('textSame', { lang: target })}
        </p>
        <ul className="cands">
          {view.text.map((c) => (
            <li key={c.id} className={c.id === view.winners.text ? 'winning' : ''}>
              <p className="big" dir={textDir(c.text)} lang={project.lang}>
                {c.text}
              </p>
              <div className="row">
                <Origin c={c} />
                {c.id === view.winners.text && view.text.length > 1 && <span className="badge">{t('leading')}</span>}
              </div>
              <Reasons c={c} />
              <Votes c={c} disabled={!canVote} mine={Boolean(userId) && c.user_id === userId} />
            </li>
          ))}
        </ul>
        <ContributeGate>
          <Suggest maxChars={maxChars} initial={best} />
        </ContributeGate>
      </section>

      <section className="card step">
        <h2>
          <span className="num" aria-hidden="true">
            2
          </span>
          {t('isAudioRight')}
        </h2>
        <ul className="cands">
          {view.audio.map((c) => (
            <li key={c.id} className={c.id === view.winners.audio ? 'winning' : ''}>
              {/* biome-ignore lint/a11y/useMediaCaption: the text being checked is shown above */}
              <audio controls preload="none" src={`${BASE}media/${c.audio_key}`} />
              <div className="row">
                <Origin c={c} />
                {c.id === view.winners.audio && view.audio.length > 1 && <span className="badge">{t('leading')}</span>}
              </div>
              <Reasons c={c} />
              <Votes c={c} disabled={!canVote} mine={Boolean(userId) && c.user_id === userId} />
            </li>
          ))}
        </ul>
        <ContributeGate>
          <Record maxSeconds={maxSeconds} />
        </ContributeGate>
      </section>

      <Comments list={comments} userId={userId} max={loaderData.maxComment} />

      {flow && (
        <nav className="flow" aria-label={t('sessionGoal')}>
          <SessionGoal
            itemKey={view.item.key}
            voted={voted}
            t={t}
            breakHref={
              <Link className="button ghost" to="/me">
                {t('takeBreak')}
              </Link>
            }
          >
            <span className="row">
              <Link className="button ghost" to={skipHref}>
                {t('skip')}
              </Link>
              <Link className={voted ? 'button primary' : 'button ghost'} to={nextHref}>
                {t('next')}
              </Link>
            </span>
          </SessionGoal>
        </nav>
      )}
    </article>
  );
}

export function headers() {
  return { 'Cache-Control': 'private, no-store' };
}
