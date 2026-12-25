import { type ReactNode, useEffect, useState } from 'react';
import { api } from './api.ts';
import { Icon } from './Icons.tsx';
import { DICT, type Key, useI18n } from './i18n.ts';
import { cleanError, Modal, ProgressBar, useLoad, useToast } from './ui.tsx';

export type AudioModel = Awaited<ReturnType<typeof api.audioModels>>[number];

/** What the models are for, in the order a project needs them. */
const GROUPS: { label: Key; ids: string[] }[] = [
  { label: 'modelsListen', ids: ['whisper-small', 'whisper-turbo', 'whisper-dialect', 'whisper-quran'] },
  { label: 'modelsCheck', ids: ['speaker', 'naturalness', 'vad'] },
  { label: 'modelsClean', ids: ['denoise', 'separate', 'diarize'] },
  { label: 'modelsSounds', ids: ['sfx', 'sfx-lite', 'music', 'sound-search'] },
  { label: 'modelsOther', ids: ['text-search', 'watermark'] },
];

const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

/** The models on this computer, kept up to date while one is being downloaded. */
export function useAudioModels() {
  const [models, reload] = useLoad(() => api.audioModels(), []);
  return {
    models,
    reload,
    ready: (id: string) => Boolean(models?.find((m) => m.id === id)?.ready),
  };
}

/** One model: what it does, its licence and size, and getting or removing it. */
export function ModelRow({ model, onChanged }: { model: AudioModel; onChanged: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [progress, setProgress] = useState<number | null>(model.progress ?? null);
  const [asking, setAsking] = useState(false);
  const title = t(`model_${model.id}` as Key);

  useEffect(
    () =>
      window.rawi.onProgress((p) => {
        if (p.jobId === `model:${model.id}`) setProgress(p.done >= p.total ? null : p.done / p.total);
      }),
    [model.id],
  );

  const download = async () => {
    setProgress(0);
    try {
      await api.downloadAudioModel(model.id);
      toast(t('modelReadyToast', { name: title }));
    } catch (e) {
      const m = cleanError(e);
      if (!/abort|cancel/i.test(m)) toast(m, 'error');
    } finally {
      setProgress(null);
      onChanged();
    }
  };
  const start = () => (model.terms && !model.accepted ? setAsking(true) : download());
  const remove = async () => {
    if (!confirm(t('modelRemoveConfirm', { name: title, size: size(model.bytes) }))) return;
    try {
      await api.removeAudioModel(model.id);
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    onChanged();
  };

  return (
    <div className="setting-row">
      <div className="grow">
        <div className="strong">
          {title}
          {model.ready && <span className="badge ok">{t('modelReady')}</span>}
        </div>
        <div className="small muted">{t(`modelAbout_${model.id}` as Key)}</div>
        <div className="small muted">
          <button type="button" className="link" onClick={() => api.openUrl(model.source)}>
            <bdi>{model.label}</bdi>
          </button>{' '}
          · <bdi>{model.license}</bdi> · <bdi>{size(model.bytes)}</bdi>
          {model.credit && (
            <>
              {' '}
              · <bdi>{model.credit}</bdi>
            </>
          )}
        </div>
        {progress !== null && <ProgressBar value={Math.round(progress * 100)} max={100} label={title} size="sm" />}
      </div>
      {progress !== null ? (
        <button type="button" onClick={() => api.cancelAudioModel(model.id)}>
          {t('stop')} <bdi>{Math.round(progress * 100)}%</bdi>
        </button>
      ) : model.ready ? (
        <button
          type="button"
          className="icon-btn ghost danger"
          onClick={remove}
          aria-label={`${t('remove')}: ${title}`}
          title={t('remove')}
        >
          <Icon name="trash" size={15} />
        </button>
      ) : (
        <button type="button" onClick={start} aria-label={`${t('modelGet')}: ${title}`}>
          {t('modelGet')}
        </button>
      )}
      {asking && (
        <Terms
          model={model}
          title={title}
          onClose={() => setAsking(false)}
          onAccept={async () => {
            setAsking(false);
            await api.acceptModelTerms(model.id);
            download();
          }}
        />
      )}
    </div>
  );
}

function Terms({
  model,
  title,
  onClose,
  onAccept,
}: {
  model: AudioModel;
  title: string;
  onClose: () => void;
  onAccept: () => void;
}) {
  const { t } = useI18n();
  const [ok, setOk] = useState(false);
  const text = (i: number, fallback: string) => {
    const k = `terms_${model.terms?.id}_${i + 1}`;
    return k in DICT.en ? t(k as Key) : fallback;
  };
  return (
    <Modal title={t('termsTitle', { name: title })} icon="info" onClose={onClose}>
      <p>{t('termsIntro', { license: model.license })}</p>
      <ul>
        {model.terms?.points.map((p, i) => (
          <li key={p}>{text(i, p)}</li>
        ))}
      </ul>
      <p className="row wrap">
        {model.terms?.links.map((l) => (
          <button key={l.url} type="button" className="link" onClick={() => api.openUrl(l.url)}>
            <bdi>{l.label}</bdi> <Icon name="external" size={13} />
          </button>
        ))}
      </p>
      <label className="check">
        <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
        {t('termsAccept')}
      </label>
      <div className="row end">
        <button type="button" onClick={onClose}>
          {t('cancel')}
        </button>
        <button type="button" className="primary" disabled={!ok} onClick={onAccept}>
          {t('termsDownload', { size: size(model.bytes) })}
        </button>
      </div>
    </Modal>
  );
}

/** Settings → Models on this computer. */
export function AudioModelsSection({ head }: { head: ReactNode }) {
  const { t } = useI18n();
  const { models, reload } = useAudioModels();
  if (!models) return null;
  return (
    <section className="card" id="audio-models">
      {head}
      {GROUPS.map((g) => (
        <div key={g.label}>
          <h4>{t(g.label)}</h4>
          <div className="settings-rows">
            {g.ids.flatMap((id) => {
              const m = models.find((x) => x.id === id);
              return m ? [<ModelRow key={id} model={m} onChanged={reload} />] : [];
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

/** Where a feature needs a model that is not here yet: say so and offer it on the spot. */
export function NeedsModels({ ids, why, onReady }: { ids: string[]; why: string; onReady: () => void }) {
  const { models, reload } = useAudioModels();
  const missing = models?.filter((m) => ids.includes(m.id) && !m.ready) ?? [];
  if (!missing.length) return null;
  return (
    <div className="needs-models">
      <p className="small muted">{why}</p>
      {missing.map((m) => (
        <ModelRow
          key={m.id}
          model={m}
          onChanged={() => {
            reload();
            onReady();
          }}
        />
      ))}
    </div>
  );
}
