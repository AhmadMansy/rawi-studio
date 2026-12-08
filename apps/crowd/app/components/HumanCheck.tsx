import { useEffect, useRef, useState } from 'react';
import { useRevalidator } from 'react-router';
import { BASE } from '../lib/base';

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, o: { sitekey: string; callback: (token: string) => void; language?: string }) => string;
    };
  }
}

async function getVoter(token: string | null): Promise<boolean> {
  const r = await fetch(`${BASE}api/voter`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  return r.ok;
}

/** Turnstile once, then an anonymous voter cookie. Without a site key (local dev) a button does it. */
export function HumanCheck({ siteKey, lang, label }: { siteKey: string; lang: string; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const rv = useRevalidator();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!siteKey || !box.current) return;
    const el = box.current;
    const render = () =>
      window.turnstile?.render(el, {
        sitekey: siteKey,
        language: lang,
        callback: async (token) => ((await getVoter(token)) ? rv.revalidate() : setFailed(true)),
      });
    if (window.turnstile) {
      render();
      return;
    }
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = render;
    document.head.appendChild(s);
  }, [siteKey, lang, rv]);
  return (
    <div className="human card">
      <p>{label}</p>
      {siteKey ? (
        <div ref={box} />
      ) : (
        <button
          type="button"
          className="primary"
          onClick={async () => ((await getVoter(null)) ? rv.revalidate() : setFailed(true))}
        >
          ✓
        </button>
      )}
      {failed && <p className="error">:(</p>}
    </div>
  );
}
