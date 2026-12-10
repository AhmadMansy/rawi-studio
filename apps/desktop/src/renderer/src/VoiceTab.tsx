import { useMemo, useState } from 'react';
import { api, type Project, type Voicing } from './api.ts';
import { Icon } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { PresetEditor } from './LibraryView.tsx';
import { LocalAppPanel } from './LocalApp.tsx';
import { cleanError, Field, play, useLoad, useToast } from './ui.tsx';

type V = Partial<Voicing>;

/** Edits a voice: provider, model, voice, style and the settings the provider supports. */
export function VoicePicker({
  value,
  onChange,
  inherit,
  projectId,
  noLibrary,
}: {
  value: V;
  onChange: (v: V) => void;
  inherit?: Voicing;
  /** The project's lexicon applies to samples. */
  projectId?: string;
  /** Hide the library row (inside the library's own editor). */
  noLibrary?: boolean;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [providers] = useLoad(() => api.providers(), []);
  const [presets, reloadPresets] = useLoad(() => (noLibrary ? Promise.resolve([]) : api.listPresets()), []);
  const [saving, setSaving] = useState(false);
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
      play(await api.previewVoice(eff, sample, projectId));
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
            <button
              type="button"
              className="icon-btn ghost sm"
              aria-label={t('reset')}
              title={t('reset')}
              onClick={() => setS(k, undefined)}
            >
              <Icon name="x" size={14} />
            </button>
          )}
        </div>
      </Field>
    );
  };

  return (
    <div className="voice-picker">
      {!noLibrary && (
        <div className="row library-row">
          <select
            value=""
            aria-label={t('fromLibrary')}
            onChange={(e) => {
              const p = presets?.find((x) => x.id === e.target.value);
              if (p) onChange({ ...p.voicing });
            }}
          >
            <option value="">{presets?.length ? t('fromLibrary') : t('libraryEmpty')}</option>
            {presets?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.voicing.provider}/{p.voicing.voice}
              </option>
            ))}
          </select>
          <button type="button" disabled={!eff.voice} onClick={() => setSaving(true)}>
            <Icon name="star" size={14} /> {t('saveToLibrary')}
          </button>
        </div>
      )}
      {saving && (
        <PresetEditor initial={{ name: '', voicing: eff }} onClose={() => setSaving(false)} onSaved={reloadPresets} />
      )}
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
            <Icon name="play" size={13} /> {current.name}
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
        <VoicePicker value={voicing} onChange={setVoicing} projectId={project.id} />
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
              projectId={project.id}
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
      <SwitchProvider
        project={project}
        onDone={(p) => {
          setVoicing(p.settings.voicing);
          setCast(p.settings.cast);
          onSaved();
        }}
      />
      <div className="sticky-actions">
        <button type="button" className="primary" onClick={save}>
          {t('save')}
        </button>
      </div>
    </div>
  );
}

type Plan = Awaited<ReturnType<typeof api.planProviderSwitch>>;

/** Move the whole project to another provider: plan, adjust the voices, apply. */
function SwitchProvider({ project, onDone }: { project: Project; onDone: (p: Project) => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [providers] = useLoad(() => api.providers(), []);
  const [providerId, setProviderId] = useState('');
  const [model, setModel] = useState('');
  const [models] = useLoad(() => (providerId ? api.listModels(providerId) : Promise.resolve([])), [providerId]);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const others = providers?.filter((p) => p.id !== project.settings.voicing.provider) ?? [];

  const makePlan = async () => {
    setBusy(true);
    try {
      const p = await api.planProviderSwitch(project.id, { provider: providerId, model: model || undefined });
      setPlan(p);
      setChoice(Object.fromEntries(p.places.map((x) => [x.id, x.voice])));
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setBusy(false);
  };
  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const r = await api.applyProviderSwitch(project.id, {
        provider: plan.provider,
        model: plan.model,
        voices: choice,
      });
      toast(t('switched', { n: r.changed }));
      setPlan(null);
      onDone(r.project);
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setBusy(false);
  };
  const where = (id: string, label: string) =>
    id === 'default'
      ? t('defaultVoice')
      : id.startsWith('cast:')
        ? `${t('character')}: ${label}`
        : `${t('line')}: ${label}`;

  return (
    <section className="card">
      <h3>{t('switchProvider')}</h3>
      <p className="muted">{t('switchHint')}</p>
      <div className="grid3">
        <Field label={t('provider')}>
          <select
            value={providerId}
            onChange={(e) => {
              setProviderId(e.target.value);
              setModel('');
              setPlan(null);
            }}
          >
            <option value="">—</option>
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
                {p.hasKey ? '' : ' ⚠'}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('model')}>
          <select value={model} onChange={(e) => setModel(e.target.value)} disabled={!providerId}>
            <option value="">{t('providerDefault')}</option>
            {models?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="&nbsp;">
          <button type="button" disabled={!providerId || busy} onClick={makePlan}>
            {busy && !plan ? t('loading') : t('planSwitch')}
          </button>
        </Field>
      </div>
      {plan && (
        <>
          {plan.warnings.map((w) => (
            <p key={w.code} className="warn" title={w.message}>
              {t(`switchWarn_${w.code}` as const, {
                provider: providers?.find((p) => p.id === w.provider)?.label ?? w.provider,
              })}
            </p>
          ))}
          {!plan.places.length ? (
            <p className="muted">{t('switchNothing')}</p>
          ) : (
            <table className="lines switch-plan">
              <thead>
                <tr>
                  <th>{t('place')}</th>
                  <th>{t('currentVoice')}</th>
                  <th>{t('newVoice')}</th>
                </tr>
              </thead>
              <tbody>
                {plan.places.map((x) => (
                  <tr key={x.id}>
                    <td>
                      {where(x.id, x.label)}
                      {plan.dropped[x.id] && (
                        <div className="small warn-text">
                          {t('droppedSettings')} {plan.dropped[x.id]?.join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="small" dir="ltr">
                      {x.from.provider}/{x.from.voice}
                      {x.gender ? ` (${x.gender})` : ''}
                    </td>
                    <td>
                      {plan.voices.length ? (
                        <select
                          value={choice[x.id] ?? x.voice}
                          onChange={(e) => setChoice({ ...choice, [x.id]: e.target.value })}
                        >
                          {plan.voices.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name}
                              {v.gender ? ` · ${v.gender}` : ''}
                              {v.language ? ` · ${v.language}` : ''}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          dir="ltr"
                          value={choice[x.id] ?? x.voice}
                          onChange={(e) => setChoice({ ...choice, [x.id]: e.target.value })}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {plan.places.length > 0 && (
            <div className="row end">
              <button type="button" onClick={() => setPlan(null)}>
                {t('cancel')}
              </button>
              <button type="button" className="primary" disabled={busy} onClick={apply}>
                {t('applySwitch', { n: plan.places.length })}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
