import { useEffect, useMemo, useState } from 'react';
import { api, type Line, type LineStatus, type Project, type Take, takeUrl, type Voicing } from './api.ts';
import { useI18n } from './i18n.ts';
import { cleanError, Field, looksLikeQuran, Modal, PlayButton, useToast } from './ui.tsx';
import { VoicePicker } from './VoiceTab.tsx';

const STATUSES: LineStatus[] = ['draft', 'generated', 'approved', 'failed'];

interface Props {
  project: Project;
  lines: Line[];
  takes: Take[];
  reload: () => void;
}

export function ScriptTab({ project, lines, takes, reload }: Props) {
  const { t } = useI18n();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<LineStatus | ''>('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [plan, setPlan] = useState<{ keys?: string[]; onlyMissing?: boolean } | null>(null);
  const [adding, setAdding] = useState(false);

  const takesByLine = useMemo(() => {
    const m = new Map<string, Take[]>();
    for (const tk of takes) m.set(tk.lineId, [...(m.get(tk.lineId) ?? []), tk]);
    return m;
  }, [takes]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lines.filter(
      (l) =>
        (!status || l.status === status) && (!q || `${l.key} ${l.text} ${l.tashkeel ?? ''}`.toLowerCase().includes(q)),
    );
  }, [lines, search, status]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const l of lines) c[l.status] = (c[l.status] ?? 0) + 1;
    return c;
  }, [lines]);

  const toggle = (key: string) => {
    const s = new Set(selected);
    if (s.has(key)) s.delete(key);
    else s.add(key);
    setSelected(s);
  };
  const allShownSelected = shown.length > 0 && shown.every((l) => selected.has(l.key));
  const openLine = lines.find((l) => l.key === open);

  const removeSelected = async () => {
    if (!confirm(t('confirmDeleteLines'))) return;
    await api.deleteLines(project.id, [...selected]);
    setSelected(new Set());
    reload();
  };

  return (
    <div className="tab-body script">
      <div className="toolbar">
        <input
          className="search"
          placeholder={t('search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="chips" role="radiogroup">
          <button type="button" className={`chip ${status === '' ? 'on' : ''}`} onClick={() => setStatus('')}>
            {t('allStatuses')} {lines.length}
          </button>
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              className={`chip ${s} ${status === s ? 'on' : ''}`}
              onClick={() => setStatus(s)}
            >
              {t(`status_${s}`)} {counts[s] ?? 0}
            </button>
          ))}
        </div>
        <span className="grow" />
        <button type="button" onClick={() => setAdding(true)}>
          + {t('addLine')}
        </button>
        {selected.size > 0 && (
          <>
            <button type="button" className="danger" onClick={removeSelected}>
              {t('deleteSelected')}
            </button>
            <button type="button" className="primary" onClick={() => setPlan({ keys: [...selected] })}>
              {t('generateSelected')} ({selected.size})
            </button>
          </>
        )}
        <button type="button" className="primary" onClick={() => setPlan({ onlyMissing: true })}>
          {t('generateMissing')}
        </button>
      </div>

      <div className="table-wrap">
        <table className="lines">
          <thead>
            <tr>
              <th className="c-check">
                <input
                  type="checkbox"
                  checked={allShownSelected}
                  onChange={() => setSelected(allShownSelected ? new Set() : new Set(shown.map((l) => l.key)))}
                />
              </th>
              <th className="c-key">{t('key')}</th>
              <th>{t('text')}</th>
              <th className="c-char">{t('character')}</th>
              <th className="c-status" />
              <th className="c-play" />
            </tr>
          </thead>
          <tbody>
            {shown.map((l) => {
              const lt = takesByLine.get(l.id) ?? [];
              const best = lt.find((x) => x.id === l.approvedTakeId) ?? lt[0];
              const spoken = l.tashkeel || l.text;
              return (
                <tr
                  key={l.id}
                  className={open === l.key ? 'open' : ''}
                  tabIndex={0}
                  onClick={() => setOpen(l.key)}
                  onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && setOpen(l.key)}
                >
                  {/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops the row click; the checkbox handles keys */}
                  <td className="c-check" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={selected.has(l.key)} onChange={() => toggle(l.key)} />
                  </td>
                  <td className="c-key mono">{l.key}</td>
                  <td className={`c-text ${looksLikeQuran(spoken) ? 'quran' : ''}`} dir="auto">
                    {spoken || <span className="muted">—</span>}
                    {l.tashkeel && <span className="badge">{t('tashkeel')}</span>}
                  </td>
                  <td className="c-char">{l.character}</td>
                  <td className="c-status">
                    <span className={`status ${l.status}`}>{t(`status_${l.status}`)}</span>
                  </td>
                  {/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops the row click; the button handles keys */}
                  <td className="c-play" onClick={(e) => e.stopPropagation()}>
                    {best && <PlayButton url={takeUrl(best.id)} label={t('play')} />}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!lines.length && <p className="empty">{t('formatsHint')}</p>}
      </div>

      {openLine && (
        <LineEditor
          key={openLine.id}
          project={project}
          line={openLine}
          takes={takesByLine.get(openLine.id) ?? []}
          onClose={() => setOpen(null)}
          onGenerate={() => setPlan({ keys: [openLine.key] })}
          reload={reload}
        />
      )}
      {plan && (
        <GenerateDialog project={project} plan={plan} onClose={() => setPlan(null)} reload={reload} toast={toast} />
      )}
      {adding && (
        <AddLine
          onClose={() => setAdding(false)}
          onAdd={async (key, text) => {
            await api.upsertLines(project.id, [{ key, text }]);
            setAdding(false);
            reload();
            setOpen(key);
          }}
        />
      )}
    </div>
  );
}

function AddLine({ onClose, onAdd }: { onClose: () => void; onAdd: (key: string, text: string) => void }) {
  const { t } = useI18n();
  const [key, setKey] = useState('');
  const [text, setText] = useState('');
  return (
    <Modal title={t('addLine')} onClose={onClose}>
      <Field label={t('key')}>
        <input className="mono" dir="ltr" value={key} onChange={(e) => setKey(e.target.value.replace(/\s+/g, '_'))} />
      </Field>
      <Field label={t('text')} wide>
        <textarea dir="auto" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <div className="row end">
        <button type="button" onClick={onClose}>
          {t('cancel')}
        </button>
        <button type="button" className="primary" disabled={!key || !text.trim()} onClick={() => onAdd(key, text)}>
          {t('add')}
        </button>
      </div>
    </Modal>
  );
}

function LineEditor({
  project,
  line,
  takes,
  onClose,
  onGenerate,
  reload,
}: {
  project: Project;
  line: Line;
  takes: Take[];
  onClose: () => void;
  onGenerate: () => void;
  reload: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [draft, setDraft] = useState({
    text: line.text,
    tashkeel: line.tashkeel ?? '',
    character: line.character ?? '',
    style: line.style ?? '',
    notes: line.notes ?? '',
  });
  const [voice, setVoice] = useState<Partial<Voicing>>(line.voice ?? {});
  const [showVoice, setShowVoice] = useState(Boolean(line.voice));
  const dirty =
    draft.text !== line.text ||
    draft.tashkeel !== (line.tashkeel ?? '') ||
    draft.character !== (line.character ?? '') ||
    draft.style !== (line.style ?? '') ||
    draft.notes !== (line.notes ?? '') ||
    JSON.stringify(voice) !== JSON.stringify(line.voice ?? {});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    try {
      const clean = Object.fromEntries(Object.entries(voice).filter(([, v]) => v !== undefined && v !== ''));
      await api.upsertLines(project.id, [
        {
          key: line.key,
          text: draft.text,
          tashkeel: draft.tashkeel.trim() || null,
          character: draft.character.trim() || undefined,
          style: draft.style,
          notes: draft.notes,
          voiceOverride: Object.keys(clean).length ? clean : null,
        },
      ]);
      toast(t('saved'));
      reload();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  const spoken = draft.tashkeel || draft.text;
  return (
    <aside className="drawer" aria-label={line.key}>
      <header className="row">
        <h3 className="mono grow">{line.key}</h3>
        <span className={`status ${line.status}`}>{t(`status_${line.status}`)}</span>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t('close')}>
          ✕
        </button>
      </header>
      {looksLikeQuran(spoken) && <p className="warn">{t('quranWarning')}</p>}
      <Field label={t('text')} wide>
        <textarea
          dir="auto"
          rows={3}
          value={draft.text}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
        />
      </Field>
      <Field label={t('tashkeel')} hint={t('tashkeelHint')} wide>
        <textarea
          dir="rtl"
          className="arabic-big"
          rows={3}
          value={draft.tashkeel}
          placeholder={draft.text}
          onChange={(e) => setDraft({ ...draft, tashkeel: e.target.value })}
        />
      </Field>
      <div className="grid2">
        <Field label={t('character')}>
          <input
            list="characters"
            value={draft.character}
            onChange={(e) => setDraft({ ...draft, character: e.target.value })}
          />
          <datalist id="characters">
            {Object.keys(project.settings.cast).map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
        <Field label={t('style')}>
          <input value={draft.style} onChange={(e) => setDraft({ ...draft, style: e.target.value })} />
        </Field>
      </div>
      <Field label={t('notes')} wide>
        <input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
      </Field>
      <label className="check">
        <input
          type="checkbox"
          checked={showVoice}
          onChange={(e) => {
            setShowVoice(e.target.checked);
            if (!e.target.checked) setVoice({});
          }}
        />
        {t('overrideVoice')}
      </label>
      {showVoice && (
        <VoicePicker value={voice} inherit={project.settings.voicing} projectId={project.id} onChange={setVoice} />
      )}
      <div className="row end">
        <button type="button" disabled={!dirty} onClick={save}>
          {t('save')}
        </button>
        <button
          type="button"
          className="primary"
          onClick={async () => {
            if (dirty) await save();
            onGenerate();
          }}
        >
          {takes.length ? t('regenerate') : t('generate')}
        </button>
      </div>

      <h4>
        {t('takes')} ({takes.length})
      </h4>
      {!takes.length && <p className="muted">{t('noTakes')}</p>}
      <ul className="takes">
        {takes.map((tk) => {
          const approved = tk.id === line.approvedTakeId;
          return (
            <li key={tk.id} className={approved ? 'approved' : ''}>
              <PlayButton url={takeUrl(tk.id)} label={t('play')} />
              <div className="grow">
                <div>
                  {tk.provider}
                  {tk.voice ? ` · ${tk.voice}` : ''}
                  {tk.model ? <span className="muted"> · {tk.model}</span> : null}
                </div>
                <div className="muted small">
                  {new Date(tk.createdAt).toLocaleString()} ·{' '}
                  {tk.durationMs ? `${(tk.durationMs / 1000).toFixed(1)}s` : ''} · {tk.source}
                  {tk.textUsed !== spoken && tk.provider !== 'imported' ? ' · ≠' : ''}
                </div>
                {tk.timings && (
                  <div className="words" dir="auto">
                    {tk.timings.map((w, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: words of a take never reorder
                      <span key={`${w.start}-${i}`} title={`${w.start.toFixed(2)}–${w.end.toFixed(2)}s`}>
                        {w.word}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {approved ? (
                <button type="button" className="link" onClick={() => api.unapproveLine(line.id).then(reload)}>
                  ★ {t('unapprove')}
                </button>
              ) : (
                <button type="button" onClick={() => api.approveTake(tk.id).then(reload)}>
                  ☆ {t('approve')}
                </button>
              )}
              <button
                type="button"
                className="icon-btn danger"
                aria-label={t('delete')}
                onClick={() => api.deleteTake(tk.id).then(reload)}
              >
                🗑
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

function GenerateDialog({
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
  const [est, setEst] = useState<{
    toGenerate: number;
    cached: number;
    chars: number;
    byProvider: Record<string, { chars: number; cost: number | null }>;
  }>();
  const [job, setJob] = useState<{ id: string; done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .estimate(project.id, { ...plan, force })
      .then(setEst)
      .catch((e) => setError(cleanError(e)));
  }, [project.id, plan, force]);

  const jobId = job?.id;
  useEffect(() => {
    if (!jobId) return;
    return window.rawi.onProgress((p) => {
      if (p.jobId === jobId) setJob((j) => (j ? { ...j, done: p.done, total: p.total } : j));
    });
  }, [jobId]);

  const run = async () => {
    const id = crypto.randomUUID();
    setJob({ id, done: 0, total: est?.toGenerate ?? 0 });
    try {
      const results = await api.generate(id, project.id, { ...plan, force });
      const failed = results.filter((r) => r.error);
      toast(
        t('doneSummary', { ok: results.length - failed.length, failed: failed.length }),
        failed.length ? 'error' : 'ok',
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
    <Modal title={t('estimateTitle')} onClose={() => !job && onClose()}>
      {error && <p className="warn">{error}</p>}
      {!est && !error && <p>{t('loading')}</p>}
      {est && !job && (
        <>
          <p>
            {est.toGenerate
              ? t('estimateBody', { n: est.toGenerate, chars: est.chars.toLocaleString(), cached: est.cached })
              : t('noCost')}
          </p>
          <ul className="muted">
            {Object.entries(est.byProvider).map(([p, b]) => (
              <li key={p}>
                {p}: {b.chars.toLocaleString()} {b.cost !== null ? `≈ $${b.cost}` : ''}
              </li>
            ))}
          </ul>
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
            <button type="button" className="danger" onClick={() => api.cancel(job.id)}>
              {t('stop')}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
