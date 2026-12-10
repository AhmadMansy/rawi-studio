import { type ReactNode, useEffect, useState } from 'react';
import { api, type UpdateStatus } from './api.ts';
import { Icon } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { cleanError, ProgressBar, useToast } from './ui.tsx';

/** The updater's status from main/updater.ts, kept current by 'rawi:update' events. */
export function useUpdateStatus(): UpdateStatus | undefined {
  const [status, setStatus] = useState<UpdateStatus>();
  useEffect(() => {
    let alive = true;
    api
      .updateStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => {});
    const off = window.rawi.onUpdate(setStatus);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return status;
}

const mb = (n: number) => (n / 1024 / 1024).toFixed(1);

/** Settings → Updates: version, status, check now, progress, restart, automatic checks, beta channel. */
export function UpdatesSection({ head }: { head: ReactNode }) {
  const { t } = useI18n();
  const toast = useToast();
  const s = useUpdateStatus();

  // Every change also arrives as an event, so the answers need no handling here.
  const act = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  if (!s) return null;
  const v = s.available?.version ?? '';
  const busy = s.state === 'checking' || s.state === 'downloading';
  const note =
    s.reason === 'unsigned'
      ? t('updateManualUnsigned')
      : s.reason === 'readOnly'
        ? t('updateManualReadOnly')
        : s.reason === 'notAppImage'
          ? t('updateManualNotAppImage')
          : s.reason === 'dev'
            ? t('updateOffDev')
            : s.reason === 'notConfigured'
              ? t('updateOffNotConfigured')
              : null;
  const line =
    s.state === 'checking'
      ? t('updateChecking')
      : s.state === 'available'
        ? t('updateAvailable', { v })
        : s.state === 'downloading'
          ? t('updateDownloading', { v })
          : s.state === 'ready'
            ? t('updateReady', { v })
            : s.state === 'none'
              ? t('updateNone')
              : s.state === 'error'
                ? t('updateError', { error: s.error ?? '' })
                : null;
  const last = s.settings.lastCheck
    ? new Date(s.settings.lastCheck).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    : null;

  return (
    <section className="card">
      {head}
      <div className="settings-rows">
        <div className="setting-row">
          <div className="grow">
            <div className="strong">
              <bdi>{t('updateVersion', { v: s.version })}</bdi>
            </div>
            <div className={`small ${s.state === 'error' ? 'warn-text' : s.state === 'ready' ? 'ok-text' : 'muted'}`}>
              {line ?? (last ? t('updateLastCheck', { time: last }) : '')}
              {line && last && s.state !== 'checking' && (
                <span className="muted"> · {t('updateLastCheck', { time: last })}</span>
              )}
            </div>
          </div>
          {s.available?.url && (s.state === 'available' || s.state === 'downloading' || s.state === 'ready') && (
            <button type="button" className="link" onClick={() => api.openUrl(s.available?.url ?? '')}>
              {s.mode === 'manual' ? t('updateOpenPage') : t('updateWhatsNew')}
              <Icon name="external" size={13} />
            </button>
          )}
          {s.mode === 'auto' && s.state === 'available' && (
            <button type="button" onClick={() => act(() => api.downloadUpdate())}>
              <Icon name="arrowDown" size={14} />
              {t('updateDownload')}
            </button>
          )}
          {s.state === 'ready' ? (
            <button type="button" className="primary" onClick={() => act(() => api.installUpdate())}>
              <Icon name="refresh" size={14} />
              {t('updateRestart')}
            </button>
          ) : (
            s.mode !== 'off' && (
              <button type="button" disabled={busy} onClick={() => act(() => api.checkForUpdates())}>
                <Icon name="refresh" size={14} />
                {t('updateCheckNow')}
              </button>
            )
          )}
        </div>
        {s.state === 'downloading' && s.progress && (
          <div className="setting-row">
            <div className="grow">
              <ProgressBar value={s.progress.percent} max={100} label={t('updateDownloading', { v })} />
            </div>
            <bdi className="small muted mono">
              {s.progress.total ? `${mb(s.progress.transferred)} / ${mb(s.progress.total)} MB` : ''}
            </bdi>
          </div>
        )}
        {note && (
          <div className="setting-row">
            <div className="callout grow">
              <Icon name="info" size={16} />
              <span className="grow small">{note}</span>
            </div>
          </div>
        )}
        {s.mode !== 'off' && (
          <>
            <div className="setting-row">
              <div className="grow">
                <div className="strong">{t('updateAuto')}</div>
                <div className="small muted">
                  {s.mode === 'manual' ? t('updateAutoHintManual') : t('updateAutoHint')}
                </div>
              </div>
              <label className="switch-label">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t('updateAuto')}
                  aria-checked={s.settings.auto}
                  checked={s.settings.auto}
                  onChange={(e) => act(() => api.setUpdateSettings({ auto: e.target.checked }))}
                />
              </label>
            </div>
            <div className="setting-row">
              <div className="grow">
                <div className="strong">{t('updateBeta')}</div>
                <div className="small muted">{t('updateBetaHint')}</div>
              </div>
              <label className="switch-label">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t('updateBeta')}
                  aria-checked={s.settings.channel === 'beta'}
                  checked={s.settings.channel === 'beta'}
                  onChange={(e) => act(() => api.setUpdateSettings({ channel: e.target.checked ? 'beta' : 'stable' }))}
                />
              </label>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/** Sidebar notice: an update is downloaded (restart), or, for builds that cannot update themselves, out. */
export function UpdateNotice() {
  const { t } = useI18n();
  const s = useUpdateStatus();
  const [hidden, setHidden] = useState<string | null>(null);
  if (!s?.available) return null;
  const ready = s.state === 'ready';
  const manual = s.mode === 'manual' && s.state === 'available';
  const v = s.available.version;
  if ((!ready && !manual) || hidden === `${s.state}:${v}`) return null;
  return (
    <div className="jobs update-notice" role="status" aria-live="polite">
      <div className="row">
        <Icon name="sparkles" size={15} />
        <span className="grow small strong">{ready ? t('updateNoticeReady') : t('updateNoticeAvailable')}</span>
        <button
          type="button"
          className="icon-btn ghost sm"
          aria-label={t('updateLater')}
          title={t('updateLater')}
          onClick={() => setHidden(`${s.state}:${v}`)}
        >
          <Icon name="x" size={13} />
        </button>
      </div>
      <span className="small muted">
        <bdi>{ready ? t('updateNoticeReadyBody', { v }) : t('updateNoticeAvailableBody', { v })}</bdi>
      </span>
      {ready ? (
        <button type="button" className="primary" onClick={() => api.installUpdate()}>
          {t('updateRestart')}
        </button>
      ) : (
        <button type="button" onClick={() => api.openUrl(s.available?.url ?? '')}>
          {t('updateOpenPage')}
          <Icon name="external" size={13} />
        </button>
      )}
    </div>
  );
}
