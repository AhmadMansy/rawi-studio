import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './Icons.tsx';
import { useI18n } from './i18n.ts';

/* ---------------------------------------------------------------- data hooks */

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): [T | undefined, () => void, string | null] {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: caller supplies deps
  useEffect(() => {
    let alive = true;
    fn()
      .then((d) => {
        if (alive) {
          setData(d);
          setError(null);
        }
      })
      .catch((e: Error) => alive && setError(cleanError(e)));
    return () => {
      alive = false;
    };
  }, [...deps, tick]);
  return [data, useCallback(() => setTick((n) => n + 1), []), error];
}

/** Electron wraps errors as "Error invoking remote method 'rawi': Error: …". */
export const cleanError = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/* -------------------------------------------------------------------- toasts */

type ToastKind = 'ok' | 'error' | 'info';
const ToastCtx = createContext<(msg: string, kind?: ToastKind) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastHost({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string; kind: ToastKind }[]>([]);
  const notify = useCallback((msg: string, kind: ToastKind = 'ok') => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, msg, kind }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), kind === 'error' ? 9000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={notify}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((i) => (
          <div key={i.id} className={`toast ${i.kind}`}>
            <Icon name={i.kind === 'error' ? 'alert' : i.kind === 'info' ? 'info' : 'check'} size={16} />
            <span>{i.msg}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* --------------------------------------------------------------------- audio */

let audio: HTMLAudioElement | null = null;
const listeners = new Set<(url: string | null) => void>();
const emit = (url: string | null) => {
  for (const l of listeners) l(url);
};

export function play(url: string) {
  if (!audio) {
    audio = new Audio();
    audio.onended = () => emit(null);
  }
  if (audio.src === url && !audio.paused) {
    audio.pause();
    emit(null);
    return;
  }
  audio.src = url;
  audio.play().catch(() => emit(null));
  emit(url);
}

export function usePlaying(): string | null {
  const [cur, setCur] = useState<string | null>(null);
  useEffect(() => {
    listeners.add(setCur);
    return () => {
      listeners.delete(setCur);
    };
  }, []);
  return cur;
}

export function PlayButton({ url, label }: { url: string; label: string }) {
  const playing = usePlaying() === url;
  return (
    <button
      type="button"
      className={`icon-btn ${playing ? 'active' : ''}`}
      onClick={() => play(url)}
      title={label}
      aria-label={label}
    >
      <Icon name={playing ? 'stop' : 'play'} size={14} />
    </button>
  );
}

/* ---------------------------------------------------------------- primitives */

export function Field({
  label,
  hint,
  children,
  wide,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children
    <label className={`field ${wide ? 'wide' : ''}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Modal({
  title,
  onClose,
  children,
  wide,
  icon,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  icon?: IconName;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} className={`modal${wide ? ' wide' : ''}`} onClose={onClose} onCancel={onClose} aria-label={title}>
      <header className="modal-head">
        {icon && (
          <span className="modal-icon">
            <Icon name={icon} size={18} />
          </span>
        )}
        <h2>{title}</h2>
        <button type="button" className="icon-btn ghost" onClick={onClose} aria-label={t('close')} title={t('close')}>
          <Icon name="x" />
        </button>
      </header>
      {children}
    </dialog>
  );
}

/* ------------------------------------------------------------ new primitives */

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** Shortcut label for the platform: mod('K') → ⌘K on macOS, Ctrl+K elsewhere. */
export const mod = (k: string) => (isMac ? `⌘${k}` : `Ctrl+${k}`);

/** A keyboard key or combination, e.g. <Kbd keys={mod('K')} />. Split on + (not inside a key). */
export function Kbd({ keys }: { keys: string }) {
  const parts = isMac && keys.startsWith('⌘') ? ['⌘', keys.slice(1)] : keys.split(/\+(?=.)/);
  return (
    <span className="kbd-group" dir="ltr">
      {parts.map((k, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed parts of one shortcut
        <kbd key={i}>{k}</kbd>
      ))}
    </span>
  );
}

/** A labelled horizontal meter. `value` and `max` in any unit. */
export function ProgressBar({
  value,
  max,
  label,
  tone = 'accent',
  size = 'md',
}: {
  value: number;
  max: number;
  label?: string;
  tone?: 'accent' | 'warn' | 'danger';
  size?: 'sm' | 'md';
}) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div
      className={`meter ${tone} ${size}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-label={label}
    >
      <span style={{ inlineSize: `${pct}%` }} />
    </div>
  );
}

/** A small circular progress ring (sidebar, cards). */
export function Ring({ value, max, size = 16 }: { value: number; max: number; size?: number }) {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  const pct = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <svg className="ring" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={r} className="ring-track" />
      {pct > 0 && (
        <circle
          cx="8"
          cy="8"
          r={r}
          className={`ring-fill${pct >= 1 ? ' full' : ''}`}
          strokeDasharray={`${c * pct} ${c}`}
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
}

/** Empty or first-run state: an icon, a title, a line of text and actions. */
export function EmptyState({
  icon,
  title,
  body,
  children,
}: {
  icon: IconName;
  title: string;
  body?: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon name={icon} size={22} />
      </span>
      <h3>{title}</h3>
      {body && <p className="muted">{body}</p>}
      {children && <div className="row center">{children}</div>}
    </div>
  );
}

/** A segmented control (exclusive choice) of toggle buttons; the pressed one is the value. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  iconOnly,
}: {
  value: T;
  options: { value: T; label: string; icon?: IconName }[];
  onChange: (v: T) => void;
  label: string;
  iconOnly?: boolean;
}) {
  return (
    <fieldset className="segmented">
      <legend className="sr-only">{label}</legend>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          aria-label={iconOnly ? o.label : undefined}
          title={o.label}
          className={value === o.value ? 'on' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.icon && <Icon name={o.icon} size={15} />}
          {!iconOnly && <span>{o.label}</span>}
        </button>
      ))}
    </fieldset>
  );
}

/** Page header: title, optional subtitle, actions at the end. */
export function PageHeader({
  title,
  subtitle,
  icon,
  children,
}: {
  title: string;
  subtitle?: string;
  icon?: IconName;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      {icon && (
        <span className="page-icon">
          <Icon name={icon} size={20} />
        </span>
      )}
      <div className="grow">
        <h1>{title}</h1>
        {subtitle && <p className="muted page-sub">{subtitle}</p>}
      </div>
      {children && <div className="row">{children}</div>}
    </header>
  );
}

/** Rough Quran detection (Uthmani-only marks); shows a caution only. */
export { looksLikeQuran } from '@rawi/core/arabic';
