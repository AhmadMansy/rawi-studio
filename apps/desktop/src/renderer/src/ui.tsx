import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';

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
            {i.msg}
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
      {playing ? '■' : '▶'}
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

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} className="modal" onClose={onClose} onCancel={onClose}>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}

/** Rough Quran detection: Uthmani-only marks (pause signs, alef wasla). Used only to show a caution. */
export const looksLikeQuran = (s: string) => /[ۖ-ۭٱ]/.test(s);
