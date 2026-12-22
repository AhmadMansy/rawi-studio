import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api, type Line, type LineStatus, type Project, type Take, takeUrl, type Voicing } from './api.ts';
import { Icon, type IconName } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { useNav } from './nav.ts';
import { RecordButton } from './Recorder.tsx';
import { cleanError, EmptyState, Field, looksLikeQuran, Modal, PlayButton, Segmented, useToast } from './ui.tsx';
import { VoicePicker } from './VoiceTab.tsx';

const STATUSES: LineStatus[] = ['draft', 'generated', 'approved', 'failed'];
type Kind = Line['kind'];
const KINDS: Kind[] = ['speech', 'sfx', 'music'];
const KIND_ICON: Record<Kind, IconName> = { speech: 'speech', sfx: 'sfx', music: 'music' };

/** 83456 → 01:23.456 */
export const cueTime = (ms: number) => {
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(Math.round(ms % 1000)).padStart(3, '0')}`;
};

function KindBadge({ kind }: { kind: Kind }) {
  const { t } = useI18n();
  return (
    <span className={`kind-badge ${kind}`} title={t(`kind_${kind}`)}>
      <Icon name={KIND_ICON[kind]} size={13} />
      <span className="sr-only">{t(`kind_${kind}`)}</span>
    </span>
  );
}

interface Props {
  project: Project;
  lines: Line[];
  takes: Take[];
  reload: () => void;
}

export function ScriptTab({ project, lines, takes, reload }: Props) {
  const { t } = useI18n();
  const toast = useToast();
  const nav = useNav();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<LineStatus | ''>('');
  const [section, setSection] = useState<string>('');
  const [kind, setKind] = useState<Kind | ''>('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [plan, setPlan] = useState<{ keys?: string[]; onlyMissing?: boolean } | null>(null);
  const [adding, setAdding] = useState(false);

  const takesByLine = useMemo(() => {
    const m = new Map<string, Take[]>();
    for (const tk of takes) m.set(tk.lineId, [...(m.get(tk.lineId) ?? []), tk]);
    return m;
  }, [takes]);

  const sections = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of lines) if (l.section) m.set(l.section, (m.get(l.section) ?? 0) + 1);
    return [...m.entries()];
  }, [lines]);
  const kinds = useMemo(() => new Set(lines.map((l) => l.kind ?? 'speech')), [lines]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lines.filter(
      (l) =>
        (!status || l.status === status) &&
        (!section || l.section === section) &&
        (!kind || (l.kind ?? 'speech') === kind) &&
        (!q || `${l.key} ${l.text} ${l.tashkeel ?? ''} ${l.character ?? ''}`.toLowerCase().includes(q)),
    );
  }, [lines, search, status, section, kind]);
  const filtering = Boolean(search || status || section || kind);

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
        <div className="search-box">
          <Icon name="search" size={15} />
          <input
            className="search"
            type="search"
            placeholder={t('search')}
            aria-label={t('search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <kbd className="search-kbd" aria-hidden>
            /
          </kbd>
        </div>

        {sections.length > 0 && (
          <label className="select-inline">
            <Icon name="layers" size={14} />
            <select value={section} onChange={(e) => setSection(e.target.value)} aria-label={t('section')}>
              <option value="">{t('allSections', { n: sections.length })}</option>
              {sections.map(([name, n]) => (
                <option key={name} value={name}>
                  {name} ({n})
                </option>
              ))}
            </select>
          </label>
        )}
        {kinds.size > 1 && (
          <label className="select-inline">
            <Icon name="filter" size={14} />
            <select value={kind} onChange={(e) => setKind(e.target.value as Kind | '')} aria-label={t('kindLabel')}>
              <option value="">{t('allKinds')}</option>
              {KINDS.filter((k) => kinds.has(k)).map((k) => (
                <option key={k} value={k}>
                  {t(`kind_${k}`)}
                </option>
              ))}
            </select>
          </label>
        )}
        <span className="grow" />
        <button type="button" onClick={() => setAdding(true)}>
          <Icon name="plus" size={15} />
          {t('addLine')}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => setPlan({ onlyMissing: true })}
          disabled={!lines.length}
        >
          <Icon name="wand" size={15} />
          {t('generateMissing')}
        </button>
      </div>

      <div className="toolbar sub">
        <fieldset className="chips">
          <legend className="sr-only">{t('filterStatus')}</legend>
          <button
            type="button"
            aria-pressed={status === ''}
            className={`chip ${status === '' ? 'on' : ''}`}
            onClick={() => setStatus('')}
          >
            {t('allStatuses')} <bdi className="chip-n">{lines.length}</bdi>
          </button>
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={status === s}
              className={`chip ${s} ${status === s ? 'on' : ''}`}
              onClick={() => setStatus(status === s ? '' : s)}
            >
              <span className="dot" aria-hidden />
              {t(`status_${s}`)} <bdi className="chip-n">{counts[s] ?? 0}</bdi>
            </button>
          ))}
        </fieldset>
      </div>

      {selected.size > 0 && (
        <div className="selection-bar" role="toolbar" aria-label={t('selected', { n: selected.size })}>
          <span className="strong">{t('selected', { n: selected.size })}</span>
          <button type="button" className="ghost sm" onClick={() => setSelected(new Set())}>
            {t('clearSelection')}
          </button>
          <span className="grow" />
          <button type="button" className="danger sm" onClick={removeSelected}>
            <Icon name="trash" size={14} />
            {t('deleteSelected')}
          </button>
          <button type="button" className="primary sm" onClick={() => setPlan({ keys: [...selected] })}>
            <Icon name="wand" size={14} />
            {t('generateSelected')} ({selected.size})
          </button>
        </div>
      )}

      {!lines.length ? (
        <div className="card">
          <EmptyState icon="script" title={t('noLinesTitle')} body={t('formatsHint')}>
            <button type="button" className="primary" onClick={() => nav.setTab('import')}>
              <Icon name="import" size={15} />
              {t('importScript')}
            </button>
            <button type="button" onClick={() => setAdding(true)}>
              <Icon name="plus" size={15} />
              {t('addLine')}
            </button>
          </EmptyState>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="lines">
            <thead>
              <tr>
                <th className="c-check">
                  <input
                    type="checkbox"
                    aria-label={t('selectAll')}
                    checked={allShownSelected}
                    onChange={() => setSelected(allShownSelected ? new Set() : new Set(shown.map((l) => l.key)))}
                  />
                </th>
                <th className="c-key">{t('key')}</th>
                <th>{t('text')}</th>
                <th className="c-char">{t('character')}</th>
                <th className="c-status">{t('statusCol')}</th>
                <th className="c-play">
                  <span className="sr-only">{t('takes')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((l, i) => {
                const lt = takesByLine.get(l.id) ?? [];
                const approvedTake = lt.find((x) => x.id === l.approvedTakeId);
                const best = approvedTake ?? lt[0];
                const spoken = l.tashkeel || l.text;
                const k = l.kind ?? 'speech';
                const head = !section && sections.length > 0 && (i === 0 || shown[i - 1]?.section !== l.section);
                return (
                  <Fragment key={l.id}>
                    {head && (
                      <tr className="sec-row">
                        <td colSpan={6}>
                          <Icon name="layers" size={13} />
                          <span>{l.section || t('noSection')}</span>
                        </td>
                      </tr>
                    )}
                    <tr
                      className={open === l.key ? 'open' : selected.has(l.key) ? 'selected' : ''}
                      tabIndex={0}
                      onClick={() => setOpen(l.key)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter') setOpen(l.key);
                        else if (e.key === ' ') {
                          e.preventDefault();
                          toggle(l.key);
                        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                          e.preventDefault();
                          const row = e.currentTarget;
                          const sib = (
                            e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling
                          ) as HTMLElement | null;
                          const target = sib?.classList.contains('sec-row')
                            ? ((e.key === 'ArrowDown'
                                ? sib.nextElementSibling
                                : sib.previousElementSibling) as HTMLElement | null)
                            : sib;
                          target?.focus();
                        }
                      }}
                    >
                      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops the row click; the checkbox handles keys */}
                      <td className="c-check" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={l.key}
                          checked={selected.has(l.key)}
                          onChange={() => toggle(l.key)}
                        />
                      </td>
                      <td className="c-key">
                        <span className="key-cell">
                          <KindBadge kind={k} />
                          <span className="mono ellipsis" title={l.key}>
                            {l.key}
                          </span>
                        </span>
                      </td>
                      <td className={`c-text ${looksLikeQuran(spoken) ? 'quran' : ''}`} dir="auto">
                        <div className={k === 'speech' ? '' : 'prompt-text'}>
                          {spoken || <span className="muted">—</span>}
                          {l.tashkeel && <span className="badge">{t('tashkeel')}</span>}
                        </div>
                        {(l.startMs !== null && l.startMs !== undefined) || (l.section && section) ? (
                          <div className="line-meta">
                            {l.startMs !== null && l.startMs !== undefined && (
                              <span className="cue" title={t('cue')}>
                                <Icon name="clock" size={12} />
                                <bdi dir="ltr">
                                  {cueTime(l.startMs)}
                                  {l.endMs !== null && l.endMs !== undefined ? ` → ${cueTime(l.endMs)}` : ''}
                                </bdi>
                              </span>
                            )}
                          </div>
                        ) : null}
                      </td>
                      <td className="c-char">{l.character && <span className="char-pill">{l.character}</span>}</td>
                      <td className="c-status">
                        <span className={`status ${l.status}`}>
                          <span className="dot" aria-hidden />
                          {t(`status_${l.status}`)}
                        </span>
                      </td>
                      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops the row click; the buttons handle keys */}
                      <td className="c-play" onClick={(e) => e.stopPropagation()}>
                        <div className="row-actions">
                          {best ? (
                            <PlayButton
                              url={takeUrl(best.id)}
                              label={approvedTake ? t('playApproved') : t('playNewest')}
                            />
                          ) : (
                            <span className="icon-btn placeholder" aria-hidden />
                          )}
                          {k === 'speech' && <RecordButton lineId={l.id} onSaved={reload} />}
                        </div>
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {filtering && !shown.length && (
            <EmptyState icon="search" title={t('noMatchTitle')} body={t('noMatchBody')}>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setStatus('');
                  setSection('');
                  setKind('');
                }}
              >
                {t('clearFilters')}
              </button>
            </EmptyState>
          )}
        </div>
      )}

      {openLine && (
        <LineEditor
          key={openLine.id}
          project={project}
          line={openLine}
          takes={takesByLine.get(openLine.id) ?? []}
          characters={[
            ...new Set([
              ...lines.map((l) => l.character).filter((c): c is string => Boolean(c)),
              ...Object.keys(project.settings.cast),
            ]),
          ].sort((a, b) => a.localeCompare(b))}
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
          sections={sections.map(([n]) => n)}
          onAdd={async (key, text, kind, section) => {
            await api.upsertLines(project.id, [{ key, text, kind, section: section || undefined }]);
            setAdding(false);
            reload();
            setOpen(key);
          }}
        />
      )}
    </div>
  );
}

function KindPicker({ value, onChange }: { value: Kind; onChange: (k: Kind) => void }) {
  const { t } = useI18n();
  return (
    <Segmented
      label={t('kindLabel')}
      value={value}
      onChange={onChange}
      options={KINDS.map((k) => ({ value: k, label: t(`kind_${k}`), icon: KIND_ICON[k] }))}
    />
  );
}

function AddLine({
  onClose,
  onAdd,
  sections,
}: {
  onClose: () => void;
  onAdd: (key: string, text: string, kind: Kind, section: string) => void;
  sections: string[];
}) {
  const { t } = useI18n();
  const [key, setKey] = useState('');
  const [text, setText] = useState('');
  const [kind, setKind] = useState<Kind>('speech');
  const [section, setSection] = useState('');
  return (
    <Modal title={t('addLine')} icon="plus" onClose={onClose}>
      <Field label={t('kindLabel')}>
        <KindPicker value={kind} onChange={setKind} />
      </Field>
      <div className="grid2">
        <Field label={t('key')}>
          <input
            className="mono"
            dir="ltr"
            value={key}
            placeholder="intro_01"
            onChange={(e) => setKey(e.target.value.replace(/\s+/g, '_'))}
          />
        </Field>
        <Field label={t('section')}>
          <input list="sections" value={section} onChange={(e) => setSection(e.target.value)} />
          <datalist id="sections">
            {sections.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
      </div>
      <Field
        label={kind === 'speech' ? t('text') : t('promptLabel')}
        hint={kind === 'speech' ? undefined : t('promptHint')}
        wide
      >
        <textarea dir="auto" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <div className="row end">
        <button type="button" onClick={onClose}>
          {t('cancel')}
        </button>
        <button
          type="button"
          className="primary"
          disabled={!key || !text.trim()}
          onClick={() => onAdd(key, text, kind, section)}
        >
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
  characters,
  onClose,
  onGenerate,
  reload,
}: {
  project: Project;
  line: Line;
  takes: Take[];
  characters: string[];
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
    kind: (line.kind ?? 'speech') as Kind,
  });
  const [voice, setVoice] = useState<Partial<Voicing>>(line.voice ?? {});
  const [showVoice, setShowVoice] = useState(Boolean(line.voice));
  const dirty =
    draft.text !== line.text ||
    draft.tashkeel !== (line.tashkeel ?? '') ||
    draft.character !== (line.character ?? '') ||
    draft.style !== (line.style ?? '') ||
    draft.notes !== (line.notes ?? '') ||
    draft.kind !== (line.kind ?? 'speech') ||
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
          kind: draft.kind,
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
      <header className="drawer-head">
        <KindBadge kind={draft.kind} />
        <h3 className="mono grow ellipsis">{line.key}</h3>
        <span className={`status ${line.status}`}>
          <span className="dot" aria-hidden />
          {t(`status_${line.status}`)}
        </span>
        <button type="button" className="icon-btn ghost" onClick={onClose} aria-label={t('close')} title={t('close')}>
          <Icon name="x" />
        </button>
      </header>
      {(line.section || (line.startMs !== null && line.startMs !== undefined)) && (
        <div className="line-meta drawer-meta">
          {line.section && (
            <span className="cue">
              <Icon name="layers" size={12} />
              {line.section}
            </span>
          )}
          {line.startMs !== null && line.startMs !== undefined && (
            <span className="cue">
              <Icon name="clock" size={12} />
              <bdi dir="ltr">
                {cueTime(line.startMs)}
                {line.endMs !== null && line.endMs !== undefined ? ` → ${cueTime(line.endMs)}` : ''}
              </bdi>
            </span>
          )}
        </div>
      )}
      <Field label={t('kindLabel')}>
        <KindPicker value={draft.kind} onChange={(k) => setDraft({ ...draft, kind: k })} />
      </Field>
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
            {characters.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          {characters.length > 0 && (
            <div className="chips char-chips">
              {characters.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`chip${draft.character === c ? ' on' : ''}`}
                  aria-pressed={draft.character === c}
                  onClick={() => setDraft({ ...draft, character: draft.character === c ? '' : c })}
                >
                  <bdi>{c}</bdi>
                </button>
              ))}
            </div>
          )}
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
        {draft.kind === 'speech' && <RecordButton lineId={line.id} onSaved={reload} />}
        <button
          type="button"
          className="primary"
          onClick={async () => {
            if (dirty) await save();
            onGenerate();
          }}
        >
          <Icon name="wand" size={15} />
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
                  <Icon name="starFill" size={14} /> {t('unapprove')}
                </button>
              ) : (
                <button type="button" onClick={() => api.approveTake(tk.id).then(reload)}>
                  <Icon name="star" size={14} /> {t('approve')}
                </button>
              )}
              <button
                type="button"
                className="icon-btn ghost danger"
                aria-label={t('delete')}
                title={t('delete')}
                onClick={() => api.deleteTake(tk.id).then(reload)}
              >
                <Icon name="trash" size={15} />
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
      const results = await api.generate(id, project.id, { ...plan, force });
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
            <button type="button" className="danger" onClick={stop}>
              {t('stop')}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
