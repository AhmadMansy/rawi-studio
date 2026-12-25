import { useCallback, useEffect, useState } from 'react';
import { api, type Project } from './api.ts';
import { ChangeList } from './Diff.tsx';
import { GenerateDialog } from './GenerateDialog.tsx';
import { Icon, type IconName } from './Icons.tsx';
import { type Key, type T, useI18n } from './i18n.ts';
import { cleanError, EmptyState, Modal, useLoad, useToast } from './ui.tsx';

type Revision = Awaited<ReturnType<typeof api.listRevisions>>[number];
type Change = Awaited<ReturnType<typeof api.revisionChanges>>[number];
type Checkpoint = Awaited<ReturnType<typeof api.listCheckpoints>>[number];
type Restored = Awaited<ReturnType<typeof api.undoRevision>>;

const PAGE = 40;
const SHOWN = 60;

/** The app's method names (and the core's own actions) in words. */
const ACTIONS: [RegExp, Key, IconName][] = [
  [/^undo$/, 'act_undo', 'undo'],
  [/^redo$/, 'act_redo', 'redo'],
  [/^restore/, 'act_restore', 'history'],
  [/^import|^transcribe|^translate/, 'act_import', 'import'],
  [/^replace/, 'act_replace', 'search'],
  [/^delete(Lines)$/, 'act_delete', 'trash'],
  [/tashkeel|quran|candidate/i, 'act_tashkeel', 'tashkeel'],
  [/lexicon/i, 'act_lexicon', 'lexicon'],
  [/crowd/i, 'act_crowd', 'crowd'],
  [/^generate$/, 'act_generate', 'wand'],
  [/approve|take/i, 'act_approve', 'star'],
  [/^updateProject$|preset|providerSwitch/i, 'act_settings', 'settings'],
  [/^upsertLines$/, 'act_edit', 'edit'],
];

function describe(r: Revision): [Key, IconName] {
  const hit = ACTIONS.find(([re]) => re.test(r.action));
  if (hit) return [hit[1], hit[2]];
  if (r.settings && !r.added && !r.edited && !r.removed) return ['act_settings', 'settings'];
  if (r.lexicon && !r.added && !r.edited && !r.removed) return ['act_lexicon', 'lexicon'];
  if (r.removed && !r.added && !r.edited) return ['act_delete', 'trash'];
  return [r.added + r.edited ? 'act_edit' : 'act_other', 'edit'];
}

const counts = (r: Revision, t: T) =>
  [
    r.added && t('revAdded', { n: r.added }),
    r.edited && t('revEdited', { n: r.edited }),
    r.removed && t('revRemoved', { n: r.removed }),
    r.settings && t('revSettings'),
    r.lexicon && t('revLexicon'),
  ].filter(Boolean);

export function HistoryTab({ project, version, reload }: { project: Project; version: number; reload: () => void }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [checkpoints, reloadCheckpoints] = useLoad(() => api.listCheckpoints(project.id), [project.id, version]);
  const [revs, setRevs] = useState<Revision[]>();
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [comparing, setComparing] = useState<Checkpoint | null>(null);
  const [plan, setPlan] = useState<{ keys: string[] } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version changes when the project does
  useEffect(() => {
    api
      .listRevisions(project.id, { limit: limit + 1 })
      .then(setRevs)
      .catch((e) => toast(cleanError(e), 'error'));
  }, [project.id, limit, version, toast]);

  const report = (r: Restored) => {
    toast(t('restored', { n: r.changed }));
    if (r.conflicts.length)
      toast(
        t('restoreConflicts', {
          n: r.conflicts.length,
          keys: r.conflicts
            .slice(0, 5)
            .map((c) => c.key)
            .join(lang === 'ar' ? '، ' : ', '),
        }),
        'info',
      );
    reload();
  };
  const act = async (fn: () => Promise<Restored>) => {
    try {
      report(await fn());
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  const add = async () => {
    try {
      await api.createCheckpoint(project.id, name);
      setName('');
      toast(t('checkpointAdded'));
      reloadCheckpoints();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };
  const when = (ms: number) =>
    new Date(ms).toLocaleString(lang === 'ar' ? 'ar-EG-u-nu-latn' : undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });

  return (
    <div className="tab-body">
      <section className="card">
        <h3>{t('checkpointsTitle')}</h3>
        <p className="muted small">{t('checkpointsHint')}</p>
        <form
          className="row checkpoint-new"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) add();
          }}
        >
          <input
            className="grow"
            aria-label={t('checkpointName')}
            placeholder={t('checkpointPlaceholder')}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="primary" disabled={!name.trim()}>
            <Icon name="flag" size={15} />
            {t('checkpointAdd')}
          </button>
        </form>
        {checkpoints && checkpoints.length > 0 && (
          <ul className="checkpoint-list">
            {checkpoints.map((c) => (
              <li key={c.id}>
                <Icon name="flag" size={15} />
                <div className="grow">
                  <div className="strong" dir="auto">
                    {c.name}
                  </div>
                  <div className="small muted">
                    {when(c.at)} ·{' '}
                    {c.changedSince ? t('checkpointChanged', { n: c.changedSince }) : t('checkpointSame')}
                  </div>
                </div>
                <button type="button" className="sm" disabled={!c.changedSince} onClick={() => setComparing(c)}>
                  {t('checkpointCompare')}
                </button>
                <button
                  type="button"
                  className="sm"
                  disabled={!c.changedSince}
                  onClick={() => {
                    if (confirm(t('checkpointRestoreConfirm', { name: c.name })))
                      act(() => api.restoreCheckpoint(project.id, c.id));
                  }}
                >
                  {t('checkpointRestore')}
                </button>
                <button
                  type="button"
                  className="icon-btn ghost danger"
                  aria-label={`${t('delete')}: ${c.name}`}
                  title={t('delete')}
                  onClick={async () => {
                    if (!confirm(t('checkpointDeleteConfirm', { name: c.name }))) return;
                    await api.deleteCheckpoint(project.id, c.id);
                    reloadCheckpoints();
                  }}
                >
                  <Icon name="trash" size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h3>{t('historyTitle')}</h3>
        <p className="muted small">{t('historyHint')}</p>
        {revs && !revs.length && (
          <EmptyState icon="history" title={t('historyEmptyTitle')} body={t('historyEmptyBody')} />
        )}
        <ol className="rev-list">
          {revs?.slice(0, limit).map((r, i) => {
            const [label, icon] = describe(r);
            const shown = open === r.rev;
            return (
              <li key={r.rev} className={r.undone ? 'undone' : ''}>
                <div className="rev-row">
                  <span className="rev-icon">
                    <Icon name={icon} size={15} />
                  </span>
                  <button
                    type="button"
                    className="rev-main"
                    aria-expanded={shown}
                    title={t('historyShow')}
                    onClick={() => setOpen(shown ? null : r.rev)}
                  >
                    <span className="strong">{t(label)}</span>
                    {r.undone && <span className="badge">{t('revUndone')}</span>}
                    <span className="small muted">
                      {t(`src_${r.source}`)} · {when(r.at)}
                    </span>
                    <span className="small rev-what">
                      {counts(r, t).join(' · ')}
                      {r.keys.length > 0 && (
                        <bdi className="mono muted">
                          {r.keys.join(', ')}
                          {r.added + r.edited + r.removed > r.keys.length ? '…' : ''}
                        </bdi>
                      )}
                    </span>
                  </button>
                  <div className="rev-actions">
                    {!r.undone && r.action !== 'undo' && r.action !== 'redo' && (
                      <button
                        type="button"
                        className="sm ghost"
                        onClick={() => act(() => api.undoRevision(project.id, r.rev))}
                      >
                        <Icon name="undo" size={14} />
                        {t('revUndo')}
                      </button>
                    )}
                    {i > 0 && (
                      <button
                        type="button"
                        className="sm ghost"
                        onClick={() => {
                          if (confirm(t('revRestoreConfirm'))) act(() => api.restoreTo(project.id, r.id));
                        }}
                      >
                        {t('revRestore')}
                      </button>
                    )}
                  </div>
                </div>
                {shown && <RevisionChanges projectId={project.id} rev={r.rev} />}
              </li>
            );
          })}
        </ol>
        {revs && revs.length > limit && (
          <button type="button" className="link" onClick={() => setLimit((n) => n + PAGE)}>
            {t('historyMore')}
          </button>
        )}
      </section>

      {comparing && (
        <Compare
          projectId={project.id}
          checkpoint={comparing}
          onClose={() => setComparing(null)}
          onGenerate={(keys) => {
            setComparing(null);
            setPlan({ keys });
          }}
        />
      )}
      {plan && (
        <GenerateDialog project={project} plan={plan} onClose={() => setPlan(null)} reload={reload} toast={toast} />
      )}
    </div>
  );
}

function RevisionChanges({ projectId, rev }: { projectId: string; rev: string }) {
  const { t } = useI18n();
  const [changes, , error] = useLoad<Change[]>(() => api.revisionChanges(projectId, rev), [projectId, rev]);
  if (error) return <p className="warn">{error}</p>;
  if (!changes) return <p className="muted small">{t('loading')}</p>;
  return <ChangeList changes={changes.slice(0, SHOWN)} total={changes.length} />;
}

function Compare({
  projectId,
  checkpoint,
  onClose,
  onGenerate,
}: {
  projectId: string;
  checkpoint: Checkpoint;
  onClose: () => void;
  onGenerate: (keys: string[]) => void;
}) {
  const { t } = useI18n();
  const [r, , error] = useLoad(() => api.compareCheckpoint(projectId, checkpoint.id), [projectId, checkpoint.id]);
  return (
    <Modal title={`${t('checkpointCompare')}: ${checkpoint.name}`} icon="flag" onClose={onClose} wide>
      {error && <p className="warn">{error}</p>}
      {!r && !error && <p>{t('loading')}</p>}
      {r && (
        <>
          <div className="scroll-area">
            <ChangeList changes={r.changes.slice(0, 200)} total={r.changes.length} />
          </div>
          {r.keys.length > 0 && (
            <div className="row end">
              <button type="button" className="primary" onClick={() => onGenerate(r.keys)}>
                <Icon name="wand" size={15} />
                {t('checkpointGenerate', { n: r.keys.length })}
              </button>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

/** Undo and redo for the project header, with their shortcuts. */
export function UndoButtons({
  projectId,
  version,
  onChanged,
}: {
  projectId: string;
  version: number;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [state] = useLoad(() => api.undoState(projectId), [projectId, version]);
  const step = useCallback(
    async (dir: 'undo' | 'redo') => {
      try {
        const r = await (dir === 'undo' ? api.undo(projectId) : api.redo(projectId));
        if (!r) return toast(t(dir === 'undo' ? 'nothingToUndo' : 'nothingToRedo'), 'info');
        toast(t(dir === 'undo' ? 'undone' : 'redone'));
        onChanged();
      } catch (e) {
        toast(cleanError(e), 'error');
      }
    },
    [projectId, onChanged, toast, t],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || document.querySelector('dialog[open]')) return;
      const k = e.key.toLowerCase();
      if (k !== 'z' && k !== 'y') return;
      // In a text field the keys undo the typing.
      const el = e.target as HTMLElement | null;
      if (el?.closest('textarea, select, [contenteditable="true"], input:not([type="checkbox"])')) return;
      e.preventDefault();
      step(k === 'y' || e.shiftKey ? 'redo' : 'undo');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step]);
  return (
    <div className="undo-buttons">
      {(['undo', 'redo'] as const).map((dir) => (
        <button
          key={dir}
          type="button"
          className="icon-btn"
          disabled={!(dir === 'undo' ? state?.canUndo : state?.canRedo)}
          title={t(dir)}
          aria-label={t(dir)}
          aria-keyshortcuts={dir === 'undo' ? 'Control+Z Meta+Z' : 'Control+Shift+Z Meta+Shift+Z'}
          onClick={() => step(dir)}
        >
          <Icon name={dir} size={16} />
        </button>
      ))}
    </div>
  );
}

/** Versions of one line, in its editor. */
export function LineVersions({
  lineId,
  version,
  onRestored,
}: {
  lineId: string;
  version: string;
  onRestored: () => void;
}) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [versions] = useLoad(() => api.lineVersions(lineId), [lineId, version]);
  if (!versions || versions.length < 2) return null;
  return (
    <details className="versions">
      <summary>
        {t('versionsTitle')} ({versions.length})
      </summary>
      <ul>
        {versions.map((v) => (
          <li key={v.id}>
            <div className="grow">
              <div className="version-text" dir="auto">
                {v.tashkeel || v.text || t('emptyValue')}
              </div>
              <div className="small muted">
                {v.action === 'original'
                  ? t('versionOriginal')
                  : `${t(`src_${v.source}`)} · ${new Date(v.at).toLocaleString(lang === 'ar' ? 'ar-EG-u-nu-latn' : undefined, { dateStyle: 'medium', timeStyle: 'short' })}`}
                {v.fields.length > 0 && ` · ${v.fields.map((f) => t(`field_${f.field}` as Key)).join(' · ')}`}
              </div>
            </div>
            {v.current ? (
              <span className="badge">{t('versionCurrent')}</span>
            ) : (
              <button
                type="button"
                className="sm"
                onClick={async () => {
                  try {
                    await api.restoreLine(lineId, v.id);
                    onRestored();
                  } catch (e) {
                    toast(cleanError(e), 'error');
                  }
                }}
              >
                {t('versionRestore')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
