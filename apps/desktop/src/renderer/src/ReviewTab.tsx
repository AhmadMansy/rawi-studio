import { words } from '@rawi/core/arabic';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type Project, type QaFlag, takeUrl, type WordTiming } from './api.ts';
import { Icon } from './Icons.tsx';
import { type Key, useI18n } from './i18n.ts';
import { SpliceWords } from './SpliceWords.tsx';
import { Recitation } from './TakeTools.tsx';
import { cleanError, Field, useLoad, useToast } from './ui.tsx';

type Item = Awaited<ReturnType<typeof api.reviewQueue>>[number];
type Filter = 'all' | 'flagged' | 'unchecked';

export function ReviewTab({ project, reload }: { project: Project; reload: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>('all');
  const [queue, reloadQueue] = useLoad(() => api.reviewQueue(project.id, filter), [project.id, filter]);
  const [engines] = useLoad(() => api.sttEngines(), []);
  const [engineId, setEngineId] = useState('elevenlabs');
  const [model, setModel] = useState('');
  const [job, setJob] = useState<{ id: string; done: number; total: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [auto, setAuto] = useState(false);
  const [approving, setApproving] = useState(false);
  const engine = engines?.find((e) => e.id === engineId);

  // Free on this computer first, when its model is here.
  useEffect(() => {
    if (engines?.some((e) => e.local && e.ready.length)) setEngineId('local');
  }, [engines]);
  useEffect(() => {
    if (!engine) return;
    const usable = engine.ready.includes(engine.defaultModel) ? engine.defaultModel : engine.ready[0];
    setModel((m) => (engine.models.some((x) => x.id === m) ? m : (usable ?? engine.defaultModel)));
  }, [engine]);
  useEffect(() => {
    if (queue && !queue.some((x) => x.lineId === selected)) setSelected(queue[0]?.lineId ?? null);
  }, [queue, selected]);
  const jobId = job?.id;
  useEffect(() => {
    if (!jobId) return;
    return window.rawi.onProgress((p) => {
      if (p.jobId === jobId) setJob((j) => (j ? { ...j, done: p.done, total: p.total } : j));
    });
  }, [jobId]);

  const refresh = () => {
    reloadQueue();
    reload();
  };
  const check = async (withStt: boolean) => {
    if (withStt && engine && !engine.hasKey) return toast(t('needsKey', { name: engine.label }), 'error');
    const id = `check:${Date.now()}`;
    setJob({ id, done: 0, total: queue?.length ?? 0 });
    try {
      const r = await api.checkTakes(id, project.id, withStt ? { stt: { engine: engineId, model } } : {});
      const failed = r.filter((x) => x.error);
      toast(t('checkDone', { n: r.length, flagged: r.filter((x) => x.flags.length).length }));
      if (failed.length) toast(`${failed[0]?.key}: ${failed[0]?.error}`, 'error');
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setJob(null);
    refresh();
  };

  const idx = queue?.findIndex((x) => x.lineId === selected) ?? -1;
  const item = idx >= 0 ? queue?.[idx] : undefined;
  const move = useCallback(
    (d: number) => {
      if (!queue?.length) return;
      const next = queue[Math.min(queue.length - 1, Math.max(0, idx + d))];
      if (next) setSelected(next.lineId);
    },
    [queue, idx],
  );
  const clean = (queue ?? []).filter((x) => x.checked && !x.flags.length && x.status !== 'approved');
  const approveClean = async () => {
    if (!confirm(t('approveCleanConfirm', { n: clean.length }))) return;
    setApproving(true);
    try {
      for (const x of clean) await api.approveTake(x.take.id);
      toast(t('approveCleanDone', { n: clean.length }));
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setApproving(false);
    refresh();
  };
  const pickBest = async () => {
    if (!confirm(t('bestTakesConfirm'))) return;
    const id = `check:${Date.now()}`;
    setJob({ id, done: 0, total: 0 });
    try {
      // Hearing every take back only when that is free.
      const free = engine?.local && engine.ready.includes(model);
      await api.checkTakes(id, project.id, { which: 'all', ...(free ? { stt: { engine: engineId, model } } : {}) });
      const r = await api.rankTakes(project.id, { approve: true });
      toast(t('bestTakesDone', { n: r.filter((x) => x.approved).length }));
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setJob(null);
    refresh();
  };
  const heardSeconds = (queue ?? []).reduce((a, x) => a + (x.take.durationMs ?? 0) / 1000, 0);

  return (
    <div className="tab-body">
      <section className="card">
        <p className="muted">{t('reviewHint')}</p>
        <div className="grid4">
          <Field label={t('sttEngine')}>
            <select value={engineId} onChange={(e) => setEngineId(e.target.value)}>
              {engines?.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                  {e.hasKey ? '' : ` (${t('keyMissing')})`}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('model')}>
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              {engine?.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                  {engine.ready.includes(m.id) ? '' : ` (${t('sttLocalMissing')})`}
                  {m.note ? ` · ${m.note}` : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('show')}>
            <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
              <option value="all">{t('reviewAll')}</option>
              <option value="flagged">{t('reviewFlagged')}</option>
              <option value="unchecked">{t('reviewUnchecked')}</option>
            </select>
          </Field>
        </div>
        <div className="row wrap">
          <label className="check" title={t('autoListenHint')}>
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            {t('autoListen')}
          </label>
          <span className="grow" />
          <button type="button" disabled={!clean.length || approving || Boolean(job)} onClick={approveClean}>
            {t('approveClean', { n: clean.length })}
          </button>
          <button type="button" disabled={!queue?.length || Boolean(job)} onClick={pickBest}>
            {t('bestTakes')}
          </button>
          {job ? (
            <progress value={job.done} max={job.total || 1} />
          ) : (
            <>
              <button type="button" disabled={!queue?.length} onClick={() => check(false)}>
                {t('checkAudio')}
              </button>
              <button type="button" className="primary" disabled={!queue?.length} onClick={() => check(true)}>
                {t('hearBack', { n: queue?.length ?? 0, s: Math.round(heardSeconds) })}
              </button>
            </>
          )}
        </div>
        <p className="small muted">{t('hearBackHint')}</p>
      </section>

      {!queue?.length ? (
        <p className="empty">{t('reviewEmpty')}</p>
      ) : (
        <div className="tashkeel-layout">
          <ul className="tashkeel-lines" aria-label={t('tabReview')}>
            {queue.map((x) => (
              <li key={x.lineId}>
                <button
                  type="button"
                  className={selected === x.lineId ? 'on' : ''}
                  aria-current={selected === x.lineId}
                  onClick={() => setSelected(x.lineId)}
                >
                  <span className="row">
                    <span className="mono small muted grow" dir="ltr">
                      {x.key}
                    </span>
                    {x.flags.length ? (
                      <span className="chip small failed on">{x.flags.length}</span>
                    ) : (
                      <span className="small muted">{x.checked ? <Icon name="check" size={14} /> : '·'}</span>
                    )}
                  </span>
                  <span className="arabic-line" dir="auto">
                    {x.tashkeel || x.text}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {item && (
            <ReviewItem
              key={item.take.id}
              item={item}
              project={project}
              onMove={move}
              onChanged={refresh}
              auto={auto}
              last={idx === queue.length - 1}
              position={`${idx + 1} / ${queue.length}`}
            />
          )}
        </div>
      )}
    </div>
  );
}

function ReviewItem({
  item,
  project,
  onMove,
  onChanged,
  position,
  auto,
  last,
}: {
  item: Item;
  project: Project;
  onMove: (d: number) => void;
  onChanged: () => void;
  auto: boolean;
  last: boolean;
  position: string;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const player = useRef<{ toggle: () => void } | null>(null);
  const qa = item.take.qa;
  const heard = qa?.stt;
  const spoken = words(item.take.textUsed);
  const missing = new Set(heard?.missing ?? []);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      if (done) toast(done);
      onChanged();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setBusy(false);
  };
  const approve = () => act(() => api.approveTake(item.take.id), t('takeApproved')).then(() => onMove(1));
  const regenerate = () =>
    act(() => api.generate(`regen:${Date.now()}`, project.id, { keys: [item.key], force: true }), t('regenerated'));
  const remove = () => act(() => api.deleteTake(item.take.id));

  // Keyboard: Space play, A approve, R regenerate, J/K or arrows next/previous.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === ' ') {
        e.preventDefault();
        player.current?.toggle();
      } else if (k === 'a') approve();
      else if (k === 'r') regenerate();
      else if (k === 'j' || k === 'arrowdown') onMove(1);
      else if (k === 'k' || k === 'arrowup') onMove(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <section className="card review-item">
      <div className="row">
        <strong className="mono grow" dir="ltr">
          {item.key}
        </strong>
        <span className="muted small">
          {[item.take.provider, item.take.voice, position].filter(Boolean).join(' · ')}
        </span>
      </div>
      <p className="arabic-big review-text" dir="auto">
        {spoken.map((w, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: words repeat; position is the identity
          <span key={i} className={missing.has(i) ? 'missed' : ''} title={missing.has(i) ? t('notHeard') : undefined}>
            {w}{' '}
          </span>
        ))}
      </p>
      {heard && (
        <p className="small">
          <span className="muted">
            {t('heard')} ({heard.engine}/{heard.model}, {Math.round(heard.score * 100)}%):
          </span>{' '}
          <span dir="auto">{heard.text || '—'}</span>
        </p>
      )}
      <Waveform
        ref={player}
        takeId={item.take.id}
        timings={item.take.timings}
        autoPlay={auto}
        onEnded={auto && !last ? () => setTimeout(() => onMove(1), 600) : undefined}
      />
      {item.take.qa?.timingsFrom && (
        <p className="small muted">{t('timingsFrom', { from: item.take.qa.timingsFrom })}</p>
      )}
      <details className="splice-box">
        <summary>
          <Icon name="scissors" size={14} /> {t('spliceTitle')}
        </summary>
        <SpliceWords lineId={item.lineId} take={item.take} onDone={onChanged} />
      </details>
      <div className="row wrap">
        {item.flags.length ? (
          item.flags.map((f) => (
            <span key={f} className="chip failed on" title={t(`flagHint_${f}` as Key, flagValues(item, f))}>
              {t(`flag_${f}` as Key)}
            </span>
          ))
        ) : (
          <span className="muted small">{item.checked ? t('noFlags') : t('notChecked')}</span>
        )}
      </div>
      {qa?.audio && (
        <p className="small muted" dir="ltr">
          {(qa.audio.durationMs / 1000).toFixed(1)} s · peak {qa.audio.peakDb} dBFS · speech {qa.audio.speechDb} dBFS ·
          lead {qa.audio.leadMs} ms · tail {qa.audio.tailMs} ms · pause {qa.audio.longestPauseMs} ms ·{' '}
          {qa.audio.lettersPerSecond} letters/s
        </p>
      )}
      {(qa?.natural !== undefined || qa?.voiceLikeness !== undefined) && (
        <p className="small muted">
          {[
            qa.natural !== undefined ? t('natural', { v: qa.natural.toFixed(1) }) : '',
            qa.voiceLikeness !== undefined ? t('likeness', { v: Math.round(qa.voiceLikeness * 100) }) : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      {qa?.recitation && <Recitation doubts={qa.recitation.doubts} />}
      <div className="row wrap review-actions">
        <button type="button" onClick={() => onMove(-1)} title="K">
          {t('previous')}
        </button>
        <button type="button" onClick={() => onMove(1)} title="J">
          {t('next')}
        </button>
        <span className="grow" />
        <button type="button" className="danger" disabled={busy} onClick={remove}>
          {t('deleteTake')}
        </button>
        <button type="button" disabled={busy} onClick={regenerate} title="R">
          {t('regenerate')}
        </button>
        <button type="button" className="primary" disabled={busy} onClick={approve} title="A">
          {t('approve')}
        </button>
      </div>
      <p className="small muted">{t('reviewKeys')}</p>
    </section>
  );
}

function flagValues(item: Item, f: QaFlag): Record<string, string | number> {
  if (f === 'otherVoice') return { v: Math.round((item.take.qa?.voiceLikeness ?? 0) * 100) };
  if (f === 'recitation') return { v: item.take.qa?.recitation?.doubts.length ?? 0 };
  const a = item.take.qa?.audio;
  if (!a) return {};
  const v: Partial<Record<QaFlag, number>> = {
    leadingSilence: a.leadMs,
    trailingSilence: a.tailMs,
    longPause: a.longestPauseMs,
    quiet: a.speechDb,
    clipping: a.clippedSamples,
    tooFast: a.lettersPerSecond,
    tooSlow: a.lettersPerSecond,
    mismatch: Math.round((item.take.qa?.stt?.score ?? 0) * 100),
  };
  return { v: v[f] ?? '' };
}

/** Peaks of the take with word marks and a playhead; click to seek. Time runs left to right. */
function Waveform({
  takeId,
  timings,
  ref,
  autoPlay,
  onEnded,
}: {
  takeId: string;
  timings: WordTiming[] | null;
  autoPlay?: boolean;
  onEnded?: () => void;
  ref: RefObject<{ toggle: () => void } | null>;
}) {
  const { t } = useI18n();
  const [wave] = useLoad(() => api.waveform(takeId, 600), [takeId]);
  const audio = useMemo(() => new Audio(takeUrl(takeId)), [takeId]);
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const dur = (wave?.durationMs ?? 0) / 1000;
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  // biome-ignore lint/correctness/useExhaustiveDependencies: play once per take, not when the toggle flips
  useEffect(() => {
    const done = () => endedRef.current?.();
    audio.addEventListener('ended', done);
    if (autoPlay) audio.play().catch(() => {});
    return () => audio.removeEventListener('ended', done);
  }, [audio]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      setPos(audio.currentTime);
      raf = requestAnimationFrame(tick);
    };
    const on = () => {
      setPlaying(true);
      raf = requestAnimationFrame(tick);
    };
    const off = () => {
      setPlaying(false);
      cancelAnimationFrame(raf);
      setPos(audio.currentTime);
    };
    audio.addEventListener('play', on);
    audio.addEventListener('pause', off);
    audio.addEventListener('ended', off);
    return () => {
      audio.pause();
      cancelAnimationFrame(raf);
      audio.removeEventListener('play', on);
      audio.removeEventListener('pause', off);
      audio.removeEventListener('ended', off);
    };
  }, [audio]);

  const toggle = useCallback(() => {
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }, [audio]);
  useEffect(() => {
    ref.current = { toggle };
  }, [ref, toggle]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !wave) return;
    const w = c.clientWidth * devicePixelRatio;
    const h = c.clientHeight * devicePixelRatio;
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    if (!g) return;
    const css = getComputedStyle(c);
    g.clearRect(0, 0, w, h);
    const bar = w / wave.peaks.length;
    const played = dur ? pos / dur : 0;
    wave.peaks.forEach((p, i) => {
      g.fillStyle = i / wave.peaks.length < played ? css.getPropertyValue('--accent') : css.getPropertyValue('--muted');
      const bh = Math.max(1, p * h * 0.95);
      g.fillRect(i * bar, (h - bh) / 2, Math.max(1, bar - 0.5), bh);
    });
  }, [wave, pos, dur]);

  return (
    <div className="waveform" dir="ltr">
      <button type="button" className="icon-btn" onClick={toggle} aria-label={playing ? t('pause') : t('play')}>
        <Icon name={playing ? 'stop' : 'play'} size={14} />
      </button>
      <div className="wave-area">
        <canvas
          ref={canvas}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            audio.currentTime = ((e.clientX - r.left) / r.width) * dur;
            setPos(audio.currentTime);
          }}
        />
        {dur > 0 &&
          timings?.map((w, i) => (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: words repeat; position is the identity
              key={i}
              type="button"
              className={`wave-word ${pos >= w.start && pos < w.end ? 'on' : ''}`}
              // A timeline runs left to right in every language, so these are physical on purpose.
              style={{
                left: `${(w.start / dur) * 100}%`,
                width: `${((w.end - w.start) / dur) * 100}%`,
              }}
              onClick={() => {
                audio.currentTime = w.start;
                audio.play().catch(() => {});
              }}
              dir="auto"
            >
              {w.word}
            </button>
          ))}
      </div>
      <span className="mono small muted">
        {pos.toFixed(1)} / {dur.toFixed(1)} s
      </span>
    </div>
  );
}
