import { hasArabic, stripMarks } from '@rawi/core/arabic';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { api, type Line, type Project } from './api.ts';
import { Icon } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { cleanError, Field, useLoad, useToast } from './ui.tsx';

type LineTashkeel = Awaited<ReturnType<typeof api.lineTashkeel>>;
type Suggestion = Awaited<ReturnType<typeof api.suggestQuranSpans>>[number];

/*
 * Tashkeel tab: run an engine over the Arabic lines, compare engines side by side, pick each
 * word, lock words, and mark Quran passages so they are spoken from the verified text.
 */
export function TashkeelTab({ project, lines, reload }: { project: Project; lines: Line[]; reload: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [engines, reloadEngines] = useLoad(() => api.tashkeelEngines(), []);
  // The local engine is free and offline, so it is the default.
  const [engineId, setEngineId] = useState('rawi-local');
  const [model, setModel] = useState('');
  const [context, setContext] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [apply, setApply] = useState(false);
  const [job, setJob] = useState<{ id: string; done: number; total: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const arabic = useMemo(() => lines.filter((l) => hasArabic(l.text)), [lines]);
  const targets = onlyMissing ? arabic.filter((l) => !l.tashkeel) : arabic;
  const engine = engines?.find((e) => e.id === engineId);

  useEffect(() => {
    if (engine) setModel((m) => (engine.models.some((x) => x.id === m) ? m : engine.defaultModel));
  }, [engine]);

  const jobId = job?.id;
  useEffect(() => {
    if (!jobId) return;
    return window.rawi.onProgress((p) => {
      if (p.jobId === jobId) setJob((j) => (j ? { ...j, done: p.done, total: p.total } : j));
    });
  }, [jobId]);

  const download = async () => {
    const id = `model:${Date.now()}`;
    setJob({ id, done: 0, total: 1 });
    try {
      await api.downloadLocalModel(id);
      toast(t('modelDownloaded'));
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setJob(null);
    reloadEngines();
  };

  const run = async () => {
    if (!engine) return;
    if (!engine.hasKey)
      return toast(t(engine.server ? 'needsServerAddress' : 'needsKey', { name: engine.label }), 'error');
    const id = `tashkeel:${Date.now()}`;
    setJob({ id, done: 0, total: targets.length });
    try {
      const r = await api.runTashkeel(id, project.id, {
        engine: engine.id,
        model,
        keys: targets.map((l) => l.key),
        apply,
        context: context.trim() || undefined,
      });
      const failed = r.filter((x) => x.error);
      const sum = (k: 'changed' | 'rejected') => r.reduce((a, x) => a + x[k], 0);
      toast(t('tashkeelDone', { n: r.length - failed.length, changed: sum('changed'), rejected: sum('rejected') }));
      const quran = r.reduce((a, x) => a + (x.quranUnmarked ?? 0), 0);
      if (quran) toast(t('quranLeftAlone', { n: quran }), 'info');
      if (failed.length) toast(t('tashkeelFailed', { n: failed.length, error: failed[0]?.error ?? '' }), 'error');
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setJob(null);
    setTick((n) => n + 1);
    reload();
  };

  return (
    <div className="tab-body">
      <section className="card">
        <div className="grid4">
          <Field label={t('engine')}>
            <select value={engineId} onChange={(e) => setEngineId(e.target.value)}>
              {engines?.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                  {!e.hasKey
                    ? ` (${t(e.server ? 'serverMissing' : 'keyMissing')})`
                    : !e.ready
                      ? ` (${t('notDownloaded')})`
                      : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('model')}>
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              {engine?.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                  {m.note ? ` · ${m.note}` : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('tashkeelContext')} hint={t('tashkeelContextHint')}>
            <input dir="auto" value={context} onChange={(e) => setContext(e.target.value)} />
          </Field>
        </div>
        <div className="row wrap">
          <label className="check">
            <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />
            {t('onlyMissing')}
          </label>
          <label className="check" title={t('applyHint')}>
            <input type="checkbox" checked={apply} onChange={(e) => setApply(e.target.checked)} />
            {t('applyToLines')}
          </label>
          <span className="grow" />
          {job ? (
            <progress value={job.done} max={job.total || 1} />
          ) : engine && !engine.ready ? (
            <button type="button" className="primary" onClick={download}>
              {t('downloadModel')}
            </button>
          ) : (
            <button type="button" className="primary" disabled={!targets.length} onClick={run}>
              {t('diacritize', { n: targets.length })}
            </button>
          )}
        </div>
        <p className="small muted">{t('applyHint')}</p>
        {engine?.local && <p className="small muted">{t('localEngineHint')}</p>}
        {engine?.id === 'mishkal' && <p className="small muted">{t('mishkalEngineHint')}</p>}
        {engine?.id === 'tashkeel-endpoint' && <p className="small muted">{t('endpointEngineHint')}</p>}
      </section>

      <QuranPanel project={project} onChanged={() => setTick((n) => n + 1)} reload={reload} />

      {arabic.length === 0 ? (
        <p className="empty">{t('noArabicLines')}</p>
      ) : (
        <div className="tashkeel-layout">
          <ul className="tashkeel-lines" aria-label={t('arabicLines')}>
            {arabic.map((l) => (
              <li key={l.id}>
                <button
                  type="button"
                  className={selected === l.id ? 'on' : ''}
                  aria-current={selected === l.id}
                  onClick={() => setSelected(l.id)}
                >
                  <span className="mono small muted" dir="ltr">
                    {l.key}
                  </span>
                  <span className="arabic-line" dir="auto">
                    {l.tashkeel || l.text}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="tashkeel-editor">
            {selected ? (
              <LineEditor key={`${selected}:${tick}`} lineId={selected} engines={engines ?? []} onSaved={reload} />
            ) : (
              <p className="empty">{t('pickLine')}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- Quran */

function QuranPanel({ project, onChanged, reload }: { project: Project; onChanged: () => void; reload: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [available, recheck] = useLoad(() => api.quranAvailable(), []);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Suggestion[] | null>(null);

  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setBusy(false);
  };

  return (
    <section className="card">
      <h3>{t('quranTitle')}</h3>
      <p className="small muted">{t('quranHint')}</p>
      {available === false ? (
        <div className="row">
          <span className="grow">{t('quranNotDownloaded')}</span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await api.downloadQuran();
                toast(t('quranDownloaded'));
                recheck();
              })
            }
          >
            {t('downloadQuran')}
          </button>
        </div>
      ) : (
        <div className="row">
          <button
            type="button"
            disabled={busy || !available}
            onClick={() =>
              act(async () => {
                const s = await api.suggestQuranSpans(project.id);
                setFound(s);
                if (!s.length) toast(t('noQuranFound'), 'info');
              })
            }
          >
            {t('findQuran')}
          </button>
        </div>
      )}
      {found && found.length > 0 && (
        <ul className="quran-found">
          {found.map((s) => (
            <li key={`${s.lineId}:${s.from}`}>
              <div className="grow">
                <div className="small muted">
                  <bdi className="mono">{s.key}</bdi> · <bdi dir="ltr">{s.ref}</bdi>
                  {s.ambiguous && <span className="warn-text"> · {t('ambiguousRef')}</span>}
                </div>
                <div className="quran arabic-big" dir="rtl">
                  {s.text}
                </div>
              </div>
              <button
                type="button"
                className="primary"
                onClick={() =>
                  act(async () => {
                    await api.setQuranSpan(s.lineId, { from: s.from, to: s.to, ref: s.ref });
                    setFound((f) => f?.filter((x) => x !== s) ?? null);
                    onChanged();
                    reload();
                  })
                }
              >
                {t('accept')}
              </button>
              <button type="button" onClick={() => setFound((f) => f?.filter((x) => x !== s) ?? null)}>
                {t('dismiss')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ----------------------------------------------------------- one line */

type Engines = Awaited<ReturnType<typeof api.tashkeelEngines>>;

function LineEditor({ lineId, engines, onSaved }: { lineId: string; engines: Engines; onSaved: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [data, setData] = useState<LineTashkeel>();
  const [sel, setSel] = useState<{ from: number; to: number } | null>(null);
  const [custom, setCustom] = useState('');
  const [ref, setRef] = useState('');

  useEffect(() => {
    api.lineTashkeel(lineId).then(setData, (e) => toast(cleanError(e), 'error'));
  }, [lineId, toast]);

  const save = async (f: () => Promise<LineTashkeel>) => {
    try {
      setData(await f());
      onSaved();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  if (!data) return <p className="muted">{t('loading')}</p>;
  const spanAt = (i: number) => data.quran.find((q) => q.from <= i && i <= q.to);
  const label = (engine: string) => engines.find((e) => e.id === engine)?.label ?? engine;
  const differs = (i: number) => data.candidates.some((c) => c.words[i] && c.words[i] !== data.chosen[i]);
  const one = sel && sel.from === sel.to && !spanAt(sel.from) ? sel.from : null;

  const pick = (i: number, shift: boolean) => {
    setCustom('');
    if (shift && sel) setSel({ from: Math.min(sel.from, i), to: Math.max(sel.to, i) });
    else setSel({ from: i, to: i });
  };

  // Word chips; a Quran span is one chip.
  const chips: ReactNode[] = [];
  for (let i = 0; i < data.base.length; i++) {
    const q = spanAt(i);
    if (q) {
      chips.push(
        <span key={`q${i}`} className="word-chip quran-chip">
          <span className="quran" dir="rtl">
            {q.text}
          </span>
          <span className="small muted" dir="ltr">
            {q.ref}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('removeSpan')}
            title={t('removeSpan')}
            onClick={() => save(() => api.removeQuranSpan(lineId, q.from))}
          >
            ×
          </button>
        </span>,
      );
      i = q.to;
      continue;
    }
    const inSel = sel && sel.from <= i && i <= sel.to;
    const cls = [
      'word-chip',
      inSel ? 'on' : '',
      data.locks.includes(i) ? 'locked' : '',
      differs(i) ? 'differs' : '',
    ].join(' ');
    chips.push(
      <button
        key={i}
        type="button"
        className={cls}
        aria-pressed={Boolean(inSel)}
        title={[data.locks.includes(i) ? t('locked') : '', differs(i) ? t('differs') : ''].filter(Boolean).join(' · ')}
        onClick={(e) => pick(i, e.shiftKey)}
      >
        {data.chosen[i]}
        {data.locks.includes(i) && (
          <span className="lock-mark" aria-hidden>
            <Icon name="lock" size={12} />
          </span>
        )}
      </button>,
    );
  }

  // The forms on offer for the selected word (chosen, as written, every engine's); one button
  // per distinct form, naming everything that proposed it.
  const options: { form: string; from: string }[] = [];
  if (one !== null) {
    const offered = [
      { form: data.chosen[one] ?? '', from: t('current') },
      { form: data.base[one] ?? '', from: t('original') },
      ...data.candidates
        .filter((c) => !c.rejected.includes(one))
        .map((c) => ({ form: c.words[one] ?? '', from: label(c.engine) })),
    ];
    for (const o of offered) {
      if (!o.form) continue;
      const same = options.find((x) => x.form === o.form);
      if (same) same.from += ` · ${o.from}`;
      else options.push({ ...o });
    }
  }

  return (
    <div className="line-editor">
      <div className="row">
        <strong className="mono grow" dir="ltr">
          {data.key}
        </strong>
        {(data.tashkeel || data.freeForm) && (
          <button type="button" className="danger" onClick={() => save(() => api.clearTashkeel(lineId))}>
            {t('clearTashkeel')}
          </button>
        )}
      </div>
      <p className="arabic-big spoken" dir="rtl">
        {data.tashkeel || data.text}
      </p>

      {data.freeForm ? (
        <p className="warn">{t('freeFormWarning')}</p>
      ) : (
        <>
          <p className="small muted">{t('shiftClickHint')}</p>
          <div className="word-chips" dir="rtl">
            {chips}
          </div>

          {one !== null && (
            <div className="word-picker">
              <div className="row wrap" dir="rtl">
                {options.map((o) => (
                  <button
                    key={o.form}
                    type="button"
                    className={`form-option ${o.form === data.chosen[one] ? 'on' : ''}`}
                    onClick={() => save(() => api.editTashkeelWords(lineId, [{ index: one, form: o.form }]))}
                  >
                    <span className="arabic-big">{o.form}</span>
                    <span className="small muted">{o.from}</span>
                  </button>
                ))}
              </div>
              <div className="row">
                <input
                  dir="rtl"
                  className="arabic-big grow"
                  placeholder={t('customForm')}
                  aria-label={t('customForm')}
                  value={custom}
                  onChange={(e) => setCustom(e.target.value)}
                />
                <button
                  type="button"
                  disabled={!custom.trim() || stripMarks(custom.trim()) !== stripMarks(data.base[one] ?? '')}
                  onClick={() => save(() => api.editTashkeelWords(lineId, [{ index: one, form: custom }]))}
                >
                  {t('apply')}
                </button>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={data.locks.includes(one)}
                    onChange={(e) =>
                      save(() => api.editTashkeelWords(lineId, [{ index: one, locked: e.target.checked }]))
                    }
                  />
                  {t('lockWord')}
                </label>
              </div>
            </div>
          )}

          {sel && !spanAt(sel.from) && !spanAt(sel.to) && (
            <div className="row quran-mark">
              <span>{t('markQuran', { from: sel.from, to: sel.to })}</span>
              <input
                dir="ltr"
                className="mono"
                placeholder="2:255"
                aria-label={t('quranRef')}
                title={t('quranRef')}
                value={ref}
                onChange={(e) => setRef(e.target.value)}
              />
              <button
                type="button"
                disabled={!ref.trim()}
                onClick={() =>
                  save(async () => {
                    const r = await api.setQuranSpan(lineId, { ...sel, ref });
                    setSel(null);
                    setRef('');
                    return r;
                  })
                }
              >
                {t('accept')}
              </button>
            </div>
          )}

          <h4>{t('engine')}</h4>
          {data.candidates.length === 0 ? (
            <p className="small muted">{t('noCandidates')}</p>
          ) : (
            <table className="compare">
              <tbody>
                {data.candidates.map((c) => (
                  <tr key={c.engine}>
                    <th scope="row">
                      {label(c.engine)}
                      <div className="small muted mono" dir="ltr">
                        {c.model}
                      </div>
                    </th>
                    <td dir="rtl" className="arabic-big">
                      {c.words.map((w, i) => {
                        const cls = c.rejected.includes(i)
                          ? 'w rejected'
                          : spanAt(i)
                            ? 'w muted'
                            : w !== data.chosen[i]
                              ? 'w diff'
                              : 'w';
                        return (
                          // biome-ignore lint/suspicious/noArrayIndexKey: words are positional
                          <span key={i} className={cls} title={c.rejected.includes(i) ? t('rejectedWord') : undefined}>
                            {w}{' '}
                          </span>
                        );
                      })}
                    </td>
                    <td>
                      <button
                        type="button"
                        title={t('useAllHint')}
                        onClick={() => save(() => api.applyCandidate(lineId, c.engine))}
                      >
                        {t('useAll')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
