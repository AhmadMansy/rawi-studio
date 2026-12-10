import { useEffect, useState } from 'react';
import { api, type Project, takeUrl } from './api.ts';
import { type Key, useI18n } from './i18n.ts';
import { cleanError, Field, PlayButton, useLoad, useToast } from './ui.tsx';

type Status = Awaited<ReturnType<typeof api.crowdStatus>>;
type Link = NonNullable<Status['link']>;

const STATUS_LABEL: Record<string, Key> = {
  verified: 'verifiedLabel',
  disputed: 'disputedLabel',
  open: 'waitingLabel',
};

/** Publish a project to a Rawi Crowd page and bring the volunteers' results back. */
export function CrowdTab({ project, reload }: { project: Project; reload: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [status, reloadStatus] = useLoad(() => api.crowdStatus(project.id), [project.id]);
  const [projects] = useLoad(() => api.listProjects(), []);
  const [services] = useLoad(() => api.keyServices(), []);
  const hasToken = services?.find((s) => s.id === 'crowd')?.hasKey ?? false;
  const [form, setForm] = useState<Partial<Link>>({});
  const [busy, setBusy] = useState<'' | 'save' | 'publish' | 'pull'>('');
  const [job, setJob] = useState<{ id: string; done: number; total: number } | null>(null);
  const [approve, setApprove] = useState(false);

  useEffect(() => {
    setForm(
      status?.link ?? { server: '', slug: '', title: project.name, approvals: 3, open: true, sourceProjectId: null },
    );
  }, [status?.link, project.name]);
  const jobId = job?.id;
  useEffect(() => {
    if (!jobId) return;
    return window.rawi.onProgress((p) => {
      if (p.jobId === jobId) setJob((j) => (j ? { ...j, done: p.done, total: p.total } : j));
    });
  }, [jobId]);

  const set = (patch: Partial<Link>) => setForm((f) => ({ ...f, ...patch }));
  const run = async (kind: typeof busy, fn: () => Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      setBusy('');
      setJob(null);
    }
  };
  const save = () =>
    api.setCrowdLink(project.id, {
      server: form.server ?? '',
      slug: form.slug || undefined,
      title: form.title,
      description: form.description ?? null,
      sourceProject: form.sourceProjectId ?? null,
      approvals: form.approvals,
      open: form.open,
    });
  const date = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString() : '—');
  type Line = Status['lines'][number];
  const issues = (l: Line) => {
    const sum: Record<string, number> = { ...l.aiIssues.text };
    for (const [r, n] of Object.entries(l.aiIssues.audio)) sum[r] = (sum[r] ?? 0) + n;
    return Object.entries(sum).sort((a, b) => b[1] - a[1]);
  };
  // Older pages send no reasons or comments; the summary fills them with empty values.
  const suggestions =
    status?.lines.filter((l) => l.textFix || l.audioFix || issues(l).length || l.comments.length) ?? [];

  return (
    <div className="tab-body">
      <section className="card">
        <p className="muted small">{t('crowdHint')}</p>
        {!hasToken && <p className="warn small">{t('crowdNoToken')}</p>}
        <div className="grid3">
          <Field label={t('crowdServer')} wide>
            <input
              className="mono"
              dir="ltr"
              placeholder="https://example.com/contribute"
              value={form.server ?? ''}
              onChange={(e) => set({ server: e.target.value })}
            />
          </Field>
          <Field label={t('crowdSlug')}>
            <input className="mono" dir="ltr" value={form.slug ?? ''} onChange={(e) => set({ slug: e.target.value })} />
          </Field>
          <Field label={t('crowdTitle')}>
            <input value={form.title ?? ''} onChange={(e) => set({ title: e.target.value })} />
          </Field>
          <Field label={t('crowdSource')}>
            <select
              value={form.sourceProjectId ?? ''}
              onChange={(e) => set({ sourceProjectId: e.target.value || null })}
            >
              <option value="">{t('crowdSourceNone')}</option>
              {projects
                ?.filter((p) => p.id !== project.id)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.language})
                  </option>
                ))}
            </select>
          </Field>
          <Field label={t('crowdApprovals')} hint={t('crowdApprovalsHint')}>
            <input
              type="number"
              min={1}
              max={50}
              value={form.approvals ?? 3}
              onChange={(e) => set({ approvals: Number(e.target.value) || 1 })}
            />
          </Field>
        </div>
        <Field label={t('crowdDescription')} wide>
          <input value={form.description ?? ''} onChange={(e) => set({ description: e.target.value })} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={form.open ?? true} onChange={(e) => set({ open: e.target.checked })} />
          {t('crowdOpen')}
        </label>
        <div className="row end">
          {status?.link && (
            <button
              type="button"
              className="link"
              onClick={() =>
                run('save', async () => {
                  await api.removeCrowdLink(project.id);
                  reloadStatus();
                })
              }
            >
              {t('crowdUnlink')}
            </button>
          )}
          <button
            type="button"
            disabled={!!busy || !form.server}
            onClick={() =>
              run('save', async () => {
                await save();
                reloadStatus();
                toast(t('saved'));
              })
            }
          >
            {t('save')}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!!busy || !form.server || !hasToken}
            onClick={() => {
              if (!confirm(t('crowdPublishConfirm'))) return;
              run('publish', async () => {
                await save();
                const id = crypto.randomUUID();
                setJob({ id, done: 0, total: 0 });
                const r = await api.publishCrowd(id, project.id);
                toast(t('crowdPublished', { n: r.sent, u: r.uploaded }));
                reloadStatus();
              });
            }}
          >
            {busy === 'publish' ? (job?.total ? `${job.done}/${job.total}` : t('loading')) : t('crowdPublish')}
          </button>
        </div>
      </section>

      {status?.link && (
        <section className="card">
          <div className="row">
            <span className="small muted grow">
              {status.link.publishedAt
                ? t('crowdLast', { p: date(status.link.publishedAt), r: date(status.link.pulledAt) })
                : t('crowdNever')}
            </span>
            {status.url && status.link.publishedAt && (
              <button type="button" className="link" onClick={() => api.openUrl(status.url as string)}>
                {t('crowdOpenPage')}
              </button>
            )}
          </div>
          {status.totals.items > 0 && (
            <p>
              {t('crowdTotals', {
                v: status.totals.verified,
                d: status.totals.disputed,
                o: status.totals.open,
                n: status.totals.items,
              })}
            </p>
          )}
          <div className="row end">
            <label className="check">
              <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} />
              {t('crowdApprove')}
            </label>
            <button
              type="button"
              disabled={!!busy || !hasToken || !status.link.publishedAt}
              onClick={() =>
                run('pull', async () => {
                  const r = await api.pullCrowd(project.id, approve);
                  toast(t('crowdPulled', { i: r.imported, a: r.approved }));
                  reloadStatus();
                  reload();
                })
              }
            >
              {busy === 'pull' ? t('loading') : t('crowdPull')}
            </button>
          </div>
        </section>
      )}

      {status?.link && (
        <section className="card">
          {suggestions.length === 0 ? (
            <p className="muted small">{t('crowdNothing')}</p>
          ) : (
            <table className="crowd-table">
              <tbody>
                {suggestions.map((l) => (
                  <tr key={l.key}>
                    <td className="mono small">{l.key}</td>
                    <td className="small">{t(STATUS_LABEL[l.status] ?? 'waitingLabel')}</td>
                    <td>
                      {l.textFix && (
                        <div className="row">
                          <span className="small muted">{t('crowdTextFix')}:</span>
                          <span dir="auto" className="grow">
                            {l.textFix.text}
                          </span>
                          <span className="small muted">
                            {l.textFix.by ? t('crowdBy', { name: l.textFix.by }) : t('crowdVolunteer')} ·{' '}
                            {l.textFix.score}
                            {l.textFix.verified ? ' ✓' : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              run('save', async () => {
                                await api.applyCrowdText(project.id, l.key);
                                toast(t('crowdApplied'));
                                reloadStatus();
                                reload();
                              })
                            }
                          >
                            {t('crowdApply')}
                          </button>
                        </div>
                      )}
                      {l.audioFix && (
                        <div className="row">
                          <span className="small muted">{t('crowdRecording')}:</span>
                          {l.audioFix.takeId && <PlayButton url={takeUrl(l.audioFix.takeId)} label={t('play')} />}
                          <span className="small muted grow">
                            {l.audioFix.by ? t('crowdBy', { name: l.audioFix.by }) : t('crowdVolunteer')} ·{' '}
                            {l.audioFix.score}
                            {l.audioFix.verified ? ' ✓' : ''}
                            {l.audioFix.takeId ? ` · ${t('crowdImported')}` : ''}
                          </span>
                        </div>
                      )}
                      {issues(l).length > 0 && (
                        <div className="row small">
                          <span className="muted">{t('crowdIssues')}:</span>
                          {issues(l).map(([r, n]) => (
                            <span key={r} className="chip">
                              {t(`crowdReason_${r}` as Key)} ×{n}
                            </span>
                          ))}
                        </div>
                      )}
                      {l.comments.length > 0 && (
                        <details className="small">
                          <summary>
                            {t('crowdComments')} ({l.comments.length})
                          </summary>
                          <ul className="crowd-comments">
                            {l.comments.map((c) => (
                              <li key={`${c.createdAt}-${c.body.slice(0, 20)}`}>
                                <strong>{c.by ?? t('crowdVolunteer')}:</strong> <span dir="auto">{c.body}</span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
