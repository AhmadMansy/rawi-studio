import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { useI18n } from './i18n.ts';
import { useNav } from './nav.ts';
import { cleanError, useLoad, useToast } from './ui.tsx';

type Local = { name: string; downloadPage: string };

/**
 * Status of a local engine (Voxarium) with the next step: start it, turn on its API,
 * or download it. `compact` hides itself while the app is ready (used in the voice picker).
 */
export function LocalAppPanel({ provider, local, compact }: { provider: string; local: Local; compact?: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const [status, reload] = useLoad(() => api.localStatus(provider), [provider]);
  const [starting, setStarting] = useState(false);
  const [pct, setPct] = useState<number | null>(null);
  const [file, setFile] = useState<{ file: string; verified: boolean } | null>(null);
  const name = local.name;
  // Rawi's own Python sidecar: installed from Settings → Local models, not from an installer.
  const managed = provider === 'sidecar';
  const nav = useNav();

  // Poll: the user may start, install or switch on the API in the other app at any time.
  useEffect(() => {
    const id = setInterval(reload, status?.state === 'ready' ? 15_000 : status?.state === 'starting' ? 10_000 : 3000);
    return () => clearInterval(id);
  }, [reload, status?.state]);
  useEffect(() => {
    if (status?.state && status.state !== 'stopped') setStarting(false);
  }, [status?.state]);
  useEffect(
    () =>
      window.rawi.onProgress((p) => {
        if (p.jobId === `download:${provider}`) setPct(p.total ? Math.round((p.done / p.total) * 100) : null);
      }),
    [provider],
  );

  if (!status || (compact && status.state === 'ready')) return null;

  const launch = async (show: boolean) => {
    if (await api.localLaunch(provider, show)) setStarting(!show);
    else toast(t('localCannotStart', { name }), 'error');
    reload();
  };

  const download = async () => {
    try {
      const inst = await api.localInstaller(provider);
      if (!inst) {
        api.openUrl(local.downloadPage);
        toast(t('noInstallerYet'));
        return;
      }
      if (!confirm(t('confirmDownload', { name, version: inst.version, size: (inst.size / 1e6).toFixed(0) }))) return;
      setPct(0);
      const r = await api.localDownload(provider);
      if (r) setFile({ file: r.file, verified: r.verified });
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      setPct(null);
    }
  };

  const s = status.state;
  return (
    <div className={`local-app ${s}`}>
      <div className="small">
        {s === 'ready' && (
          <span className="ok-text">
            ✓ {t('localReady', { name })}
            {status.version ? ` · v${status.version}` : ''}
            {status.detail ? ` · ${status.detail}` : ''}
          </span>
        )}
        {s === 'apiOff' && <span className="warn-text">{t('localApiOff', { name })}</span>}
        {s === 'starting' && (
          <span className="warn-text" title={status.detail}>
            {t('localEngineWaiting', { name })}
          </span>
        )}
        {s === 'stopped' && (
          <span className="warn-text">{starting ? t('localStarting', { name }) : t('localStopped', { name })}</span>
        )}
        {s === 'missing' && (
          <span className="warn-text">{managed ? t('sidecarMissingShort') : t('localMissing', { name })}</span>
        )}
      </div>
      <div className="row">
        {s === 'stopped' && (
          <button type="button" className="primary" disabled={starting} onClick={() => launch(false)}>
            {t('startApp', { name })}
          </button>
        )}
        {!managed && (s === 'apiOff' || s === 'starting' || (s === 'stopped' && status.canLaunch)) && (
          <button type="button" onClick={() => launch(true)}>
            {t('openApp', { name })}
          </button>
        )}
        {s === 'missing' && managed && (
          <button type="button" className="primary" onClick={() => nav.go({ kind: 'settings' })}>
            {t('sidecarSetUp')}
          </button>
        )}
        {s === 'missing' && !managed && !file && (
          <>
            <button type="button" className="primary" disabled={pct !== null} onClick={download}>
              {pct !== null ? t('downloading', { pct }) : t('downloadApp', { name })}
            </button>
            <button type="button" className="link" onClick={() => api.openUrl(local.downloadPage)}>
              {t('downloadPage')}
            </button>
          </>
        )}
        {file && s === 'missing' && (
          <>
            <button type="button" className="primary" onClick={() => api.runInstaller(file.file)}>
              {t('runInstaller')}
            </button>
            <span className="small muted">
              {file.verified ? `✓ ${t('downloadVerified')}` : t('downloadUnverified')}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
