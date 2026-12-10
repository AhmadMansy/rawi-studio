import { useEffect, useState } from 'react';
import { type AppSettings, api } from './api.ts';
import { useI18n } from './i18n.ts';
import './studio.css';
import { cleanError, Field, PageHeader, Segmented, useLoad, useToast } from './ui.tsx';

/*
 * Connect: let any AI tool and any program drive Rawi.
 *  - MCP clients: one click writes Rawi into the client's config (a .bak copy is kept), or copy the snippet.
 *    stdio runs this app's own binary as the MCP server; HTTP uses the local API below with the token.
 *  - Local API: REST, OpenAI-compatible speech and MCP over HTTP on 127.0.0.1, guarded by a token.
 *  - Webhooks: Rawi calls a URL when work finishes (signed with HMAC-SHA256).
 */

type Transport = 'stdio' | 'http';

export function ConnectView() {
  const { t } = useI18n();
  return (
    <div className="page connect">
      <PageHeader icon="plug" title={t('navConnect')} subtitle={t('connectIntro')} />
      <McpClients />
      <LocalApi />
      <Webhooks />
    </div>
  );
}

function Copy({ text, label }: { text: string; label?: string }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? t('copied') : (label ?? t('copy'))}
    </button>
  );
}

/* ----------------------------------------------------------------- MCP clients */

function McpClients() {
  const { t } = useI18n();
  const toast = useToast();
  const [clients, reload] = useLoad(() => api.mcpClients(), []);
  const [status] = useLoad(() => api.apiStatus(), []);
  const [transport, setTransport] = useState<Transport>('stdio');
  const [open, setOpen] = useState<string | null>(null);
  const [snippet, setSnippet] = useState<{ kind: string; text: string; path: string | null } | null>(null);
  const [filter, setFilter] = useState<'found' | 'all'>('found');

  useEffect(() => {
    if (!open) return setSnippet(null);
    const c = clients?.find((x) => x.id === open);
    const tr: Transport = c && !c.transports.includes(transport) ? (c.transports[0] as Transport) : transport;
    api
      .mcpSnippet(open, tr)
      .then(setSnippet)
      .catch((e) => toast(cleanError(e), 'error'));
  }, [open, transport, clients, toast]);

  const list = (clients ?? []).filter((c) => filter === 'all' || c.detected || c.installed);
  const install = async (id: string, tr: Transport) => {
    try {
      const file = await api.installMcp(id, tr);
      toast(t('mcpInstalled', { file }));
      reload();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };
  const remove = async (id: string) => {
    try {
      await api.uninstallMcp(id);
      reload();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  return (
    <section className="card">
      <div className="row">
        <h3 className="grow">{t('mcpClientsTitle')}</h3>
        <Segmented
          label={t('mcpTransport')}
          value={transport}
          onChange={setTransport}
          options={[
            { value: 'stdio', label: t('mcpStdio') },
            { value: 'http', label: t('mcpHttp') },
          ]}
        />
      </div>
      <p className="small muted">{transport === 'stdio' ? t('mcpStdioHint') : t('mcpHttpHint')}</p>
      {transport === 'http' && !status?.running && <p className="warn small">{t('mcpHttpNeedsApi')}</p>}
      <div className="row small">
        <label className="check">
          <input
            type="checkbox"
            checked={filter === 'all'}
            onChange={(e) => setFilter(e.target.checked ? 'all' : 'found')}
          />
          {t('mcpShowAll', { n: clients?.length ?? 0 })}
        </label>
      </div>
      {!list.length && clients && <p className="muted small">{t('mcpNoneFound')}</p>}
      <ul className="client-grid">
        {list.map((c) => {
          const supports = c.transports.includes(transport);
          const tr: Transport = supports ? transport : (c.transports[0] as Transport);
          // Claude Code is set up by running its own `claude mcp add` command for you.
          const writable = c.format !== 'ui' && (c.format !== 'command' || c.id === 'claude-code');
          return (
            <li key={c.id} className={`client ${open === c.id ? 'open' : ''}`}>
              <div className="client-head">
                <span className="client-mark" aria-hidden>
                  {c.label.slice(0, 1)}
                </span>
                <div className="grow">
                  <div className="client-name">{c.label}</div>
                  <div className="small muted">
                    {c.installed ? (
                      <span className="ok-text">{t('mcpAdded')}</span>
                    ) : c.detected ? (
                      t('mcpFound')
                    ) : (
                      t('mcpNotFound')
                    )}
                    {!supports && ` · ${t('mcpOnly', { tr: tr === 'stdio' ? t('mcpStdio') : t('mcpHttp') })}`}
                  </div>
                </div>
              </div>
              <div className="row">
                {writable && !c.installed && (
                  <button type="button" className="primary" onClick={() => install(c.id, tr)}>
                    {t('mcpAdd')}
                  </button>
                )}
                {writable && c.installed && (
                  <>
                    <button type="button" onClick={() => install(c.id, tr)}>
                      {t('mcpUpdate')}
                    </button>
                    <button type="button" className="link danger" onClick={() => remove(c.id)}>
                      {t('remove')}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="link"
                  aria-expanded={open === c.id}
                  onClick={() => setOpen(open === c.id ? null : c.id)}
                >
                  {c.format === 'command' ? t('mcpShowCommand') : t('mcpShowConfig')}
                </button>
                <button type="button" className="link" onClick={() => api.openUrl(c.docsUrl)}>
                  {t('docs')}
                </button>
              </div>
              {open === c.id && snippet && (
                <div className="snippet">
                  {snippet.path && (
                    <div className="row small">
                      <bdi className="mono grow muted" dir="ltr">
                        {snippet.path}
                      </bdi>
                      <button type="button" className="link" onClick={() => api.reveal(snippet.path as string)}>
                        {t('reveal')}
                      </button>
                    </div>
                  )}
                  <pre dir="ltr">{snippet.text}</pre>
                  <Copy text={snippet.text} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------- local API */

function LocalApi() {
  const { t } = useI18n();
  const toast = useToast();
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.apiStatus>>>();
  const [settings, setSettings] = useState<AppSettings>();
  const [token, setToken] = useState<string | null>(null);
  const [port, setPort] = useState('');
  const [origins, setOrigins] = useState('');

  useEffect(() => {
    api.apiStatus().then((s) => {
      setStatus(s);
      setPort(String(s.port));
    });
    api.getAppSettings().then((s) => {
      setSettings(s);
      setOrigins(s['api.allowedOrigins'].join('\n'));
    });
  }, []);

  const toggle = async (on: boolean) => {
    try {
      setStatus(await api.setApiEnabled(on, Number(port) || undefined));
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };
  const base = status?.url ?? `http://127.0.0.1:${status?.port ?? 3917}`;
  const shownToken = token ?? 'rawi_••••••••••••••••';
  const curl = `curl ${base}/v1/audio/speech \\\n  -H "Authorization: Bearer ${shownToken}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"voice":"<voice library name>","input":"مرحبا"}' -o hello.mp3`;

  return (
    <section className="card">
      <div className="row">
        <h3 className="grow">{t('apiTitle')}</h3>
        <label className="switch-label">
          <input
            type="checkbox"
            role="switch"
            aria-checked={Boolean(status?.enabled)}
            checked={Boolean(status?.enabled)}
            onChange={(e) => toggle(e.target.checked)}
          />
          {status?.running ? t('apiRunning') : t('apiOff')}
        </label>
      </div>
      <p className="small muted">{t('apiHint')}</p>
      {status?.error && <p className="warn small">{status.error}</p>}
      <div className="grid2">
        <Field label={t('apiPort')} hint={t('apiPortHint')}>
          <input
            type="number"
            min={1024}
            max={65535}
            value={port}
            onChange={(e) => setPort(e.target.value)}
            onBlur={() => status?.enabled && Number(port) !== status.port && toggle(true)}
          />
        </Field>
        <Field label={t('apiToken')} hint={t('apiTokenHint')}>
          <div className="row">
            <code className="cmd grow" dir="ltr">
              {shownToken}
            </code>
            {token ? (
              <Copy text={token} />
            ) : (
              <button type="button" onClick={async () => setToken(await api.apiToken())}>
                {t('reveal')}
              </button>
            )}
            <button
              type="button"
              className="link danger"
              onClick={async () => {
                if (!confirm(t('apiRotateConfirm'))) return;
                setToken(await api.rotateApiToken());
                toast(t('apiRotated'));
              }}
            >
              {t('apiRotate')}
            </button>
          </div>
        </Field>
      </div>
      <h4>{t('apiEndpoints')}</h4>
      <ul className="endpoints">
        {[
          [t('apiRest'), `${base}/v1`],
          [t('apiOpenAi'), `${base}/v1/audio/speech`],
          [t('apiMcp'), `${base}/mcp`],
          [t('apiOpenApi'), `${base}/openapi.json`],
        ].map(([label, url]) => (
          <li key={url} className="row">
            <span className="endpoint-label">{label}</span>
            <code className="mono grow" dir="ltr">
              {url}
            </code>
            <Copy text={url as string} />
          </li>
        ))}
      </ul>
      <details>
        <summary>{t('apiExample')}</summary>
        <pre dir="ltr">{curl}</pre>
        <p className="small muted">{t('apiExampleHint')}</p>
      </details>
      <Field label={t('apiOrigins')} hint={t('apiOriginsHint')} wide>
        <textarea
          rows={2}
          dir="ltr"
          value={origins}
          placeholder="http://localhost:5173"
          onChange={(e) => setOrigins(e.target.value)}
          onBlur={async () => {
            const list = origins
              .split(/[\s,]+/)
              .map((s) => s.trim().replace(/\/$/, ''))
              .filter(Boolean);
            setSettings(await api.setAppSettings({ 'api.allowedOrigins': list }));
          }}
        />
      </Field>
      {settings && (
        <p className="small muted">
          {t('apiLimits', {
            call: settings['api.maxCharsPerCall'].toLocaleString(),
            day: settings['api.maxCharsPerDay'].toLocaleString(),
          })}
        </p>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------- webhooks */

function Webhooks() {
  const { t } = useI18n();
  const toast = useToast();
  const [hooks, reload] = useLoad(() => api.listWebhooks(), []);
  const [events] = useLoad(() => api.webhookEvents(), []);
  const [url, setUrl] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [secret, setSecret] = useState<string | null>(null);
  const [log, setLog] = useState<{ id: string; rows: Awaited<ReturnType<typeof api.webhookDeliveries>> } | null>(null);

  const add = async () => {
    try {
      const r = await api.addWebhook({ url, events: picked });
      setSecret(r.secret);
      setUrl('');
      setPicked([]);
      reload();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  return (
    <section className="card">
      <h3>{t('hooksTitle')}</h3>
      <p className="small muted">{t('hooksHint')}</p>
      {secret && (
        <div className="notice">
          <p className="small">{t('hooksSecretOnce')}</p>
          <div className="row">
            <code className="cmd grow" dir="ltr">
              {secret}
            </code>
            <Copy text={secret} />
            <button type="button" className="link" onClick={() => setSecret(null)}>
              {t('done')}
            </button>
          </div>
        </div>
      )}
      {hooks?.length ? (
        <ul className="hook-list">
          {hooks.map((h) => (
            <li key={h.id}>
              <div className="row">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t('hooksEnabled')}
                  aria-checked={h.enabled}
                  checked={h.enabled}
                  onChange={async (e) => {
                    await api.updateWebhook(h.id, { enabled: e.target.checked });
                    reload();
                  }}
                />
                <bdi className="mono grow" dir="ltr">
                  {h.url}
                </bdi>
                {h.last && (
                  <span
                    className={`badge ${h.last.status && h.last.status < 300 ? 'ok' : 'bad'}`}
                    title={h.last.error ?? ''}
                  >
                    {h.last.status ?? t('hooksNetworkError')}
                  </span>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    const d = await api.testWebhook(h.id).catch((e) => {
                      toast(cleanError(e), 'error');
                      return null;
                    });
                    if (d)
                      toast(
                        d.status && d.status < 300
                          ? t('hooksTestOk', { s: d.status })
                          : t('hooksTestFail', { e: d.error ?? d.status ?? '' }),
                        d.status && d.status < 300 ? 'ok' : 'error',
                      );
                    reload();
                  }}
                >
                  {t('hooksTest')}
                </button>
                <button
                  type="button"
                  className="link"
                  onClick={async () =>
                    setLog(log?.id === h.id ? null : { id: h.id, rows: await api.webhookDeliveries(h.id) })
                  }
                >
                  {t('hooksLog')}
                </button>
                <button
                  type="button"
                  className="link danger"
                  onClick={async () => {
                    await api.removeWebhook(h.id);
                    reload();
                  }}
                >
                  {t('remove')}
                </button>
              </div>
              <div className="small muted">{h.events.includes('*') ? t('hooksAllEvents') : h.events.join(' · ')}</div>
              {log?.id === h.id && (
                <table className="mini-table small">
                  <tbody>
                    {log.rows.map((d) => (
                      <tr key={d.id}>
                        <td>
                          <bdi>{new Date(d.at).toLocaleString()}</bdi>
                        </td>
                        <td className="mono">{d.event}</td>
                        <td>{d.status ?? '—'}</td>
                        <td>{d.attempts}×</td>
                        <td className="muted">{d.error ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">{t('hooksNone')}</p>
      )}
      <h4>{t('hooksAdd')}</h4>
      <div className="row">
        <input
          className="grow"
          dir="ltr"
          placeholder="https://example.com/hooks/rawi"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button type="button" className="primary" disabled={!url.trim()} onClick={add}>
          {t('add')}
        </button>
      </div>
      <div className="chips">
        {events?.map((e) => (
          <label key={e} className={`chip ${picked.includes(e) ? 'on' : ''}`}>
            <input
              type="checkbox"
              checked={picked.includes(e)}
              onChange={(x) => setPicked(x.target.checked ? [...picked, e] : picked.filter((p) => p !== e))}
            />
            <span className="mono">{e}</span>
          </label>
        ))}
      </div>
      <p className="small muted">{t('hooksEventsHint')}</p>
    </section>
  );
}
