import { useEffect, useState } from 'react';
import { type AppSettings, api } from './api.ts';
import { useI18n } from './i18n.ts';
import { LocalAppPanel } from './LocalApp.tsx';
import { cleanError, Field, useLoad, useToast } from './ui.tsx';

export function SettingsView() {
  const { t, lang, setLang } = useI18n();
  const _toast = useToast();
  const [providers, reloadProviders] = useLoad(() => api.providers(), []);
  const [services, reloadServices] = useLoad(() => api.keyServices(), []);
  const [info] = useLoad(() => api.appInfo(), []);
  const [today] = useLoad(() => api.usageToday(), []);
  const [summary] = useLoad(() => api.usageSummary(30), []);
  const [settings, setSettings] = useState<AppSettings>();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api.getAppSettings().then(setSettings);
  }, []);

  const saveSettings = async (patch: Partial<AppSettings>) => {
    setSettings(await api.setAppSettings(patch));
  };

  const mcpCmd = info ? `claude mcp add --scope user rawi-studio -- node "${info.cliPath}" mcp` : '';

  return (
    <div className="page settings">
      <h1>{t('settings')}</h1>

      <section className="card">
        <h3>{t('providersTitle')}</h3>
        <p className="small muted">{t('keysOrderHint')}</p>
        {providers?.map((p) => (
          <ProviderKeys key={p.id} provider={p} onChange={reloadProviders} />
        ))}
        <h4>{t('keyServicesTitle')}</h4>
        <p className="small muted">{t('keyServicesHint')}</p>
        {services?.map((p) => (
          <ProviderKeys key={p.id} provider={p} onChange={reloadServices} />
        ))}
      </section>

      <section className="card">
        <h3>{t('mcpTitle')}</h3>
        <p className="muted">{t('mcpHint')}</p>
        <div className="row">
          <code className="grow cmd" dir="ltr">
            {mcpCmd}
          </code>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(mcpCmd);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? t('copied') : t('copy')}
          </button>
        </div>
        {settings && (
          <>
            <h4>{t('mcpLimits')}</h4>
            <div className="grid3">
              <Field label={t('perCall')}>
                <input
                  type="number"
                  value={settings['mcp.maxCharsPerCall']}
                  onChange={(e) => saveSettings({ 'mcp.maxCharsPerCall': Number(e.target.value) })}
                />
              </Field>
              <Field label={t('perDay')}>
                <input
                  type="number"
                  value={settings['mcp.maxCharsPerDay']}
                  onChange={(e) => saveSettings({ 'mcp.maxCharsPerDay': Number(e.target.value) })}
                />
              </Field>
            </div>
          </>
        )}
        {today && (
          <p className="muted">
            {t('usedToday', { all: today.all.toLocaleString(), mcp: today.mcp.toLocaleString() })}
          </p>
        )}
      </section>

      <section className="card">
        <h3>{t('generalTitle')}</h3>
        <div className="grid3">
          <Field label={t('language')}>
            <select
              value={lang}
              onChange={(e) => {
                const l = e.target.value as 'ar' | 'en';
                setLang(l);
                saveSettings({ uiLanguage: l });
              }}
            >
              <option value="ar">العربية</option>
              <option value="en">English</option>
            </select>
          </Field>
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
            <button type="button" className="link mono" onClick={() => api.openFolder(info.dataDir)}>
              {info.dataDir}
            </button>{' '}
            · v{info.version}
          </p>
        )}
      </section>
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
                      ↑
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t('moveDown')}
                      title={t('moveDown')}
                      disabled={pos >= stored.length - 1}
                      onClick={() => act(() => api.moveKey(k.id, 1))}
                    >
                      ↓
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
