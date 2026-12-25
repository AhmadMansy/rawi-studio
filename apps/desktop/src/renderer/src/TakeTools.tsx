import { useState } from 'react';
import { NeedsModels, useAudioModels } from './AudioModels.tsx';
import { api, type Take } from './api.ts';
import { Icon } from './Icons.tsx';
import { type Key, useI18n } from './i18n.ts';
import { cleanError, Field, Modal, useLoad, useToast } from './ui.tsx';

/**
 * What the models on this computer can do with a take: remove noise, change the voice, guess the dialect,
 * compare a recitation. Changes make a new take, so the original is never lost.
 */
export function TakeTools({
  take,
  arabic,
  quran,
  onChanged,
}: {
  take: Take;
  arabic: boolean;
  quran: boolean;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const { ready, reload } = useAudioModels();
  const [busy, setBusy] = useState<string | null>(null);
  const [need, setNeed] = useState<string | null>(null);
  const [converting, setConverting] = useState(false);
  const [dialect, setDialect] = useState<Awaited<ReturnType<typeof api.guessDialect>> | null>(null);
  const [recited, setRecited] = useState<Awaited<ReturnType<typeof api.checkRecitation>> | null>(null);

  const act = async (what: string, model: string | null, fn: () => Promise<unknown>) => {
    if (model && !ready(model)) return setNeed(model);
    setNeed(null);
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <details className="take-tools">
      <summary className="small">{t('takeTools')}</summary>
      <div className="row wrap">
        <button
          type="button"
          className="sm"
          disabled={busy !== null}
          onClick={() =>
            act('clean', 'denoise', async () => {
              await api.denoiseTake(take.id);
              toast(t('takeCleaned'));
              onChanged();
            })
          }
        >
          {busy === 'clean' ? t('working') : t('takeClean')}
        </button>
        <button type="button" className="sm" disabled={busy !== null} onClick={() => setConverting(true)}>
          {t('takeConvert')}
        </button>
        {arabic && !quran && (
          <button
            type="button"
            className="sm"
            disabled={busy !== null}
            onClick={() => act('dialect', null, async () => setDialect(await api.guessDialect(take.id)))}
          >
            {busy === 'dialect' ? t('working') : t('takeDialect')}
          </button>
        )}
        {quran && (
          <button
            type="button"
            className="sm"
            disabled={busy !== null}
            onClick={() =>
              act('recite', 'whisper-quran', async () => {
                setRecited(await api.checkRecitation(take.id));
                onChanged();
              })
            }
          >
            {busy === 'recite' ? t('working') : t('takeRecite')}
          </button>
        )}
      </div>
      {need && (
        <NeedsModels
          ids={[need]}
          why={t('needsModelFirst')}
          onReady={() => {
            reload();
            setNeed(null);
          }}
        />
      )}
      {dialect && (
        <p className="small">
          {t('dialectResult', {
            name: t(`dialect_${dialect.region}` as Key),
            p: Math.round(dialect.share * 100),
          })}{' '}
          <span className="muted">{t('dialectHint')}</span>
        </p>
      )}
      {recited && <Recitation doubts={recited.doubts} />}
      {converting && (
        <ConvertDialog
          take={take}
          onClose={() => setConverting(false)}
          onDone={() => {
            setConverting(false);
            onChanged();
          }}
        />
      )}
    </details>
  );
}

/** Words of a Quran passage that were not heard as written. Never a verdict on the recitation. */
export function Recitation({
  doubts,
}: {
  doubts: { index: number; word: string; heard: string | null; ref: string }[];
}) {
  const { t } = useI18n();
  return (
    <div className="small">
      {doubts.length ? (
        <>
          <p>{t('reciteDoubts', { n: doubts.length })}</p>
          <ul className="recite-list">
            {doubts.map((d) => (
              <li key={d.index}>
                <span className="quran" dir="rtl">
                  {d.word}
                </span>{' '}
                <span className="muted">
                  <bdi>{d.ref}</bdi> · {d.heard ? t('reciteHeard', { w: d.heard }) : t('reciteNotHeard')}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>{t('reciteAll')}</p>
      )}
      <p className="muted">{t('reciteHint')}</p>
    </div>
  );
}

/** "Act it yourself": the performance of a take, said in a cloned voice of the local models. */
function ConvertDialog({ take, onClose, onDone }: { take: Take; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [status] = useLoad(() => api.sidecarStatus(), []);
  const installed = status?.engines.some((e) => e.id === 'chatterbox' && e.installed);
  const [voices, , error] = useLoad(
    async () => (installed ? (await api.listVoices('sidecar')).filter((v) => v.category === 'cloned') : []),
    [installed],
  );
  const [voice, setVoice] = useState('chatterbox:default');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await api.convertVoice({ lineId: take.lineId, takeId: take.id, voice });
      toast(t('convertDone'));
      onDone();
    } catch (e) {
      toast(cleanError(e), 'error');
      setBusy(false);
    }
  };
  return (
    <Modal title={t('convertTitle')} icon="mic" onClose={onClose}>
      <p>{t('convertHint')}</p>
      {status && !installed ? (
        <p className="warn">{t('convertInstall')}</p>
      ) : (
        <>
          <Field label={t('convertVoice')} hint={t('convertVoiceHint')}>
            <select value={voice} onChange={(e) => setVoice(e.target.value)}>
              <option value="chatterbox:default">{t('convertDefault')}</option>
              {voices?.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
          {error && <p className="warn">{error}</p>}
        </>
      )}
      <div className="row end">
        <button type="button" onClick={onClose}>
          {t('cancel')}
        </button>
        <button type="button" className="primary" disabled={!installed || busy} onClick={run}>
          <Icon name="mic" size={15} />
          {busy ? t('working') : t('convertRun')}
        </button>
      </div>
    </Modal>
  );
}
