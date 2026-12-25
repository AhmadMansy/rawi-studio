import { useEffect, useRef, useState } from 'react';
import { api, type Project } from './api.ts';
import { useI18n } from './i18n.ts';
import { dollars, usd } from './UsageView.tsx';
import { cleanError, Modal } from './ui.tsx';

type Estimate = Awaited<ReturnType<typeof api.estimate>>;

/** What a generation will take (clips, requests, cost), ways to make it cheaper, then its progress. */
export function GenerateDialog({
  project,
  plan,
  onClose,
  reload,
  toast,
}: {
  project: Project;
  plan: { keys?: string[]; onlyMissing?: boolean };
  onClose: () => void;
  reload: () => void;
  toast: (m: string, k?: 'ok' | 'error' | 'info') => void;
}) {
  const { t } = useI18n();
  const [force, setForce] = useState(false);
  const [share, setShare] = useState(true);
  const [sharesByDefault, setSharesByDefault] = useState(true);
  const [copies, setCopies] = useState(1);
  const [economy, setEconomy] = useState<boolean>();
  const [est, setEst] = useState<Estimate>();
  const [job, setJob] = useState<{ id: string; done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getAppSettings().then((s) => {
      setShare(s['batch.mode'] !== 'off');
      setSharesByDefault(s['batch.mode'] !== 'off');
      setEconomy(s['generate.economy']);
    });
  }, []);
  // Unticking stops sharing for this run; ticking follows Settings, or turns it on when Settings has it off.
  const [mode, setMode] = useState<'on' | 'off'>();
  useEffect(() => {
    if (economy === undefined) return;
    let alive = true;
    api
      .estimate(project.id, { ...plan, force, economy, batch: mode, variations: copies })
      .then((e) => alive && setEst(e))
      .catch((e) => alive && setError(cleanError(e)));
    return () => {
      alive = false;
    };
  }, [project.id, plan, force, economy, mode, copies]);

  const jobId = job?.id;
  useEffect(() => {
    if (!jobId) return;
    return window.rawi.onProgress((p) => {
      if (p.jobId === jobId && !p.ended) setJob((j) => (j ? { ...j, done: p.done, total: p.total } : j));
    });
  }, [jobId]);

  const stopped = useRef(false);
  const stop = () => {
    if (!jobId || stopped.current) return;
    stopped.current = true;
    api.cancel(jobId).catch((e) => toast(cleanError(e), 'error'));
  };

  const run = async () => {
    const id = crypto.randomUUID();
    setJob({ id, done: 0, total: est?.toGenerate ?? 0 });
    try {
      const results = await api.generate(id, project.id, { ...plan, force, economy, batch: mode, variations: copies });
      const failed = results.filter((r) => r.error);
      toast(
        t(stopped.current ? 'stoppedSummary' : 'doneSummary', {
          ok: results.length - failed.length,
          failed: failed.length,
        }),
        failed.length ? 'error' : stopped.current ? 'info' : 'ok',
      );
      if (failed[0]?.error) toast(`${failed[0].key}: ${failed[0].error}`, 'error');
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      reload();
      onClose();
    }
  };

  return (
    <Modal title={t('estimateTitle')} icon="wand" onClose={job ? stop : onClose}>
      {error && <p className="warn">{error}</p>}
      {!est && !error && <p>{t('loading')}</p>}
      {est && !job && (
        <>
          <p>
            {est.toGenerate
              ? t('estimateBody', { n: est.toGenerate, chars: est.chars.toLocaleString(), cached: est.cached })
              : t('noCost')}
          </p>
          {est.toGenerate > 0 && (
            <dl className="gen-facts">
              <div>
                <dt>{t('genRequests')}</dt>
                <dd>
                  <bdi>{est.requests.toLocaleString('en-US')}</bdi>
                </dd>
              </div>
              {Object.entries(est.byProvider).map(([p, b]) => (
                <div key={p}>
                  <dt>
                    <bdi>{p}</bdi>
                  </dt>
                  <dd>
                    {b.cost === null
                      ? t('genCostUnknown')
                      : b.cost === 0
                        ? t('genFree')
                        : b.cost < 0.01
                          ? usd(b.cost, t)
                          : `${t('genCost')} ${usd(b.cost, t)}`}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {est.quotas.map((q) => {
            const need = est.byProvider[q.provider]?.requests ?? 0;
            const over = q.used + need > q.limit;
            return (
              <p key={q.provider} className={over ? 'warn' : 'small muted'}>
                {t(over ? 'genQuotaOver' : 'genQuota', { p: q.provider, used: q.used, limit: q.limit, n: need })}
              </p>
            );
          })}
          {est.month.budget && est.cost && est.month.cost + est.cost > est.month.budget ? (
            <p className="warn">
              {t('genBudgetOver', { spent: usd(est.month.cost, t), budget: dollars(est.month.budget) })}
            </p>
          ) : null}
          {(est.sharedBy > 1 || !share) && est.toGenerate > 1 && (
            <label className="check">
              <input
                type="checkbox"
                checked={share}
                onChange={(e) => {
                  setShare(e.target.checked);
                  setMode(!e.target.checked ? 'off' : sharesByDefault ? undefined : 'on');
                }}
              />
              <span>
                {est.sharedBy > 1 ? t('genShare', { n: est.requests, m: est.toGenerate }) : t('genShareOff')}
                <span className="field-hint">{t('genShareHint')}</span>
              </span>
            </label>
          )}
          {est.economyAvailable && (
            <label className="check">
              <input type="checkbox" checked={Boolean(economy)} onChange={(e) => setEconomy(e.target.checked)} />
              {t('genEconomy')}
            </label>
          )}
          <label className="check variations">
            <select value={copies} onChange={(e) => setCopies(Number(e.target.value))}>
              {[1, 2, 3, 4, 6, 8].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span>
              {t('genVariations')}
              <span className="field-hint">{t('genVariationsHint')}</span>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
            {t('forceNew')}
          </label>
          <div className="row end">
            <button type="button" onClick={onClose}>
              {t('cancel')}
            </button>
            <button type="button" className="primary" onClick={run} disabled={!est.toGenerate && !est.cached}>
              {t('run')}
            </button>
          </div>
        </>
      )}
      {job && (
        <>
          <p>{t('progress', { done: job.done, total: job.total })}</p>
          <progress max={Math.max(job.total, 1)} value={job.done} />
          <div className="row end">
            <button type="button" className="danger" onClick={stop}>
              {t('stop')}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
