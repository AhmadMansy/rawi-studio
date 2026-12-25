import { useEffect, useRef, useState } from 'react';
import { NeedsModels } from './AudioModels.tsx';
import { api } from './api.ts';
import { useI18n } from './i18n.ts';
import { useRecorder } from './Recorder.tsx';
import './studio.css';
import { cleanError, Field, PageHeader, PlayButton, Segmented, useLoad, useToast } from './ui.tsx';

/*
 * Voice lab: make voices and sounds that do not exist yet.
 *  - Design a voice from a description (no recording), listen to the candidates, keep one.
 *  - Clone a voice from recordings of a person who agreed to it (files or the microphone).
 *  - Try sound effects and music from a prompt, then add them to a project as lines.
 * Every new voice goes into the voice library, ready to apply to a project.
 */

type Tab = 'design' | 'clone' | 'sound';

export function VoiceLabView() {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>('design');
  const [caps] = useLoad(() => api.voiceLabProviders(), []);
  const [providers] = useLoad(() => api.providers(), []);
  const keyed = (id: string) =>
    providers?.find((p) => p.id === id)?.hasKey || providers?.find((p) => p.id === id)?.needsKey === false;
  const of = (k: 'design' | 'clone' | 'sfx' | 'music') =>
    (caps ?? []).filter((c) => c[k]).map((c) => ({ ...c, ready: Boolean(keyed(c.id)) }));

  return (
    <div className="page voicelab">
      <PageHeader icon="lab" title={t('navVoiceLab')} subtitle={t('labIntro')} />
      <div className="lab-cards" role="tablist">
        {(
          [
            ['design', t('labDesign'), t('labDesignHint')],
            ['clone', t('labClone'), t('labCloneHint')],
            ['sound', t('labSound'), t('labSoundHint')],
          ] as const
        ).map(([k, title, hint]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className={`lab-card ${tab === k ? 'on' : ''}`}
            onClick={() => setTab(k)}
          >
            <span className="lab-card-title">{title}</span>
            <span className="small muted">{hint}</span>
          </button>
        ))}
      </div>
      {tab === 'design' && <Design providers={of('design')} />}
      {tab === 'clone' && <Clone providers={of('clone')} />}
      {tab === 'sound' && <Sound sfx={of('sfx')} music={of('music')} />}
    </div>
  );
}

type Cap = { id: string; label: string; ready: boolean };

function ProviderSelect({ list, value, onChange }: { list: Cap[]; value: string; onChange: (v: string) => void }) {
  const { t } = useI18n();
  useEffect(() => {
    if (!value && list.length) onChange((list.find((p) => p.ready) ?? (list[0] as Cap)).id);
  }, [list, value, onChange]);
  return (
    <Field label={t('provider')}>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {list.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
            {p.ready ? '' : ` — ${t('labNoKey')}`}
          </option>
        ))}
      </select>
    </Field>
  );
}

/* ---------------------------------------------------------------------- design */

const DESIGN_IDEAS = ['labIdea1', 'labIdea2', 'labIdea3', 'labIdea4'] as const;

function Design({ providers }: { providers: Cap[] }) {
  const { t } = useI18n();
  const toast = useToast();
  const [provider, setProvider] = useState('');
  const [description, setDescription] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [previews, setPreviews] = useState<{ previewId: string; url: string }[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [name, setName] = useState('');

  const design = async () => {
    setBusy(true);
    setPreviews([]);
    setChosen(null);
    try {
      const r = await api.designVoice(provider, { description, text: text || undefined });
      setPreviews(r);
      setChosen(r[0]?.previewId ?? null);
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!chosen) return;
    try {
      await api.saveDesignedVoice(provider, { previewId: chosen, name: name.trim(), description });
      toast(t('labSaved', { name }));
      setName('');
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  if (!providers.length) return <p className="empty">{t('labNoProviders')}</p>;
  return (
    <section className="card">
      <div className="grid2">
        <ProviderSelect list={providers} value={provider} onChange={setProvider} />
        <Field label={t('labPreviewText')} hint={t('labPreviewTextHint')}>
          <input value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
      </div>
      <Field label={t('labDescribe')} hint={t('labDescribeHint')} wide>
        <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="chips">
        {DESIGN_IDEAS.map((k) => (
          <button key={k} type="button" className="chip" onClick={() => setDescription(t(k))}>
            {t(k)}
          </button>
        ))}
      </div>
      <div className="row end">
        <span className="small muted grow">{t('labPaid')}</span>
        <button type="button" className="primary" disabled={busy || description.trim().length < 10} onClick={design}>
          {busy ? t('labDesigning') : t('labDesignBtn')}
        </button>
      </div>
      {previews.length > 0 && (
        <>
          <h4>{t('labCandidates')}</h4>
          <ul className="candidates">
            {previews.map((p, i) => (
              <li key={p.previewId}>
                <label className={`candidate ${chosen === p.previewId ? 'on' : ''}`}>
                  <input
                    type="radio"
                    name="candidate"
                    checked={chosen === p.previewId}
                    onChange={() => setChosen(p.previewId)}
                  />
                  <PlayButton url={p.url} label={t('play')} />
                  <span>{t('labCandidate', { n: i + 1 })}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="row">
            <input
              className="grow"
              placeholder={t('labVoiceName')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button type="button" className="primary" disabled={!chosen || !name.trim()} onClick={save}>
              {t('labKeep')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/* ----------------------------------------------------------------------- clone */

type Sample = { id: string; label: string; file?: string; blob?: Blob; url: string };

function Clone({ providers }: { providers: Cap[] }) {
  const { t } = useI18n();
  const toast = useToast();
  const [provider, setProvider] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [language, setLanguage] = useState('ar');
  const [samples, setSamples] = useState<Sample[]>([]);
  const [denoise, setDenoise] = useState(true);
  const [cleanFirst, setCleanFirst] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [consent, setConsent] = useState(false);
  const [consentBy, setConsentBy] = useState('');
  const [busy, setBusy] = useState(false);
  const rec = useRecorder(180);
  const pending = useRef<Promise<Blob> | null>(null);

  const pick = async () => {
    const files = await api.pickFile('audio', true);
    setSamples((s) => [
      ...s,
      ...files.map((f) => ({ id: f, label: f.split(/[\\/]/).pop() as string, file: f, url: `file://${f}` })),
    ]);
  };
  const record = async () => {
    if (rec.state === 'recording') {
      rec.stop();
      const blob = await pending.current;
      rec.setState('idle');
      if (blob && blob.size > 2000)
        setSamples((s) => [
          ...s,
          {
            id: `rec-${Date.now()}`,
            label: t('labRecording', { n: s.length + 1 }),
            blob,
            url: URL.createObjectURL(blob),
          },
        ]);
      return;
    }
    try {
      pending.current = (await rec.start()).done;
    } catch (e) {
      toast(`${t('recNoMic')} ${cleanError(e)}`, 'error');
    }
  };
  const clone = async () => {
    setBusy(true);
    try {
      const files = await Promise.all(
        samples.map(async (s) =>
          s.file
            ? s.file
            : { data: new Uint8Array(await (s.blob as Blob).arrayBuffer()), name: `${s.id}.webm`, mime: 'audio/webm' },
        ),
      );
      await api.cloneVoice(provider, {
        name: name.trim(),
        description,
        language,
        files,
        removeNoise: denoise,
        cleanFirst,
        transcript: transcript.trim() || undefined,
        consent,
        consentBy: consentBy.trim() || undefined,
      });
      toast(t('labSaved', { name }));
      setSamples([]);
      setName('');
      setTranscript('');
      setConsent(false);
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!providers.length) return <p className="empty">{t('labNoProviders')}</p>;
  return (
    <section className="card">
      <div className="grid3">
        <ProviderSelect list={providers} value={provider} onChange={setProvider} />
        <Field label={t('labVoiceName')}>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('language')}>
          <input value={language} onChange={(e) => setLanguage(e.target.value)} dir="ltr" />
        </Field>
      </div>
      <Field label={t('labCloneAbout')} wide>
        <input value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <h4>{t('labSamples')}</h4>
      <p className="small muted">{t('labSamplesHint')}</p>
      <ul className="samples">
        {samples.map((s) => (
          <li key={s.id} className="row">
            {s.blob ? <PlayButton url={s.url} label={t('play')} /> : <span className="sample-file" aria-hidden />}
            <bdi className="grow">{s.label}</bdi>
            <button
              type="button"
              className="link danger"
              onClick={() => setSamples((x) => x.filter((y) => y.id !== s.id))}
            >
              {t('remove')}
            </button>
          </li>
        ))}
      </ul>
      <div className="row">
        <button type="button" onClick={pick}>
          {t('labAddFiles')}
        </button>
        <button type="button" className={`rec-btn ${rec.state === 'recording' ? 'recording' : ''}`} onClick={record}>
          <span className="rec-dot" aria-hidden />
          {rec.state === 'recording' ? `${t('recStop')} · ${rec.elapsed.toFixed(0)}s` : t('labRecordSample')}
        </button>
        {rec.state === 'recording' && (
          <span className="rec-meter wide" aria-hidden>
            <span style={{ inlineSize: `${Math.min(100, Math.round(rec.level * 140))}%` }} />
          </span>
        )}
      </div>
      <details className="small muted">
        <summary>{t('labReadThis')}</summary>
        <p className="arabic-line">{t('labReadText')}</p>
        <button type="button" className="link" onClick={() => setTranscript(t('labReadText'))}>
          {t('labUseReadText')}
        </button>
      </details>
      <Field label={t('labTranscript')} wide>
        <textarea rows={2} value={transcript} onChange={(e) => setTranscript(e.target.value)} dir="auto" />
      </Field>
      <label className="check">
        <input type="checkbox" checked={denoise} onChange={(e) => setDenoise(e.target.checked)} />
        {t('labDenoise')}
      </label>
      <label className="check">
        <input type="checkbox" checked={cleanFirst} onChange={(e) => setCleanFirst(e.target.checked)} />
        {t('labCleanFirst')}
      </label>
      {cleanFirst && <NeedsModels ids={['denoise']} why={t('needsModelFirst')} onReady={() => {}} />}
      <div className="consent">
        <label className="check">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>{t('labConsent')}</span>
        </label>
        <Field label={t('labConsentBy')}>
          <input value={consentBy} onChange={(e) => setConsentBy(e.target.value)} />
        </Field>
      </div>
      <div className="row end">
        <button
          type="button"
          className="primary"
          disabled={busy || !consent || !name.trim() || !samples.length}
          onClick={clone}
        >
          {busy ? t('labCloning') : t('labCloneBtn')}
        </button>
      </div>
    </section>
  );
}

/* --------------------------------------------------------------- sounds, music */

function Sound({ sfx, music }: { sfx: Cap[]; music: Cap[] }) {
  const { t } = useI18n();
  const toast = useToast();
  const [kind, setKind] = useState<'sfx' | 'music'>('sfx');
  const list = kind === 'sfx' ? sfx : music;
  const [provider, setProvider] = useState('');
  const [prompt, setPrompt] = useState('');
  const [seconds, setSeconds] = useState(kind === 'sfx' ? 3 : 20);
  const [loop, setLoop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [projects] = useLoad(() => api.listProjects(), []);
  const [target, setTarget] = useState('');
  const [key, setKey] = useState('');

  useEffect(() => {
    setProvider('');
    setSeconds(kind === 'sfx' ? 3 : 20);
    setUrl(null);
  }, [kind]);

  const voicing = () => ({
    provider,
    model: '',
    voice: '',
    settings: { durationSeconds: seconds, ...(kind === 'sfx' && loop ? { loop } : {}) },
  });
  const make = async () => {
    setBusy(true);
    try {
      setUrl(await api.previewSound(kind, voicing(), prompt));
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const addToProject = async () => {
    try {
      const k =
        key.trim() ||
        `${kind}.${prompt
          .trim()
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, '_')
          .slice(0, 32)}`;
      await api.upsertLines(target, [
        { key: k, text: prompt.trim(), kind, voiceOverride: { provider, settings: voicing().settings } },
      ]);
      toast(t('labAddedLine', { key: k }));
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  return (
    <section className="card">
      <Segmented
        label={t('labSound')}
        value={kind}
        onChange={setKind}
        options={[
          { value: 'sfx', label: t('labSfx') },
          { value: 'music', label: t('labMusic') },
        ]}
      />
      {!list.length ? (
        <p className="empty">{t('labNoProviders')}</p>
      ) : (
        <>
          <div className="grid3">
            <ProviderSelect list={list} value={provider} onChange={setProvider} />
            <Field label={t('labSeconds')}>
              <input
                type="number"
                min={kind === 'sfx' ? 0.5 : 3}
                max={kind === 'sfx' ? 30 : 600}
                step={0.5}
                value={seconds}
                onChange={(e) => setSeconds(Number(e.target.value))}
              />
            </Field>
            {kind === 'sfx' && (
              <label className="check">
                <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
                {t('labLoop')}
              </label>
            )}
          </div>
          <Field label={kind === 'sfx' ? t('labSfxPrompt') : t('labMusicPrompt')} wide>
            <textarea rows={2} value={prompt} dir="auto" onChange={(e) => setPrompt(e.target.value)} />
          </Field>
          <div className="chips">
            {(kind === 'sfx'
              ? (['labSfx1', 'labSfx2', 'labSfx3', 'labSfx4'] as const)
              : (['labMusic1', 'labMusic2', 'labMusic3'] as const)
            ).map((k) => (
              <button key={k} type="button" className="chip" onClick={() => setPrompt(t(k))}>
                {t(k)}
              </button>
            ))}
          </div>
          <div className="row end">
            {url && <PlayButton url={url} label={t('play')} />}
            <span className="grow" />
            <button type="button" className="primary" disabled={busy || !prompt.trim() || !provider} onClick={make}>
              {busy ? t('labMaking') : t('labMake')}
            </button>
          </div>
          {url && (
            <div className="row">
              <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label={t('labToProject')}>
                <option value="">{t('labToProject')}</option>
                {projects?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <input dir="ltr" placeholder={t('labKeyOptional')} value={key} onChange={(e) => setKey(e.target.value)} />
              <button type="button" disabled={!target} onClick={addToProject}>
                {t('labAddLine')}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
