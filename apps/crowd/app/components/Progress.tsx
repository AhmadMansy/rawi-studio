import { useEffect, useRef, useState } from 'react';
import type { StringKey } from '../i18n';
import { BADGES, SESSION_GOAL } from '../lib/progress';

type T = (k: StringKey, vars?: Record<string, string | number>) => string;

/** Circular progress on a native <progress> (it carries the value for assistive tech). */
export function Ring({
  value,
  max,
  label,
  text,
  display,
}: {
  value: number;
  max: number;
  label: string;
  text: string;
  /** What the centre shows (default: the value). */
  display?: string;
}) {
  const pct = max ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <span className="ring-wrap">
      <progress
        className="ring"
        value={pct}
        max={100}
        aria-label={label}
        aria-valuetext={text}
        style={{ '--value': pct } as React.CSSProperties}
      />
      <span className="ring-text" aria-hidden="true">
        {display ?? value}
      </span>
    </span>
  );
}

const SESSION_KEY = 'crowd_session';
interface Session {
  keys: string[];
  shown: boolean;
}
const readSession = (): Session => {
  try {
    return { keys: [], shown: false, ...JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? '{}') };
  } catch {
    return { keys: [], shown: false };
  }
};
const writeSession = (s: Session) => sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));

/**
 * Lines reviewed in this browser tab, toward SESSION_GOAL. Once reached, a thank-you panel offers to keep
 * going (a new session) or stop.
 */
export function SessionGoal({
  itemKey,
  voted,
  t,
  breakHref,
  children,
}: {
  itemKey: string;
  voted: boolean;
  t: T;
  breakHref: React.ReactNode;
  children: React.ReactNode;
}) {
  const [s, setS] = useState<Session>({ keys: [], shown: false });
  const [celebrate, setCelebrate] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const cur = readSession();
    if (voted && !cur.keys.includes(itemKey)) cur.keys = [...cur.keys, itemKey].slice(-200);
    if (cur.keys.length >= SESSION_GOAL && !cur.shown) {
      cur.shown = true;
      setCelebrate(true);
    }
    writeSession(cur);
    setS(cur);
  }, [itemKey, voted]);
  useEffect(() => {
    if (celebrate) heading.current?.focus();
  }, [celebrate]);
  const n = Math.min(s.keys.length, SESSION_GOAL);
  const more = () => {
    const fresh = { keys: [], shown: false };
    writeSession(fresh);
    setS(fresh);
    setCelebrate(false);
  };
  return (
    <>
      {celebrate && (
        <section className="card celebrate" aria-labelledby="session-done">
          <div className="confetti" aria-hidden="true">
            {Array.from({ length: 14 }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static decoration
              <i key={i} style={{ '--i': i } as React.CSSProperties} />
            ))}
          </div>
          <h2 id="session-done" ref={heading} tabIndex={-1}>
            {t('sessionDone')}
          </h2>
          <p>{t('sessionDoneText', { n: s.keys.length })}</p>
          <div className="row">
            <button type="button" className="primary" onClick={more}>
              {t('keepGoing')}
            </button>
            {breakHref}
          </div>
        </section>
      )}
      <div className="flow-bar">
        <span className="goal">
          <Ring
            value={n}
            max={SESSION_GOAL}
            label={t('sessionGoal')}
            text={t('sessionCount', { n, goal: SESSION_GOAL })}
          />
          <span className="small">
            <strong>{t('sessionGoal')}</strong>
            <br />
            <span className="muted">{t('sessionCount', { n, goal: SESSION_GOAL })}</span>
          </span>
        </span>
        {children}
      </div>
    </>
  );
}

const SEEN_KEY = 'crowd_badges';

/**
 * Shows a toast for each badge earned since the last visit. The first time it only remembers what is already
 * earned, so a new device does not replay old badges. Badges stay listed on the progress page.
 */
export function BadgeToasts({ earned, t }: { earned: string[]; t: T }) {
  const [fresh, setFresh] = useState<string[]>([]);
  const live = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const raw = localStorage.getItem(SEEN_KEY);
    const seen: string[] = raw ? JSON.parse(raw) : earned;
    const added = earned.filter((b) => !seen.includes(b));
    localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...seen, ...earned])]));
    if (!added.length) return;
    setFresh((f) => [...f, ...added.filter((b) => !f.includes(b))]);
    const text = added.map((id) => `${t('badgeNew')} ${t(`badge_${id}` as StringKey)}`).join('. ');
    const doc = document as Document & { ariaNotify?: (s: string) => void };
    if (doc.ariaNotify) doc.ariaNotify(text);
    else if (live.current) live.current.textContent = text;
  }, [earned, t]);
  return (
    <section aria-label={t('notifications')} className="toasts">
      <div ref={live} aria-live="polite" className="visually-hidden" />
      {fresh.map((id) => (
        <Toast key={id} id={id} t={t} onClose={() => setFresh((f) => f.filter((x) => x !== id))} />
      ))}
    </section>
  );
}

function Toast({ id, t, onClose }: { id: string; t: T; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const badge = BADGES.find((b) => b.id === id);
  const close = () => {
    const el = ref.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
    const hadFocus = Boolean(el?.contains(document.activeElement));
    if (el?.hidePopover && el.matches(':popover-open')) el.hidePopover();
    onClose();
    // Keep keyboard users in place: the next toast, else the page heading.
    if (hadFocus) {
      const next = [...document.querySelectorAll<HTMLElement>('.toast-close')].find((b) => !el?.contains(b));
      (next ?? document.querySelector<HTMLElement>('main h1'))?.focus();
    }
  };
  useEffect(() => {
    const el = ref.current as (HTMLDivElement & { showPopover?: () => void }) | null;
    // Without the Popover API the toast is simply a fixed element (see .toast in app.css).
    if (el && 'showPopover' in HTMLElement.prototype && !el.matches(':popover-open')) el.showPopover?.();
  }, []);
  return (
    <div ref={ref} className="toast" {...({ popover: 'manual' } as object)}>
      <span className="toast-icon" aria-hidden="true">
        {badge?.icon}
      </span>
      <span>
        <strong>{t('badgeNew')}</strong>
        <br />
        {t(`badge_${id}` as StringKey)} · <span className="muted">{t(`badgeHint_${id}` as StringKey)}</span>
      </span>
      <button type="button" className="toast-close" aria-label={t('close')} onClick={close}>
        ✕
      </button>
    </div>
  );
}
