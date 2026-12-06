import { useMemo, useState } from 'react';
import { api, type Project, type Voicing } from './api.ts';
import { useI18n } from './i18n.ts';
import { LocalAppPanel } from './LocalApp.tsx';
import { cleanError, Field, play, useLoad, useToast } from './ui.tsx';

type V = Partial<Voicing>;

/** Edits a voice: provider, model, voice, style and the settings the provider supports. */
export function VoicePicker({ value, onChange, inherit }: { value: V; onChange: (v: V) => void; inherit?: Voicing }) {
  const { t } = useI18n();
  const toast = useToast();
  const [providers] = useLoad(() => api.providers(), []);
  const providerId = value.provider ?? inherit?.provider ?? 'gemini';
  const prov = providers?.find((p) => p.id === providerId);
  const [models] = useLoad(() => api.listModels(providerId), [providerId, prov?.hasKey]);
  const [voices, , voiceErr] = useLoad(() => api.listVoices(providerId), [providerId, prov?.hasKey]);
  const [search, setSearch] = useState('');
  const [sample, setSample] = useState(t('sampleDefault'));
  const [busy, setBusy] = useState(false);
  const caps = new Set(prov?.capabilities ?? []);
  const set = (patch: V) => onChange({ ...value, ...patch });
  const setS = (k: string, v: number | string | boolean | undefined) =>
    set({ settings: { ...(value.settings ?? {}), [k]: v } });
  const eff: Voicing = { ...(inherit ?? { provider: 'gemini', model: '', voice: '' }), ...value } as Voicing;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (voices ?? []).filter(
      (v) => !q || `${v.name} ${v.description ?? ''} ${v.accent ?? ''} ${v.gender ?? ''}`.toLowerCase().includes(q),
    );
  }, [voices, search]);
  const current = voices?.find((v) => v.id === eff.voice);

  const tryIt = async () => {
    setBusy(true);
    try {
      play(await api.previewVoice(eff, sample));
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const ph = (k: keyof Voicing) =>
    inherit && value[k] === undefined ? `${t('inherit')}: ${String(inherit[k] ?? '')}` : undefined;
  const num = (k: string, min: number, max: number, step: number, label: string) => {
    const v = value.settings?.[k as keyof NonNullable<Voicing['settings']>] as number | undefined;
    return (
      <Field label={`${label}${v !== undefined ? `: ${v}` : ''}`}>
        <div className="row">
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={v ?? (min + max) / 2}
            onChange={(e) => setS(k, Number(e.target.value))}
          />
          {v !== undefined && (
            <button type="button" className="link" onClick={() => setS(k, undefined)}>
              ✕
            </button>
          )}
        </div>
      </Field>
    );
  };

  return (
    <div className="voice-picker">
      <div className="grid3">
        <Field label={t('provider')}>
          <select
            value={value.provider ?? ''}
            onChange={(e) => set({ provider: e.target.value || undefined, model: undefined, voice: undefined })}
          >
            {inherit && <option value="">{ph('provider')}</option>}
            {providers?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
                {p.hasKey ? '' : ' ⚠'}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('model')}>
          <select value={value.model ?? ''} onChange={(e) => set({ model: e.target.value || undefined })}>
            {inherit && <option value="">{ph('model')}</option>}
            {!inherit && !value.model && <option value="">—</option>}
            {models?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
                {m.note ? ` · ${m.note}` : ''}
              </option>
            ))}
            {value.model && !models?.some((m) => m.id === value.model) && (
              <option value={value.model}>{value.model}</option>
            )}
          </select>
        </Field>
        <Field label={t('voice')}>
          <select value={value.voice ?? ''} onChange={(e) => set({ voice: e.target.value || undefined })}>
            {inherit && <option value="">{ph('voice')}</option>}
            {!inherit && !value.voice && <option value="">—</option>}
            {filtered.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
                {v.description ? ` · ${v.description}` : ''}
                {v.accent ? ` · ${v.accent}` : ''}
              </option>
            ))}
            {value.voice && !filtered.some((v) => v.id === value.voice) && (
              <option value={value.voice}>{value.voice}</option>
            )}
          </select>
        </Field>
      </div>
      {prov?.needsKey && !prov.hasKey && <p className="warn">{t('noKey')}</p>}
      {prov?.local && <LocalAppPanel provider={providerId} local={prov.local} compact />}
      {voiceErr && <p className="warn">{voiceErr}</p>}
      {(voices?.length ?? 0) > 12 && (
        <input
          className="search"
          placeholder={t('voiceSearch')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {caps.has('styleInstructions') && (
        <Field label={t('stylePrompt')} wide>
          <textarea
            rows={2}
            value={value.style ?? ''}
            placeholder={ph('style') ?? t('stylePlaceholder')}
            onChange={(e) => set({ style: e.target.value })}
          />
        </Field>
      )}
      <div className="grid3">
        {caps.has('speed') && num('speed', 0.5, 1.5, 0.05, t('speed'))}
        {caps.has('voiceSettings') && (
          <>
            {num('stability', 0, 1, 0.05, t('stability'))}
            {num('similarity', 0, 1, 0.05, t('similarity'))}
            {num('styleExaggeration', 0, 1, 0.05, t('styleExaggeration'))}
          </>
        )}
        {caps.has('emotion') && (prov?.emotions.length ?? 0) > 0 && (
          <Field label={t('emotion')}>
            <select
              value={value.settings?.emotion ?? ''}
              onChange={(e) => setS('emotion', e.target.value || undefined)}
            >
              <option value="">{t('none')}</option>
              {prov?.emotions.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </Field>
        )}
        {caps.has('seed') && (
          <Field label={t('seed')}>
            <input
              type="number"
              value={value.settings?.seed ?? ''}
              onChange={(e) => setS('seed', e.target.value === '' ? undefined : Number(e.target.value))}
            />
          </Field>
        )}
        {caps.has('languageCode') && (
          <Field label={t('languageCode')}>
            <input
              value={value.settings?.languageCode ?? ''}
              placeholder="ar"
              onChange={(e) => setS('languageCode', e.target.value || undefined)}
            />
          </Field>
        )}
      </div>
      {!inherit && (
        <Field label={t('fallbackModels')} wide>
          <input
            value={(value.fallbackModels ?? []).join(', ')}
            placeholder="gemini-3.1-flash-tts-preview, gemini-2.5-flash-preview-tts"
            onChange={(e) =>
              set({
                fallbackModels: e.target.value
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </Field>
      )}
      <div className="row try-row">
        {current?.previewUrl && (
          <button type="button" onClick={() => play(current.previewUrl as string)}>
            ▶ {current.name}
          </button>
        )}
        <input
          className="grow"
          value={sample}
          onChange={(e) => setSample(e.target.value)}
          aria-label={t('sampleText')}
        />
        <button type="button" className="primary" disabled={busy || !eff.voice} onClick={tryIt}>
          {busy ? t('loading') : t('tryVoice')}
        </button>
      </div>
    </div>
  );
}

export function VoiceTab({
  project,
  onSaved,
  characters,
}: {
  project: Project;
  onSaved: () => void;
  characters: string[];
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [voicing, setVoicing] = useState<V>(project.settings.voicing);
  const [cast, setCast] = useState<Record<string, V>>(project.settings.cast);
  const [newChar, setNewChar] = useState('');
  const allChars = [...new Set([...characters, ...Object.keys(cast)])].sort();

  const save = async () => {
    try {
      await api.updateProject(project.id, { voicing: voicing as Voicing, cast });
      toast(t('saved'));
      onSaved();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  return (
    <div className="tab-body">
      <section className="card">
        <h3>{t('defaultVoice')}</h3>
        <VoicePicker value={voicing} onChange={setVoicing} />
      </section>
      <section className="card">
        <h3>{t('cast')}</h3>
        <p className="muted">{t('castHint')}</p>
        {allChars.map((c) => (
          <details key={c} className="cast-item" open={Boolean(cast[c])}>
            <summary>
              <strong>{c}</strong> <span className="muted">{cast[c]?.voice ?? t('inherit')}</span>
            </summary>
            <VoicePicker
              value={cast[c] ?? {}}
              inherit={voicing as Voicing}
              onChange={(v) => setCast({ ...cast, [c]: v })}
            />
            {cast[c] && (
              <button
                type="button"
                className="link danger"
                onClick={() => {
                  const { [c]: _, ...rest } = cast;
                  setCast(rest);
                }}
              >
                {t('delete')}
              </button>
            )}
          </details>
        ))}
        <div className="row">
          <input value={newChar} placeholder={t('character')} onChange={(e) => setNewChar(e.target.value)} />
          <button
            type="button"
            disabled={!newChar.trim()}
            onClick={() => {
              setCast({ ...cast, [newChar.trim()]: {} });
              setNewChar('');
            }}
          >
            {t('addCharacter')}
          </button>
        </div>
      </section>
      <div className="sticky-actions">
        <button type="button" className="primary" onClick={save}>
          {t('save')}
        </button>
      </div>
    </div>
  );
}
