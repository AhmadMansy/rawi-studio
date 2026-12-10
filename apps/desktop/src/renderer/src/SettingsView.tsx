import { useEffect, useState } from 'react';
import { type AppSettings, api } from './api.ts';
import { Icon, type IconName } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { LocalAppPanel } from './LocalApp.tsx';
import { LocalModelsSection } from './LocalModels.tsx';
import { useNav } from './nav.ts';
import { UpdatesSection } from './Updates.tsx';
import { cleanError, Field, PageHeader, ProgressBar, Segmented, useLoad, useToast } from './ui.tsx';

function SectionHead({ icon, title, hint }: { icon: IconName; title: string; hint?: string }) {
  return (
    <div className="section-head">
      <span className="card-icon">
        <Icon name={icon} size={16} />
      </span>
      <div className="grow">
        <h3>{title}</h3>
        {hint && <p className="small muted">{hint}</p>}
      </div>
    </div>
  );
}

export function SettingsView() {
  const { t, lang, setLang } = useI18n();
  const nav = useNav();
  const [providers, reloadProviders] = useLoad(() => api.providers(), []);
  const [services, reloadServices] = useLoad(() => api.keyServices(), []);
  const [info] = useLoad(() => api.appInfo(), []);
  const [today] = useLoad(() => api.usageToday(), []);
  const [summary] = useLoad(() => api.usageSummary(30), []);
  const [settings, setSettings] = useState<AppSettings>();

  useEffect(() => {
    api.getAppSettings().then(setSettings);
  }, []);

  const saveSettings = async (patch: Partial<AppSettings>) => {
    setSettings(await api.setAppSettings(patch));
  };

  const limit = (k: 'mcp.maxCharsPerCall' | 'mcp.maxCharsPerDay' | 'api.maxCharsPerCall' | 'api.maxCharsPerDay') =>
    settings && (
      <input
        type="number"
        min={0}
        step={500}
        value={settings[k]}
        onChange={(e) => saveSettings({ [k]: Number(e.target.value) })}
      />
    );

  return (
    <div className="page settings">
      <PageHeader icon="settings" title={t('settings')} subtitle={t('settingsSubtitle')} />

      <section className="card">
        <SectionHead icon="sun" title={t('appearance')} />
        <div className="settings-rows">
          <div className="setting-row">
            <div className="grow">
              <div className="strong">{t('theme')}</div>
              <div className="small muted">{t('themeHint')}</div>
            </div>
            <Segmented
              label={t('theme')}
              value={nav.theme}
              onChange={nav.setTheme}
              options={[
                { value: 'system', label: t('themeSystem'), icon: 'monitor' },
                { value: 'light', label: t('themeLight'), icon: 'sun' },
                { value: 'dark', label: t('themeDark'), icon: 'moon' },
              ]}
            />
          </div>
          <div className="setting-row">
            <div className="grow">
              <div className="strong">{t('language')}</div>
              <div className="small muted">{t('languageHint')}</div>
            </div>
            <Segmented
              label={t('language')}
              value={lang}
              onChange={(l) => {
                setLang(l);
                saveSettings({ uiLanguage: l });
              }}
              options={[
                { value: 'ar', label: 'العربية' },
                { value: 'en', label: 'English' },
              ]}
            />
          </div>
        </div>
      </section>

      <section className="card">
        <SectionHead icon="key" title={t('providersTitle')} hint={t('keysOrderHint')} />
        {providers?.map((p) => (
          <ProviderKeys key={p.id} provider={p} onChange={reloadProviders} />
        ))}
        <h4>{t('keyServicesTitle')}</h4>
        <p className="small muted">{t('keyServicesHint')}</p>
        {services?.map((p) => (
          <ProviderKeys key={p.id} provider={p} onChange={reloadServices} />
        ))}
      </section>

      <LocalModelsSection
        head={<SectionHead icon="monitor" title={t('localModelsTitle')} hint={t('localModelsHint')} />}
      />

      <section className="card">
        <SectionHead icon="plug" title={t('agentsTitle')} hint={t('agentsHint')} />
        <div className="callout">
          <Icon name="info" size={16} />
          <span className="grow">{t('connectMoved')}</span>
          <button type="button" onClick={() => nav.go({ kind: 'connect' })}>
            {t('openConnect')}
            <Icon name="arrow" size={14} />
          </button>
        </div>
        {settings && (
          <div className="grid2 limits">
            <fieldset className="limit-box">
              <legend>{t('mcpLimits')}</legend>
              <div className="grid2">
                <Field label={t('perCall')}>{limit('mcp.maxCharsPerCall')}</Field>
                <Field label={t('perDay')}>{limit('mcp.maxCharsPerDay')}</Field>
              </div>
              {today && (
                <>
                  <div className="row small">
                    <span className="grow muted">{t('usedTodayShort')}</span>
                    <bdi className="mono">
                      {today.mcp.toLocaleString()} / {settings['mcp.maxCharsPerDay'].toLocaleString()}
                    </bdi>
                  </div>
                  <ProgressBar
                    value={today.mcp}
                    max={settings['mcp.maxCharsPerDay']}
                    size="sm"
                    label={t('mcpLimits')}
                  />
                </>
              )}
            </fieldset>
            <fieldset className="limit-box">
              <legend>{t('apiLimitsTitle')}</legend>
              <div className="grid2">
                <Field label={t('perCall')}>{limit('api.maxCharsPerCall')}</Field>
                <Field label={t('perDay')}>{limit('api.maxCharsPerDay')}</Field>
              </div>
            </fieldset>
          </div>
        )}
        {today && (
          <p className="muted small">
            {t('usedToday', { all: today.all.toLocaleString(), mcp: today.mcp.toLocaleString() })}
          </p>
        )}
      </section>

      <section className="card">
        <SectionHead icon="activity" title={t('generalTitle')} />
        <div className="grid3">
          {settings && (
            <Field label={t('concurrency')}>
              <input
                type="number"
                min={1}
                max={8}
                value={settings.concurrency}
                onChange={(e) => saveSettings({ concurrency: Number(e.target.value) })}
              />
            </Field>
          )}
        </div>
        {settings && (
          <>
            <h4>{t('pricing')}</h4>
            <div className="grid3">
              {providers?.map((p) => (
                <Field key={p.id} label={p.label}>
                  <input
                    type="number"
                    step="0.001"
                    value={settings.pricing[p.id] ?? ''}
                    onChange={(e) => {
                      const pricing = { ...settings.pricing };
                      if (e.target.value === '') delete pricing[p.id];
                      else pricing[p.id] = Number(e.target.value);
                      saveSettings({ pricing });
                    }}
                  />
                </Field>
              ))}
            </div>
          </>
        )}
        {summary && summary.length > 0 && (
          <>
            <h4>{t('usage30')}</h4>
            <ul className="muted">
              {summary.map((s) => (
                <li key={`${s.provider}-${s.model}`}>
                  {s.provider} · {s.model}: {s.chars.toLocaleString()}
                </li>
              ))}
            </ul>
          </>
        )}
        {info && (
          <p className="muted small">
            {t('dataFolder')}:{' '}
            <button type="button" className="link mono" dir="ltr" onClick={() => api.openFolder(info.dataDir)}>
              {info.dataDir}
            </button>{' '}
            · <bdi>v{info.version}</bdi>
          </p>
        )}
      </section>

      <UpdatesSection head={<SectionHead icon="refresh" title={t('updatesTitle')} hint={t('updatesHint')} />} />
    </div>
  );
}

type ProviderSummary = Awaited<ReturnType<typeof api.providers>>[number];

/** The keys of one provider, tried from top to bottom. */
function ProviderKeys({ provider: p, onChange }: { provider: ProviderSummary; onChange: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [keys, reload] = useLoad(() => api.keyStatus(p.id), [p.id]);
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState('');
  const [label, setLabel] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const note = (id: string, text: string) => setNotes((n) => ({ ...n, [id]: text }));

  // Resting states change as Claude or the CLI generate, and expire by themselves.
  useEffect(() => {
    const id = setInterval(reload, 15_000);
    return () => clearInterval(id);
  }, [reload]);

  const act = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    reload();
    onChange();
  };
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const stored = keys?.filter((k) => !k.fromEnv) ?? [];

  return (
    <div className="provider-block">
      <div className="row">
        <span className={`provider-dot${p.hasKey || !p.needsKey ? ' on' : ''}`} aria-hidden />
        <strong className="grow">{p.label}</strong>
        {!p.needsKey ? (
          <>
            <span className="small muted">{t('noKeyNeeded')}</span>
            {notes.local && <span className="small">{notes.local}</span>}
            <button
              type="button"
              onClick={() =>
                act(async () => {
                  const r = await api.testKey(p.id, 'local');
                  note('local', r.ok ? `✓ ${t('keyWorks')}` : `✗ ${r.error}`);
                })
              }
            >
              {t('testKey')}
            </button>
          </>
        ) : (
          <>
            <span className={`small ${keys?.length ? 'ok-text' : 'muted'}`}>
              {keys?.length ? t('keysCount', { n: keys.length }) : t('keyMissing')}
            </span>
            {p.keyUrl && (
              <button type="button" className="link" onClick={() => api.openUrl(p.keyUrl as string)}>
                {t('getKey')}
              </button>
            )}
            <button type="button" onClick={() => setAdding(!adding)}>
              {t('addKey')}
            </button>
          </>
        )}
      </div>

      {p.local && <LocalAppPanel provider={p.id} local={p.local} />}

      {keys && keys.length > 0 && (
        <ol className="key-list">
          {keys.map((k, i) => {
            const pos = stored.findIndex((s) => s.id === k.id);
            return (
              <li key={k.id} className={`key-row${k.enabled ? '' : ' off'}`}>
                <span className="key-n">{i + 1}</span>
                <div className="grow">
                  <div className="row">
                    {k.fromEnv ? (
                      <span>
                        {k.label} <span className="small muted">({t('fromEnv')})</span>
                      </span>
                    ) : (
                      <input
                        className="key-label"
                        aria-label={t('keyLabel')}
                        defaultValue={k.label}
                        onBlur={(e) => {
                          if (e.target.value.trim() && e.target.value !== k.label)
                            act(() => api.updateKey(k.id, { label: e.target.value }));
                        }}
                      />
                    )}
                    <span className="mono muted small" dir="ltr">
                      {k.hint}
                    </span>
                  </div>
                  <div className="small">
                    {k.missing ? (
                      <span className="warn-text">{t('keyMissingSecret')}</span>
                    ) : k.resting.length === 0 ? (
                      <span className="ok-text">{t('keyReady')}</span>
                    ) : (
                      k.resting.map((r) => (
                        <span key={r.model} className="warn-text" title={r.error ?? ''}>
                          {t('keyResting', { time: time(r.until), model: r.model || t('allModels') })}{' '}
                        </span>
                      ))
                    )}
                    <span className="muted"> · {t('charsToday', { n: k.charsToday.toLocaleString() })}</span>
                  </div>
                  {notes[k.id] && <div className="small muted">{notes[k.id]}</div>}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    act(async () => {
                      const r = await api.testKey(p.id, k.id);
                      note(k.id, r.ok ? `✓ ${t('keyWorks')}` : `✗ ${r.error}`);
                    })
                  }
                >
                  {t('testKey')}
                </button>
                {p.capabilities.includes('usage') && (
                  <button
                    type="button"
                    onClick={() =>
                      act(async () => {
                        const u = await api.providerUsage(p.id, k.id);
                        if (u)
                          note(
                            k.id,
                            `${t('quota')}: ${u.used.toLocaleString()} / ${u.limit.toLocaleString()} ${u.unit}${u.tier ? ` · ${u.tier}` : ''}${u.resetsAt ? ` · ${new Date(u.resetsAt).toLocaleDateString()}` : ''}`,
                          );
                      })
                    }
                  >
                    {t('checkQuota')}
                  </button>
                )}
                {!k.fromEnv && (
                  <>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t('moveUp')}
                      title={t('moveUp')}
                      disabled={pos <= 0}
                      onClick={() => act(() => api.moveKey(k.id, -1))}
                    >
                      <Icon name="arrowUp" size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t('moveDown')}
                      title={t('moveDown')}
                      disabled={pos >= stored.length - 1}
                      onClick={() => act(() => api.moveKey(k.id, 1))}
                    >
                      <Icon name="arrowDown" size={14} />
                    </button>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={k.enabled}
                        onChange={(e) => act(() => api.updateKey(k.id, { enabled: e.target.checked }))}
                      />
                      {t('keyEnabled')}
                    </label>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => {
                        if (confirm(t('confirmRemoveKey'))) act(() => api.removeKey(k.id));
                      }}
                    >
                      {t('removeKey')}
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {adding && (
        <div className="row key-edit">
          <input
            className="key-name"
            placeholder={t('keyNamePlaceholder')}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <input
            type="password"
            autoComplete="off"
            className="grow mono"
            dir="ltr"
            placeholder={p.keyFormat ?? t('pasteKey')}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <button
            type="button"
            className="primary"
            disabled={!value.trim()}
            onClick={() =>
              act(async () => {
                await api.addKey(p.id, value, label);
                setValue('');
                setLabel('');
                setAdding(false);
                toast(t('keyStored'));
              })
            }
          >
            {t('save')}
          </button>
        </div>
      )}
    </div>
  );
}
