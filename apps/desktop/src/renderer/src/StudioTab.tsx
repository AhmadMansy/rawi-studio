import { useEffect, useMemo, useState } from 'react';
import { NeedsModels, useAudioModels } from './AudioModels.tsx';
import { api, type Line, type Project } from './api.ts';
import { type Key, useI18n } from './i18n.ts';
import './studio.css';
import { cleanError, Field, Segmented, useLoad, useToast } from './ui.tsx';

/*
 * Studio: whole-project workflows beyond one line at a time.
 *  Translate → a paired project in another language (same keys, cues and sections).
 *  Dub → timed lines from a recording or a video (speech-to-text), then translate, voice and assemble.
 *  Book → an EPUB, Markdown or long text split into paragraph lines with chapters.
 *  Assemble → one file: a dub track at cue times (over the original), or an audiobook with chapters.
 *  Sounds → which provider makes this project's sound effects and music.
 */

const LANGS = ['ar', 'en', 'fr', 'es', 'de', 'tr', 'ur', 'fa', 'id', 'ms', 'hi', 'zh', 'ja', 'ko', 'pt', 'it', 'ru'];

export function StudioTab({ project, lines, reload }: { project: Project; lines: Line[]; reload: () => void }) {
  const { t } = useI18n();
  const stats = useMemo(
    () => ({
      cues: lines.filter((l) => l.startMs !== null).length,
      sections: new Set(lines.map((l) => l.section).filter(Boolean)).size,
      sfx: lines.filter((l) => l.kind === 'sfx').length,
      music: lines.filter((l) => l.kind === 'music').length,
      voiced: lines.filter((l) => l.status === 'generated' || l.status === 'approved').length,
    }),
    [lines],
  );
  return (
    <div className="studio-tab">
      <p className="muted small">
        {t('studioStats', {
          lines: lines.length,
          voiced: stats.voiced,
          cues: stats.cues,
          sections: stats.sections,
          sfx: stats.sfx,
          music: stats.music,
        })}
      </p>
      <div className="studio-grid">
        <Translate project={project} />
        <Dub project={project} reload={reload} />
        <Book project={project} reload={reload} />
        <SoundDesign project={project} reload={reload} />
      </div>
      <Assemble project={project} hasCues={stats.cues > 0} hasSections={stats.sections > 0} reload={reload} />
    </div>
  );
}

function useJob() {
  const [p, setP] = useState<{ done: number; total: number } | null>(null);
  const [id] = useState(() => `job-${Math.random().toString(36).slice(2)}`);
  useEffect(
    () =>
      window.rawi.onProgress((x) => {
        if (x.jobId === id) setP({ done: x.done, total: x.total });
      }),
    [id],
  );
  return { id, progress: p, reset: () => setP(null) };
}

/* ------------------------------------------------------------------- translate */

function Translate({ project }: { project: Project }) {
  const { t } = useI18n();
  const toast = useToast();
  const [engines] = useLoad(() => api.translationEngines(), []);
  const [engine, setEngine] = useState('claude');
  const [language, setLanguage] = useState(project.language === 'ar' ? 'en' : 'ar');
  const [context, setContext] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [busy, setBusy] = useState(false);
  const job = useJob();
  const e = engines?.find((x) => x.id === engine);

  const run = async () => {
    setBusy(true);
    job.reset();
    try {
      const r = await api.translateProject(job.id, project.id, {
        language,
        engine,
        context: context || undefined,
        onlyMissing,
      });
      toast(
        r.failed.length
          ? t('trDoneFailed', { n: r.translated, name: r.project.name, f: r.failed.length })
          : t('trDone', { n: r.translated, name: r.project.name }),
        r.failed.length ? 'error' : 'ok',
      );
    } catch (err) {
      toast(cleanError(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card studio-card">
      <h3>{t('trTitle')}</h3>
      <p className="small muted">{t('trHint')}</p>
      <div className="grid2">
        <Field label={t('trTo')}>
          <select value={language} onChange={(x) => setLanguage(x.target.value)}>
            {LANGS.filter((l) => l !== project.language).map((l) => (
              <option key={l} value={l}>
                {new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'language' }).of(l) ?? l}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('engine')}>
          <select value={engine} onChange={(x) => setEngine(x.target.value)}>
            {engines?.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
                {x.hasKey ? '' : ` — ${t('labNoKey')}`}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label={t('trContext')} hint={t('trContextHint')} wide>
        <input value={context} onChange={(x) => setContext(x.target.value)} />
      </Field>
      <label className="check">
        <input type="checkbox" checked={onlyMissing} onChange={(x) => setOnlyMissing(x.target.checked)} />
        {t('trOnlyMissing')}
      </label>
      <div className="row end">
        {busy && job.progress && <progress max={job.progress.total} value={job.progress.done} />}
        <button type="button" className="primary" disabled={busy || !e?.hasKey} onClick={run}>
          {busy ? t('trRunning') : t('trRun', { name: `${project.name} (${language})` })}
        </button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------- dub */

function Dub({ project, reload }: { project: Project; reload: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [engines, reloadEngines] = useLoad(() => api.sttEngines(), []);
  const [engine, setEngine] = useState('elevenlabs');
  const [file, setFile] = useState<string | null>(null);
  const [pause, setPause] = useState(700);
  const [speakers, setSpeakers] = useState(false);
  const [count, setCount] = useState(0);
  const [removeVoices, setRemoveVoices] = useState(false);
  const [busy, setBusy] = useState(false);
  const [jobId] = useState(() => `dub-${Math.random().toString(36).slice(2)}`);
  const [step, setStep] = useState<{ key: string; done: number } | null>(null);
  const { ready, reload: reloadModels } = useAudioModels();
  const e = engines?.find((x) => x.id === engine);
  const need = [...(speakers ? ['speaker', 'diarize'] : []), ...(removeVoices ? ['separate'] : [])];
  const missing = need.some((id) => !ready(id)) || Boolean(e?.local && !e.ready.length);

  useEffect(() => {
    if (engines?.some((x) => x.local && x.ready.length)) setEngine('local');
  }, [engines]);
  useEffect(
    () =>
      window.rawi.onProgress((p) => {
        if (p.jobId === jobId) setStep({ key: p.last.key, done: p.done });
      }),
    [jobId],
  );

  const run = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await api.transcribeToLines(jobId, project.id, file, {
        engine,
        pauseMs: pause,
        ...(speakers ? { speakers: count || true } : {}),
        removeVoices,
      });
      toast(t('dubDone', { n: r.lines, s: Math.round(r.seconds) }));
      reload();
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      setBusy(false);
      setStep(null);
    }
  };

  return (
    <section className="card studio-card">
      <h3>{t('dubTitle')}</h3>
      <ol className="steps small muted">
        <li>{t('dubStep1')}</li>
        <li>{t('dubStep2')}</li>
        <li>{t('dubStep3')}</li>
        <li>{t('dubStep4')}</li>
      </ol>
      <div className="row">
        <button type="button" onClick={async () => setFile((await api.pickFile('media'))[0] ?? null)}>
          {t('dubPick')}
        </button>
        <FileName path={file} empty={t('dubNoFile')} />
      </div>
      <div className="grid2">
        <Field label={t('engine')}>
          <select value={engine} onChange={(x) => setEngine(x.target.value)}>
            {engines?.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
                {x.hasKey ? '' : ` — ${t('labNoKey')}`}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('dubPause')} hint={t('dubPauseHint')}>
          <input
            type="number"
            min={200}
            max={3000}
            step={100}
            value={pause}
            onChange={(x) => setPause(Number(x.target.value))}
          />
        </Field>
      </div>
      <div className="row wrap">
        <label className="check">
          <input type="checkbox" checked={speakers} onChange={(x) => setSpeakers(x.target.checked)} />
          {t('dubSpeakers')}
        </label>
        {speakers && (
          <select
            className="narrow"
            aria-label={t('dubSpeakerCount')}
            value={count}
            onChange={(x) => setCount(Number(x.target.value))}
          >
            <option value={0}>{t('dubSpeakerAuto')}</option>
            {[2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        )}
      </div>
      <label className="check">
        <input type="checkbox" checked={removeVoices} onChange={(x) => setRemoveVoices(x.target.checked)} />
        {t('dubRemoveVoices')}
      </label>
      <NeedsModels
        ids={[...need, ...(e?.local && !e.ready.length ? ['whisper-small'] : [])]}
        why={t('needsModelFirst')}
        onReady={() => {
          reloadModels();
          reloadEngines();
        }}
      />
      {busy && step && (
        <p className="small muted">
          {t(`dubStep_${step.key}` as Key)} <bdi>{step.done}%</bdi>
        </p>
      )}
      <div className="row end">
        <span className="small muted grow">{t(e?.local ? 'dubFree' : 'dubPaid')}</span>
        <button type="button" className="primary" disabled={!file || busy || missing} onClick={run}>
          {busy ? t('dubRunning') : t('dubRun')}
        </button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------ book */

function Book({ project, reload }: { project: Project; reload: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  return (
    <section className="card studio-card">
      <h3>{t('bookTitle')}</h3>
      <p className="small muted">{t('bookHint')}</p>
      <div className="row end">
        <button
          type="button"
          className="primary"
          onClick={async () => {
            const [file] = await api.pickFile('book');
            if (!file) return;
            try {
              const r = await api.importBook(project.id, file);
              toast(t('bookDone', { n: r.added + r.updated, title: r.title || '' }));
              reload();
            } catch (e) {
              toast(cleanError(e), 'error');
            }
          }}
        >
          {t('bookPick')}
        </button>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- sound design */

function SoundDesign({ project, reload }: { project: Project; reload: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [caps] = useLoad(() => api.voiceLabProviders(), []);
  const set = async (kind: 'sfx' | 'music', provider: string) => {
    try {
      await api.updateProject(project.id, { [kind]: provider ? { provider, model: '' } : null });
      reload();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };
  return (
    <section className="card studio-card">
      <h3>{t('soundTitle')}</h3>
      <p className="small muted">{t('soundHint')}</p>
      <div className="grid2">
        {(['sfx', 'music'] as const).map((kind) => (
          <Field key={kind} label={kind === 'sfx' ? t('labSfx') : t('labMusic')}>
            <select value={project.settings[kind]?.provider ?? ''} onChange={(e) => set(kind, e.target.value)}>
              <option value="">{t('soundDefault')}</option>
              {caps
                ?.filter((c) => c[kind])
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
            </select>
          </Field>
        ))}
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------- assemble */

function Assemble({
  project,
  hasCues,
  hasSections,
  reload,
}: {
  project: Project;
  hasCues: boolean;
  hasSections: boolean;
  reload: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const saved = project.settings.assemble;
  const [mode, setMode] = useState<'sequence' | 'timeline'>(saved?.mode ?? (hasCues ? 'timeline' : 'sequence'));
  const [format, setFormat] = useState<'mp3' | 'm4a' | 'wav' | 'ogg'>(
    (saved?.format as 'mp3') ?? (hasSections ? 'm4a' : 'mp3'),
  );
  const [gap, setGap] = useState(saved?.gapMs ?? 350);
  const [sectionGap, setSectionGap] = useState(saved?.sectionGapMs ?? 1500);
  const [fit, setFit] = useState(saved?.fitToCue ?? true);
  const [maxTempo, setMaxTempo] = useState(saved?.maxTempo ?? 1.25);
  const [bed, setBed] = useState<string | null>(saved?.bedFile ?? null);
  const [bedGain, setBedGain] = useState(saved?.bedGainDb ?? -18);
  const [out, setOut] = useState<string | null>(saved?.out ?? null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.assembleProject>> | null>(null);
  const [video, setVideo] = useState<string | null>(null);
  const isVideo = Boolean(bed && /\.(mp4|mov|mkv|webm|m4v|avi)$/i.test(bed));

  const profile = () => ({
    mode,
    format,
    gapMs: gap,
    sectionGapMs: sectionGap,
    fitToCue: fit,
    maxTempo,
    bedFile: mode === 'timeline' ? (bed ?? undefined) : undefined,
    bedGainDb: bedGain,
    chapters: true,
    ...(out ? { out } : {}),
  });
  const run = async () => {
    setBusy(true);
    setResult(null);
    setVideo(null);
    try {
      await api.updateProject(project.id, { assemble: profile() });
      const r = await api.assembleProject(project.id, profile());
      setResult(r);
      if (isVideo && bed) setVideo(await api.muxVideo(bed, r.file));
      reload();
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h3>{t('asmTitle')}</h3>
      <Segmented
        label={t('asmTitle')}
        value={mode}
        onChange={setMode}
        options={[
          { value: 'sequence', label: t('asmSequence') },
          { value: 'timeline', label: t('asmTimeline') },
        ]}
      />
      <p className="small muted">{mode === 'sequence' ? t('asmSequenceHint') : t('asmTimelineHint')}</p>
      {mode === 'timeline' && !hasCues && <p className="warn small">{t('asmNoCues')}</p>}
      <div className="grid4 asm-grid">
        <Field label={t('format')}>
          <select value={format} onChange={(e) => setFormat(e.target.value as 'mp3')}>
            <option value="mp3">MP3</option>
            <option value="m4a">{t('asmM4a')}</option>
            <option value="wav">WAV</option>
            <option value="ogg">Ogg Opus</option>
          </select>
        </Field>
        {mode === 'sequence' ? (
          <>
            <Field label={t('asmGap')}>
              <input
                type="number"
                min={0}
                max={5000}
                step={50}
                value={gap}
                onChange={(e) => setGap(Number(e.target.value))}
              />
            </Field>
            <Field label={t('asmSectionGap')}>
              <input
                type="number"
                min={0}
                max={10000}
                step={100}
                value={sectionGap}
                onChange={(e) => setSectionGap(Number(e.target.value))}
              />
            </Field>
          </>
        ) : (
          <>
            <Field label={t('asmMaxTempo')} hint={t('asmMaxTempoHint')}>
              <input
                type="number"
                min={1}
                max={2}
                step={0.05}
                value={maxTempo}
                disabled={!fit}
                onChange={(e) => setMaxTempo(Number(e.target.value))}
              />
            </Field>
            <label className="check">
              <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} />
              {t('asmFit')}
            </label>
          </>
        )}
      </div>
      {mode === 'timeline' && (
        <div className="row">
          <button type="button" onClick={async () => setBed((await api.pickFile('media'))[0] ?? null)}>
            {t('asmBed')}
          </button>
          <FileName path={bed} empty={t('asmNoBed')} />
          {bed && (
            <>
              <Field label={t('asmBedGain')}>
                <input
                  type="number"
                  min={-60}
                  max={0}
                  value={bedGain}
                  onChange={(e) => setBedGain(Number(e.target.value))}
                />
              </Field>
              <button type="button" className="link danger" onClick={() => setBed(null)}>
                {t('remove')}
              </button>
            </>
          )}
        </div>
      )}
      <div className="row">
        <button
          type="button"
          onClick={async () =>
            setOut(await api.pickSaveFile(`${project.name}.${format === 'ogg' ? 'ogg' : format}`, format))
          }
        >
          {t('asmOut')}
        </button>
        <FileName path={out} empty={t('asmOutDefault')} full />
        <button type="button" className="primary" disabled={busy} onClick={run}>
          {busy ? t('asmRunning') : t('asmRun')}
        </button>
      </div>
      {result && (
        <div className="asm-result">
          <div className="row">
            <strong className="grow">{t('asmDone', { n: result.clips, d: formatMs(result.durationMs ?? 0) })}</strong>
            <button type="button" onClick={() => api.reveal(result.file)}>
              {t('reveal')}
            </button>
            {video && (
              <button type="button" onClick={() => api.reveal(video)}>
                {t('asmVideo')}
              </button>
            )}
          </div>
          {result.chapters.length > 1 && (
            <ol className="small chapters">
              {result.chapters.map((c) => (
                <li key={`${c.startMs}`}>
                  <bdi>{c.title}</bdi> <span className="muted mono">{formatMs(c.startMs)}</span>
                </li>
              ))}
            </ol>
          )}
          {result.warnings.length > 0 && (
            <details open>
              <summary className="warn-text">{t('asmWarnings', { n: result.warnings.length })}</summary>
              <ul className="small mono">
                {result.warnings.map((w) => (
                  <li key={w} dir="ltr">
                    {w}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {result.skipped.length > 0 && (
            <p className="small muted">
              {t('asmSkipped', {
                n: result.skipped.length,
                keys: result.skipped
                  .slice(0, 8)
                  .map((s) => s.key)
                  .join(', '),
              })}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** A picked file (Latin, monospace, left to right) or the placeholder in the UI language. */
function FileName({ path, empty, full }: { path: string | null; empty: string; full?: boolean }) {
  if (!path) return <span className="grow small muted">{empty}</span>;
  return (
    <bdi className="grow small mono ellipsis" dir="ltr" title={path}>
      {full ? path : path.split(/[\\/]/).pop()}
    </bdi>
  );
}

export function formatMs(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${h ? `${h}:` : ''}${pad(m)}:${pad(s % 60)}`;
}
