import { useEffect, useMemo, useState } from 'react';
import { type AppSettings, api, type ProjectSummary } from './api.ts';
import { Icon, type IconName } from './Icons.tsx';
import { type Key, useI18n } from './i18n.ts';
import { type ProjectTabId, useNav } from './nav.ts';
import { EmptyState, Kbd, mod, ProgressBar, useLoad } from './ui.tsx';

/** Home: getting started, quick actions, recent projects and today's usage. */
export function Home({ projects }: { projects: ProjectSummary[] | undefined; reloadProjects: () => void }) {
  const { t } = useI18n();
  const nav = useNav();
  const [settings, setSettings] = useState<AppSettings>();
  const [providers] = useLoad(() => api.providers(), []);
  const [usage] = useLoad(() => api.usageToday(), []);
  // Has anything been generated yet? Look at the most recent projects' lines.
  const [generated] = useLoad(async () => {
    for (const p of (projects ?? []).slice(0, 8)) {
      if (p.approvedCount > 0) return true;
      if (!p.lineCount) continue;
      const lines = await api.getLines(p.id);
      if (lines.some((l) => l.status === 'generated' || l.status === 'approved')) return true;
    }
    return false;
  }, [projects]);

  useEffect(() => {
    api.getAppSettings().then(setSettings);
  }, []);

  const recent = projects?.slice(0, 6) ?? [];
  const first = projects?.[0];
  const openOr = (tab: ProjectTabId) => (first ? nav.go({ kind: 'project', id: first.id }, tab) : nav.newProject(tab));

  // biome-ignore lint/correctness/useExhaustiveDependencies: openOr only depends on projects and nav
  const steps = useMemo(() => {
    const ps = projects ?? [];
    const hasKey = Boolean(providers?.some((p) => p.needsKey && p.hasKey));
    const withLines = ps.find((p) => p.lineCount > 0);
    const keyed = new Set(providers?.filter((p) => p.hasKey || !p.needsKey).map((p) => p.id));
    const voiced = ps.some((p) => p.settings.voicing.voice && keyed.has(p.settings.voicing.provider));
    const list: { id: string; title: Key; body: Key; done: boolean; icon: IconName; act: () => void }[] = [
      {
        id: 'key',
        title: 'stepKey',
        body: 'stepKeyBody',
        done: hasKey,
        icon: 'key',
        act: () => nav.go({ kind: 'settings' }),
      },
      {
        id: 'project',
        title: 'stepProject',
        body: 'stepProjectBody',
        done: ps.length > 0,
        icon: 'folder',
        act: () => nav.newProject(),
      },
      {
        id: 'lines',
        title: 'stepLines',
        body: 'stepLinesBody',
        done: Boolean(withLines),
        icon: 'script',
        act: () => openOr('import'),
      },
      {
        id: 'voice',
        title: 'stepVoice',
        body: 'stepVoiceBody',
        done: voiced,
        icon: 'mic',
        act: () => openOr('voice'),
      },
      {
        id: 'generate',
        title: 'stepGenerate',
        body: 'stepGenerateBody',
        done: Boolean(generated),
        icon: 'wand',
        act: () => (withLines ? nav.go({ kind: 'project', id: withLines.id }, 'script') : openOr('script')),
      },
      {
        id: 'export',
        title: 'stepExport',
        body: 'stepExportBody',
        done: ps.some((p) => p.approvedCount > 0),
        icon: 'export',
        act: () => openOr('export'),
      },
    ];
    return list;
  }, [projects, providers, generated, nav]);

  const doneCount = steps.filter((s) => s.done).length;
  const nextStep = steps.find((s) => !s.done);
  const showChecklist = settings && !settings['ui.onboardingDone'];
  const dismiss = async () => setSettings(await api.setAppSettings({ 'ui.onboardingDone': true }));

  const actions: { icon: IconName; title: Key; body: Key; act: () => void; tone: string }[] = [
    { icon: 'plus', title: 'qaNewTitle', body: 'qaNewBody', act: () => nav.newProject(), tone: 'teal' },
    {
      icon: 'import',
      title: 'qaImportTitle',
      body: 'qaImportBody',
      act: () => nav.pickProject('import'),
      tone: 'blue',
    },
    { icon: 'video', title: 'qaDubTitle', body: 'qaDubBody', act: () => nav.pickProject('studio'), tone: 'violet' },
    { icon: 'book', title: 'qaBookTitle', body: 'qaBookBody', act: () => nav.pickProject('studio'), tone: 'amber' },
    { icon: 'lab', title: 'qaLabTitle', body: 'qaLabBody', act: () => nav.go({ kind: 'voicelab' }), tone: 'rose' },
    {
      icon: 'plug',
      title: 'qaConnectTitle',
      body: 'qaConnectBody',
      act: () => nav.go({ kind: 'connect' }),
      tone: 'slate',
    },
  ];

  const hour = new Date().getHours();
  const greet = hour < 12 ? t('greetMorning') : hour < 18 ? t('greetAfternoon') : t('greetEvening');

  return (
    <div className="page home">
      <header className="home-hero">
        <div className="grow">
          <p className="eyebrow">{greet}</p>
          <h1>{t('homeTitle')}</h1>
          <p className="muted">{t('homeSubtitle')}</p>
        </div>
        <button type="button" className="search-big" onClick={nav.openPalette}>
          <Icon name="search" size={16} />
          <span className="grow">{t('searchOrJump')}</span>
          <Kbd keys={mod('K')} />
        </button>
      </header>

      <div className="home-grid">
        <div className="home-main">
          <section aria-labelledby="qa-head">
            <h2 className="section-title" id="qa-head">
              {t('quickActions')}
            </h2>
            <div className="action-grid">
              {actions.map((a) => (
                <button key={a.title} type="button" className="action-card" onClick={a.act}>
                  <span className={`action-icon tone-${a.tone}`}>
                    <Icon name={a.icon} size={18} />
                  </span>
                  <span className="action-text">
                    <span className="action-title">{t(a.title)}</span>
                    <span className="action-body">{t(a.body)}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section aria-labelledby="recent-head">
            <div className="section-row">
              <h2 className="section-title" id="recent-head">
                {t('recentProjects')}
              </h2>
              {projects && projects.length > 0 && (
                <button type="button" className="ghost sm" onClick={() => nav.newProject()}>
                  <Icon name="plus" size={14} />
                  {t('newProject')}
                </button>
              )}
            </div>
            {projects && !projects.length && (
              <div className="card">
                <EmptyState icon="folder" title={t('noProjectsTitle')} body={t('noProjects')}>
                  <button type="button" className="primary" onClick={() => nav.newProject()}>
                    <Icon name="plus" size={15} />
                    {t('newProject')}
                  </button>
                </EmptyState>
              </div>
            )}
            <div className="project-grid">
              {recent.map((p) => (
                <ProjectCard key={p.id} p={p} onOpen={() => nav.go({ kind: 'project', id: p.id })} />
              ))}
            </div>
          </section>
        </div>

        <aside className="home-side">
          {showChecklist && (
            <section className="card checklist" aria-labelledby="gs-head">
              <div className="row">
                <h2 className="section-title grow" id="gs-head">
                  {t('gettingStarted')}
                </h2>
                <button
                  type="button"
                  className="icon-btn ghost sm"
                  onClick={dismiss}
                  aria-label={t('hideChecklist')}
                  title={t('hideChecklist')}
                >
                  <Icon name="x" size={15} />
                </button>
              </div>
              <div className="row small muted">
                <span className="grow">{t('stepsDone', { n: doneCount, total: steps.length })}</span>
              </div>
              <ProgressBar value={doneCount} max={steps.length} size="sm" label={t('gettingStarted')} />
              <ol className="gs-steps">
                {steps.map((s, i) => (
                  <li key={s.id} className={`${s.done ? 'done' : ''}${s === nextStep ? ' next' : ''}`}>
                    <span className="step-mark" aria-hidden>
                      {s.done ? <Icon name="check" size={13} /> : i + 1}
                    </span>
                    <div className="grow">
                      <div className="step-title">
                        {t(s.title)}
                        {s.done && <span className="sr-only"> ({t('stepDone')})</span>}
                      </div>
                      {s === nextStep && <div className="step-body">{t(s.body)}</div>}
                    </div>
                    {!s.done && (
                      <button
                        type="button"
                        className={s === nextStep ? 'primary sm' : 'ghost sm'}
                        onClick={s.act}
                        aria-label={`${t('stepGo')}: ${t(s.title)}`}
                      >
                        {t('stepGo')}
                      </button>
                    )}
                  </li>
                ))}
              </ol>
              {!nextStep && (
                <div className="all-done">
                  <p>{t('allSetBody')}</p>
                  <button type="button" className="primary sm" onClick={dismiss}>
                    {t('hideChecklist')}
                  </button>
                </div>
              )}
            </section>
          )}

          <section className="card usage-card" aria-labelledby="usage-head">
            <div className="row">
              <span className="card-icon">
                <Icon name="chart" size={16} />
              </span>
              <h2 className="section-title grow" id="usage-head">
                {t('usageToday')}
              </h2>
            </div>
            <div className="stat">
              <span className="stat-num">
                <bdi>{(usage?.all ?? 0).toLocaleString()}</bdi>
              </span>
              <span className="muted small">{t('charsGenerated')}</span>
            </div>
            <div className="stat-row">
              <div className="row small">
                <span className="grow">{t('byAgents')}</span>
                <bdi className="mono">
                  {(usage?.mcp ?? 0).toLocaleString()}
                  {settings ? ` / ${settings['mcp.maxCharsPerDay'].toLocaleString()}` : ''}
                </bdi>
              </div>
              <ProgressBar
                value={usage?.mcp ?? 0}
                max={settings?.['mcp.maxCharsPerDay'] ?? 1}
                size="sm"
                tone={settings && (usage?.mcp ?? 0) > settings['mcp.maxCharsPerDay'] * 0.8 ? 'warn' : 'accent'}
                label={t('byAgents')}
              />
            </div>
            <button type="button" className="link small" onClick={() => nav.go({ kind: 'settings' })}>
              {t('limitsAndKeys')}
            </button>
          </section>

          <section className="card tip-card">
            <div className="row">
              <span className="card-icon">
                <Icon name="keyboard" size={16} />
              </span>
              <h2 className="section-title grow">{t('tipTitle')}</h2>
            </div>
            <ul className="tip-list">
              <li>
                <span className="grow">{t('paletteTitle')}</span>
                <Kbd keys={mod('K')} />
              </li>
              <li>
                <span className="grow">{t('scProjectTabs')}</span>
                <Kbd keys={mod('1…9')} />
              </li>
              <li>
                <span className="grow">{t('shortcutsTitle')}</span>
                <Kbd keys="?" />
              </li>
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}

function ProjectCard({ p, onOpen }: { p: ProjectSummary; onOpen: () => void }) {
  const { t, lang } = useI18n();
  const pct = p.lineCount ? Math.round((p.approvedCount / p.lineCount) * 100) : 0;
  return (
    <button type="button" className="project-card" onClick={onOpen}>
      <div className="row">
        <span className="proj-avatar lg" aria-hidden>
          {[...p.name.trim()][0]?.toUpperCase() ?? '·'}
        </span>
        <div className="grow project-card-title">
          <span className="ellipsis strong">{p.name}</span>
          <span className="muted small">
            <bdi>{p.language}</bdi> · {t('linesCount', { n: p.lineCount })}
          </span>
        </div>
        <Icon name="chevron" size={16} className="muted" />
      </div>
      <ProgressBar value={p.approvedCount} max={p.lineCount} size="sm" label={t('approvedOf')} />
      <div className="row small">
        <span className="grow muted">
          <bdi>
            {p.approvedCount}/{p.lineCount}
          </bdi>{' '}
          {t('approved')} · <bdi>{pct}%</bdi>
        </span>
        <span className="muted">{ago(p.updatedAt, lang)}</span>
      </div>
    </button>
  );
}

/** “3 hours ago” in the UI language. */
function ago(ms: number, lang: string) {
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  const s = (ms - Date.now()) / 1000;
  const table: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['week', 604_800],
    ['day', 86_400],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [unit, sec] of table) if (Math.abs(s) >= sec) return rtf.format(Math.round(s / sec), unit);
  return rtf.format(0, 'minute');
}
