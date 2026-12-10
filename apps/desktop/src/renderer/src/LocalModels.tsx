import { type ReactNode, useEffect, useState } from 'react';
import { api } from './api.ts';
import { Icon } from './Icons.tsx';
import { DICT, type Key, useI18n } from './i18n.ts';
import { cleanError, useLoad, useToast } from './ui.tsx';
import './studio.css';

type Status = Awaited<ReturnType<typeof api.sidecarStatus>>;

const UV_DOCS = 'https://docs.astral.sh/uv/getting-started/installation/';

const formatBytes = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.ceil(n / 1e3)} KB`;

/** A translated engine text when the dictionary has one, else the engine's own (English) text. */
const localized = (t: (k: Key) => string, key: string, fallback: string) => (key in DICT.en ? t(key as Key) : fallback);

/**
 * Settings → Local models: open TTS models in Rawi's own Python sidecar (core/sidecar.ts).
 * Install an engine, start or stop the server, see disk use and licences, follow install progress.
 */
export function LocalModelsSection({ head }: { head: ReactNode }) {
  const { t } = useI18n();
  const toast = useToast();
  const [loaded, reload] = useLoad(() => api.sidecarStatus(true), []);
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [log, setLog] = useState<string | null>(null);

  useEffect(() => {
    if (loaded) setStatus(loaded);
  }, [loaded]);

  // The server also starts by itself when a line needs it, and the CLI can start or stop it.
  useEffect(() => {
    const id = setInterval(
      () =>
        api
          .sidecarStatus(false)
          .then((s) => setStatus((old) => ({ ...s, diskBytes: old?.diskBytes })))
          .catch(() => {}),
      status?.state === 'starting' ? 2000 : 8000,
    );
    return () => clearInterval(id);
  }, [status?.state]);

  useEffect(
    () =>
      window.rawi.onProgress((p) => {
        if (p.jobId.startsWith('sidecar:') && p.last.key) setLines((l) => [...l.slice(-7), p.last.key]);
      }),
    [],
  );

  if (!status) return null;

  const act = async (what: string, f: () => Promise<Status>) => {
    setBusy(what);
    try {
      setStatus(await f());
      return true;
    } catch (e) {
      toast(cleanError(e), 'error');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const install = async (e: Status['engines'][number]) => {
    if (!e.installed && !confirm(t('sidecarConfirmInstall', { name: e.label, size: e.size }))) return;
    setLines([]);
    if (await act(e.id, () => api.sidecarInstall(e.id))) toast(t('sidecarInstalledToast', { name: e.label }));
  };

  const remove = async () => {
    const size = status.diskBytes ? formatBytes(status.diskBytes) : '';
    if (!confirm(t('sidecarConfirmRemove', { size }))) return;
    await act('remove', () => api.sidecarRemove());
    reload();
  };

  const anyInstalled = status.engines.some((e) => e.installed);
  const s = status.state;
  const stateText =
    s === 'ready'
      ? t('sidecarStateReady')
      : s === 'starting' || busy === 'start'
        ? t('sidecarStateStarting')
        : s === 'stopped'
          ? t('sidecarStateStopped')
          : t('sidecarStateMissing');

  return (
    <section className="card">
      {head}

      <div className="row">
        <span className={`provider-dot${s === 'ready' ? ' on' : ''}`} aria-hidden />
        <span className={`grow small ${s === 'ready' ? 'ok-text' : 'muted'}`}>
          {stateText}
          {s === 'ready' && status.device ? ` · ${t('sidecarDevice', { device: status.device })}` : ''}
          {status.busy ? ` · ${t('sidecarBusy')}` : ''}
        </span>
        {!status.external && anyInstalled && s !== 'ready' && (
          <button
            type="button"
            className="primary"
            disabled={busy !== null || s === 'starting'}
            onClick={() => act('start', () => api.sidecarStart())}
          >
            <Icon name="play" size={14} />
            {t('sidecarStart')}
          </button>
        )}
        {!status.external && (s === 'ready' || s === 'starting') && (
          <button type="button" disabled={busy !== null} onClick={() => act('stop', () => api.sidecarStop())}>
            <Icon name="stop" size={14} />
            {t('sidecarStop')}
          </button>
        )}
      </div>

      {status.external && <p className="small muted">{t('sidecarExternal')}</p>}

      {!status.python && !status.environment && !status.external && (
        <div className="callout">
          <Icon name="info" size={16} />
          <span className="grow">{t('sidecarNoPython')}</span>
          <button type="button" onClick={() => api.openUrl(UV_DOCS)}>
            {t('sidecarGetUv')}
            <Icon name="external" size={14} />
          </button>
        </div>
      )}

      <div className="settings-rows">
        {status.engines.map((e) => (
          <div key={e.id} className="setting-row">
            <div className="grow">
              <div className="strong">
                {e.label}
                {e.arabic && <span className="badge ok">{t('sidecarArabic')}</span>}
                {e.clone && <span className="badge">{t('sidecarClone')}</span>}
                {e.installed && (
                  <span className="badge ok">{e.loaded ? t('sidecarLoaded') : t('sidecarInstalled')}</span>
                )}
              </div>
              <div className="small muted">{localized(t, `sidecarSummary_${e.id}`, e.summary)}</div>
              <div className="small muted">
                {t('sidecarLanguages', { n: e.languages.length })} ·{' '}
                {t('sidecarLicense', { license: localized(t, `sidecarLicense_${e.id}`, e.license) })}
                {!e.commercial && <span className="warn-text"> · {t('sidecarNonCommercial')}</span>} ·{' '}
                <bdi>{e.size}</bdi> ·{' '}
                <button type="button" className="link" onClick={() => api.openUrl(e.docs)}>
                  {t('sidecarDocs')}
                </button>
              </div>
              {busy === e.id && lines.length > 0 && (
                <pre className="small" dir="ltr" aria-live="polite">
                  {lines.join('\n')}
                </pre>
              )}
            </div>
            {!status.external && (
              <button
                type="button"
                className={e.installed ? '' : 'primary'}
                disabled={busy !== null || Boolean(status.installing) || (!status.python && !status.environment)}
                onClick={() => install(e)}
              >
                {busy === e.id ? t('sidecarInstalling') : e.installed ? t('sidecarRepair') : t('sidecarInstall')}
              </button>
            )}
          </div>
        ))}
      </div>

      <p className="small muted">
        {status.python
          ? t('sidecarPython', {
              tool: status.python.kind === 'uv' ? `uv ${status.python.version}` : `Python ${status.python.version}`,
            })
          : ''}
        {status.diskBytes ? ` · ${t('sidecarDisk', { size: formatBytes(status.diskBytes) })}` : ''} ·{' '}
        <button type="button" className="link mono" dir="ltr" onClick={() => api.openFolder(status.dir)}>
          {status.dir}
        </button>
      </p>

      <div className="row">
        <button
          type="button"
          className="link"
          onClick={async () => setLog(log === null ? (await api.sidecarLog()) || t('sidecarLogEmpty') : null)}
        >
          {t('sidecarLog')}
        </button>
        <span className="grow" />
        {!status.external && (status.environment || anyInstalled) && (
          <button type="button" className="danger" disabled={busy !== null} onClick={remove}>
            <Icon name="trash" size={14} />
            {t('sidecarRemove')}
          </button>
        )}
      </div>
      {log !== null && (
        <pre className="small" dir="ltr">
          {log}
        </pre>
      )}
    </section>
  );
}
