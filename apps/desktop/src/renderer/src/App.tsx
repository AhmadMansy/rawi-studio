import {
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api, type Line, type Project, type ProjectSummary, type Take } from './api.ts';
import { CommandPalette } from './CommandPalette.tsx';
import { ConnectView } from './ConnectView.tsx';
import { CrowdTab } from './CrowdTab.tsx';
import { ExportTab, ProjectTab } from './ExportTab.tsx';
import { HistoryTab, UndoButtons } from './HistoryTab.tsx';
import { Home } from './Home.tsx';
import { Icon, type IconName, Logo } from './Icons.tsx';
import { ImportTab } from './ImportTab.tsx';
import { I18n, type Lang, makeT, useI18n } from './i18n.ts';
import { LexiconTab } from './LexiconTab.tsx';
import { LibraryView } from './LibraryView.tsx';
import {
  isTyping,
  type Nav,
  NavCtx,
  type ProjectTabId,
  TAB_GROUPS,
  TAB_META,
  TAB_ORDER,
  type ThemeChoice,
  tabDigit,
  useNav,
  type View,
} from './nav.ts';
import { ReviewTab } from './ReviewTab.tsx';
import { ScriptTab } from './ScriptTab.tsx';
import { SettingsView } from './SettingsView.tsx';
import { ShortcutsDialog } from './Shortcuts.tsx';
import { StudioTab } from './StudioTab.tsx';
import { TashkeelTab } from './TashkeelTab.tsx';
import { UpdateNotice } from './Updates.tsx';
import { UsageView } from './UsageView.tsx';
import {
  cleanError,
  Field,
  Kbd,
  Modal,
  mod,
  ProgressBar,
  Ring,
  Segmented,
  ToastHost,
  useLoad,
  useToast,
} from './ui.tsx';
import { VoiceLabView } from './VoiceLabView.tsx';
import { VoiceTab } from './VoiceTab.tsx';

export function App() {
  const [lang, setLang] = useState<Lang>('ar');
  const [theme, setThemeState] = useState<ThemeChoice>('system');
  useEffect(() => {
    api.getAppSettings().then((s) => {
      setLang(s.uiLanguage);
      if (s.theme) setThemeState(s.theme);
    });
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const ctx = useMemo(
    () => ({
      lang,
      t: makeT(lang),
      setLang: (l: Lang) => {
        setLang(l);
        api.setAppSettings({ uiLanguage: l });
      },
    }),
    [lang],
  );
  const setTheme = useCallback((t: ThemeChoice) => {
    setThemeState(t);
    api.setTheme(t).catch(() => api.setAppSettings({ theme: t }));
  }, []);
  return (
    <I18n.Provider value={ctx}>
      <ToastHost>
        <Shell theme={theme} setTheme={setTheme} />
      </ToastHost>
    </I18n.Provider>
  );
}

/* ------------------------------------------------------------------- shell */

function Shell({ theme, setTheme }: { theme: ThemeChoice; setTheme: (t: ThemeChoice) => void }) {
  const { t, lang, setLang } = useI18n();
  const toast = useToast();
  const [projects, reloadProjects] = useLoad(() => api.listProjects(), []);
  const [collapsed, setCollapsed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('rawi.collapsedGroups') ?? '[]');
    } catch {
      return [];
    }
  });
  const toggleGroup = (g: string) =>
    setCollapsed((c) => {
      const next = c.includes(g) ? c.filter((x) => x !== g) : [...c, g];
      localStorage.setItem('rawi.collapsedGroups', JSON.stringify(next));
      return next;
    });
  const [view, setView] = useState<View>({ kind: 'home' });
  const [tab, setTab] = useState<ProjectTabId>('script');
  const [creating, setCreating] = useState<{ thenTab?: ProjectTabId } | null>(null);
  const [picking, setPicking] = useState<ProjectTabId | null>(null);
  const [palette, setPalette] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);

  const go = useCallback((v: View, tb?: ProjectTabId) => {
    setView(v);
    if (v.kind === 'project') setTab(tb ?? 'script');
  }, []);

  const openProjectFile = useCallback(async () => {
    try {
      const r = await api.openBundle();
      if (!r) return;
      toast(t('bundleOpened', { name: r.name, l: r.lines, t: r.takes }));
      reloadProjects();
      go({ kind: 'project', id: r.id });
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  }, [go, reloadProjects, t, toast]);

  const nav: Nav = useMemo(
    () => ({
      view,
      tab,
      go,
      setTab,
      openProjectFile,
      newProject: (thenTab) => setCreating({ thenTab }),
      pickProject: (tb) => setPicking(tb),
      openPalette: () => setPalette(true),
      openShortcuts: () => setShortcuts(true),
      theme,
      setTheme,
    }),
    [view, tab, go, openProjectFile, theme, setTheme],
  );

  // Global shortcuts. Plain keys only when the user is not typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const m = e.metaKey || e.ctrlKey;
      if (m && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
        return;
      }
      if (m && e.key === ',') {
        e.preventDefault();
        go({ kind: 'settings' });
        return;
      }
      if (m && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setCreating({});
        return;
      }
      if (m && !e.shiftKey && !e.altKey && /^[0-9]$/.test(e.key) && view.kind === 'project') {
        const i = e.key === '0' ? 9 : Number(e.key) - 1;
        const tb = TAB_ORDER[i];
        if (tb) {
          e.preventDefault();
          setTab(tb);
        }
        return;
      }
      if (m || e.altKey || isTyping(e) || document.querySelector('dialog[open]')) return;
      if (e.key === '?') {
        e.preventDefault();
        setShortcuts(true);
      } else if (e.key === '/') {
        const search = document.querySelector<HTMLInputElement>('.main input.search');
        if (search) {
          e.preventDefault();
          search.focus();
          search.select();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, view.kind]);

  const create = async (name: string) => {
    try {
      const p = await api.createProject({ name });
      const thenTab = creating?.thenTab;
      setCreating(null);
      reloadProjects();
      go({ kind: 'project', id: p.id }, thenTab);
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  const isOn = (k: View['kind'], id?: string) =>
    view.kind === k && (!id || (view.kind === 'project' && view.id === id));

  return (
    <NavCtx.Provider value={nav}>
      <div className="shell">
        <aside className="sidebar" aria-label={t('appName')}>
          <div className="brand">
            <Logo size={30} />
            <div className="brand-text">
              <div className="brand-name">{t('appName')}</div>
              <div className="brand-tag">{t('tagline')}</div>
            </div>
          </div>

          <button type="button" className="search-trigger" onClick={() => setPalette(true)}>
            <Icon name="search" size={15} />
            <span className="grow">{t('searchOrJump')}</span>
            <Kbd keys={mod('K')} />
          </button>

          <nav className="side-scroll" aria-label={t('navMain')}>
            <ul className="nav-list">
              <NavItem icon="home" label={t('navHome')} on={isOn('home')} onClick={() => go({ kind: 'home' })} />
              <NavItem
                icon="library"
                label={t('library')}
                on={isOn('library')}
                onClick={() => go({ kind: 'library' })}
              />
              <NavItem
                icon="lab"
                label={t('navVoiceLab')}
                on={isOn('voicelab')}
                onClick={() => go({ kind: 'voicelab' })}
              />
              <NavItem
                icon="plug"
                label={t('navConnect')}
                on={isOn('connect')}
                onClick={() => go({ kind: 'connect' })}
              />
              <NavItem icon="chart" label={t('navUsage')} on={isOn('usage')} onClick={() => go({ kind: 'usage' })} />
            </ul>

            <div className="nav-head">
              <span className="grow">{t('projects')}</span>
              <button
                type="button"
                className="icon-btn ghost sm"
                onClick={openProjectFile}
                aria-label={t('bundleOpen')}
                title={t('bundleOpen')}
              >
                <Icon name="folder" size={15} />
              </button>
              <button
                type="button"
                className="icon-btn ghost sm"
                onClick={() => setCreating({})}
                aria-label={t('newProject')}
                title={`${t('newProject')} (${mod('N')})`}
              >
                <Icon name="plus" size={15} />
              </button>
            </div>
            <ul className="nav-list projects">
              {groupProjects(projects ?? []).map(([g, list]) => (
                <Fragment key={g || '\u0000'}>
                  {g && (
                    <li className="nav-group">
                      <button type="button" aria-expanded={!collapsed.includes(g)} onClick={() => toggleGroup(g)}>
                        <span className={`chev${collapsed.includes(g) ? ' shut' : ''}`} aria-hidden>
                          ▾
                        </span>
                        <span className="grow ellipsis">{g}</span>
                        <span className="proj-count">
                          <bdi>{list.length}</bdi>
                        </span>
                      </button>
                    </li>
                  )}
                  {(g && collapsed.includes(g) ? list.filter((p) => isOn('project', p.id)) : list).map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        className={isOn('project', p.id) ? 'on' : ''}
                        aria-current={isOn('project', p.id) ? 'page' : undefined}
                        onClick={() => go({ kind: 'project', id: p.id })}
                        title={`${p.name} · ${p.approvedCount}/${p.lineCount}`}
                      >
                        <span className="proj-avatar" aria-hidden>
                          {initial(p.name)}
                        </span>
                        <span className="grow ellipsis">{p.name}</span>
                        <span className="proj-count">
                          <Ring value={p.approvedCount} max={p.lineCount} size={14} />
                          <bdi>
                            {p.approvedCount}/{p.lineCount}
                          </bdi>
                        </span>
                      </button>
                    </li>
                  ))}
                </Fragment>
              ))}
            </ul>
            {projects && !projects.length && (
              <button type="button" className="nav-empty" onClick={() => setCreating({})}>
                <Icon name="plus" size={14} />
                {t('createFirstProject')}
              </button>
            )}
          </nav>

          <div className="side-foot">
            <UpdateNotice />
            <JobsIndicator />
            <ul className="nav-list">
              <NavItem
                icon="settings"
                label={t('settings')}
                on={isOn('settings')}
                onClick={() => go({ kind: 'settings' })}
                hint={mod(',')}
              />
            </ul>
            <div className="foot-row">
              <Segmented
                label={t('theme')}
                iconOnly
                value={theme}
                onChange={setTheme}
                options={[
                  { value: 'system', label: t('themeSystem'), icon: 'monitor' },
                  { value: 'light', label: t('themeLight'), icon: 'sun' },
                  { value: 'dark', label: t('themeDark'), icon: 'moon' },
                ]}
              />
              <span className="grow" />
              <button
                type="button"
                className="icon-btn ghost lang-btn"
                onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}
                title={t('switchLanguage')}
                aria-label={t('switchLanguage')}
              >
                {lang === 'ar' ? 'EN' : 'ع'}
              </button>
              <button
                type="button"
                className="icon-btn ghost"
                onClick={() => setShortcuts(true)}
                title={`${t('shortcutsTitle')} (?)`}
                aria-label={t('shortcutsTitle')}
              >
                <Icon name="keyboard" size={16} />
              </button>
            </div>
          </div>
        </aside>

        <main className="main">
          {view.kind === 'home' && <Home projects={projects} reloadProjects={reloadProjects} />}
          {view.kind === 'settings' && <SettingsView />}
          {view.kind === 'library' && <LibraryView />}
          {view.kind === 'voicelab' && <VoiceLabView />}
          {view.kind === 'connect' && <ConnectView />}
          {view.kind === 'usage' && <UsageView />}
          {view.kind === 'project' && (
            <ProjectView
              key={view.id}
              id={view.id}
              onChanged={reloadProjects}
              onDeleted={() => {
                go({ kind: 'home' });
                reloadProjects();
              }}
            />
          )}
        </main>

        {creating && <NewProjectDialog onClose={() => setCreating(null)} onCreate={create} />}
        {picking && projects && (
          <PickProjectDialog
            tab={picking}
            projects={projects}
            onClose={() => setPicking(null)}
            onPick={(id) => {
              setPicking(null);
              go({ kind: 'project', id }, picking);
            }}
            onNew={() => {
              const tb = picking;
              setPicking(null);
              setCreating({ thenTab: tb });
            }}
          />
        )}
        {palette && (
          <CommandPalette
            projects={projects ?? []}
            onClose={() => setPalette(false)}
            toggleLang={() => setLang(lang === 'ar' ? 'en' : 'ar')}
          />
        )}
        {shortcuts && <ShortcutsDialog onClose={() => setShortcuts(false)} />}
      </div>
    </NavCtx.Provider>
  );
}

const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? '·';

function NavItem({
  icon,
  label,
  on,
  onClick,
  hint,
}: {
  icon: IconName;
  label: string;
  on: boolean;
  onClick: () => void;
  hint?: string;
}) {
  return (
    <li>
      <button type="button" className={on ? 'on' : ''} aria-current={on ? 'page' : undefined} onClick={onClick}>
        <Icon name={icon} size={17} />
        <span className="grow">{label}</span>
        {hint && <Kbd keys={hint} />}
      </button>
    </li>
  );
}

/** Running jobs (generation, checks, tashkeel…) from progress events, shown in the sidebar. */
function JobsIndicator() {
  const { t } = useI18n();
  const [jobs, setJobs] = useState<Record<string, { done: number; total: number; at: number }>>({});
  useEffect(() => {
    const off = window.rawi.onProgress((p) =>
      setJobs(({ [p.jobId]: _, ...rest }) =>
        p.ended ? rest : { ...rest, [p.jobId]: { done: p.done, total: p.total, at: Date.now() } },
      ),
    );
    const sweep = setInterval(() => {
      const now = Date.now();
      setJobs((j) => {
        const next = Object.fromEntries(
          Object.entries(j).filter(([, v]) => (v.done < v.total ? now - v.at < 120_000 : now - v.at < 2500)),
        );
        return Object.keys(next).length === Object.keys(j).length ? j : next;
      });
    }, 1000);
    return () => {
      off();
      clearInterval(sweep);
    };
  }, []);
  const list = Object.values(jobs);
  if (!list.length) return null;
  const done = list.reduce((s, j) => s + j.done, 0);
  const total = list.reduce((s, j) => s + j.total, 0);
  const running = list.filter((j) => j.done < j.total).length;
  return (
    <div className="jobs" role="status" aria-live="polite">
      <div className="row">
        <span className={`spinner${running ? '' : ' idle'}`} aria-hidden />
        <span className="grow small">{running ? t('jobsRunning', { n: running }) : t('jobsDone')}</span>
        <bdi className="small muted mono">
          {done}/{total}
        </bdi>
      </div>
      <ProgressBar value={done} max={total} size="sm" label={t('jobsRunning', { n: running })} />
    </div>
  );
}

function NewProjectDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (name: string) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  return (
    <Modal title={t('newProject')} icon="folder" onClose={onClose}>
      <p className="muted">{t('newProjectHint')}</p>
      <Field label={t('projectName')}>
        <input
          // biome-ignore lint/a11y/noAutofocus: modal's primary input
          autoFocus
          value={name}
          placeholder={t('projectNamePlaceholder')}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && name.trim() && onCreate(name)}
        />
      </Field>
      <div className="row end">
        <button type="button" onClick={onClose}>
          {t('cancel')}
        </button>
        <button type="button" className="primary" disabled={!name.trim()} onClick={() => onCreate(name)}>
          {t('create')}
        </button>
      </div>
    </Modal>
  );
}

function PickProjectDialog({
  tab,
  projects,
  onClose,
  onPick,
  onNew,
}: {
  tab: ProjectTabId;
  projects: ProjectSummary[];
  onClose: () => void;
  onPick: (id: string) => void;
  onNew: () => void;
}) {
  const { t } = useI18n();
  return (
    <Modal title={t('pickProjectFor', { tab: t(TAB_META[tab].label) })} icon={TAB_META[tab].icon} onClose={onClose}>
      <ul className="pick-list">
        {projects.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onPick(p.id)}>
              <span className="proj-avatar" aria-hidden>
                {initial(p.name)}
              </span>
              <span className="grow ellipsis">{p.name}</span>
              <span className="muted small">
                <bdi>
                  {p.approvedCount}/{p.lineCount}
                </bdi>
              </span>
              <Icon name="chevron" size={15} />
            </button>
          </li>
        ))}
        <li>
          <button type="button" className="pick-new" onClick={onNew}>
            <span className="proj-avatar new" aria-hidden>
              <Icon name="plus" size={14} />
            </span>
            <span className="grow">{t('newProject')}</span>
          </button>
        </li>
      </ul>
    </Modal>
  );
}

/* ------------------------------------------------------------- project view */

function ProjectView({ id, onChanged, onDeleted }: { id: string; onChanged: () => void; onDeleted: () => void }) {
  const { t } = useI18n();
  const { tab, setTab } = useNav();
  const [tick, setTick] = useState(0);
  const [project, setProject] = useState<Project>();
  const [lines, setLines] = useState<Line[]>([]);
  const [takes, setTakes] = useState<Take[]>([]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  // Counts steps back and forward: tabs with their own forms start again from the restored project.
  const [steps, setSteps] = useState(0);
  const [version, setVersion] = useState(0);
  const stepped = useCallback(() => {
    reload();
    setSteps((n) => n + 1);
  }, [reload]);
  const tabRefs = useRef<Partial<Record<ProjectTabId, HTMLButtonElement | null>>>({});

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick triggers reload
  useEffect(() => {
    Promise.all([api.getProject(id), api.getLines(id), api.takesForProject(id)]).then(([p, l, tk]) => {
      setProject(p);
      setLines(l);
      setTakes(tk);
      setVersion((n) => n + 1);
    });
    onChanged();
  }, [id, tick]);

  // Refresh when the CLI or Claude (MCP) changes the project in the background.
  useEffect(() => {
    let last = '';
    const timer = setInterval(async () => {
      const r = await api.revision(id).catch(() => '');
      if (last && r && r !== last) setTick((n) => n + 1);
      last = r;
    }, 2500);
    return () => clearInterval(timer);
  }, [id]);

  const characters = useMemo(
    () => [...new Set(lines.map((l) => l.character).filter((c): c is string => Boolean(c)))],
    [lines],
  );
  const counts = useMemo(() => {
    const c = { draft: 0, generated: 0, approved: 0, failed: 0 };
    for (const l of lines) c[l.status]++;
    return c;
  }, [lines]);

  if (!project)
    return (
      <div className="page">
        <div className="skeleton title" />
        <div className="skeleton bar" />
        <div className="skeleton block" />
      </div>
    );

  const onTabKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const rtl = document.documentElement.dir === 'rtl';
    const step =
      e.key === 'ArrowRight' ? (rtl ? -1 : 1) : e.key === 'ArrowLeft' ? (rtl ? 1 : -1) : e.key === 'Home' ? -99 : 0;
    const end = e.key === 'End';
    if (!step && !end) return;
    e.preventDefault();
    const i = TAB_ORDER.indexOf(tab);
    const n = TAB_ORDER.length;
    const next = TAB_ORDER[end ? n - 1 : step === -99 ? 0 : (i + step + n) % n] ?? 'script';
    setTab(next);
    tabRefs.current[next]?.focus();
  };

  const v = project.settings.voicing;
  const pct = lines.length ? Math.round((counts.approved / lines.length) * 100) : 0;

  return (
    <div className="page project-page">
      <header className="project-head">
        <div className="project-title">
          <h1>{project.name}</h1>
          <div className="meta-chips">
            <span className="meta-chip" title={t('projectLanguage')}>
              <Icon name="globe" size={13} />
              <bdi>{project.language}</bdi>
            </span>
            <button type="button" className="meta-chip" title={t('defaultVoice')} onClick={() => setTab('voice')}>
              <Icon name="mic" size={13} />
              <bdi>
                {v.provider} · {v.voice || '—'}
              </bdi>
            </button>
            {project.mcpEnabled && (
              <span className="meta-chip" title={t('mcpOnHint')}>
                <Icon name="plug" size={13} />
                {t('mcpOn')}
              </span>
            )}
          </div>
        </div>
        <UndoButtons projectId={id} version={version} onChanged={stepped} />
        <div className="project-progress">
          <div className="row">
            <span className="progress-num">
              <bdi>
                {counts.approved}/{lines.length}
              </bdi>
            </span>
            <span className="muted small grow">{t('approvedOf')}</span>
            <span className="small strong">
              <bdi>{pct}%</bdi>
            </span>
          </div>
          <ProgressBar value={counts.approved} max={lines.length} label={t('approvedOf')} />
          <div className="status-counts">
            {(['draft', 'generated', 'approved', 'failed'] as const).map((s) => (
              <span key={s} className={`count ${s}`}>
                <span className="dot" aria-hidden />
                {t(`status_${s}`)} <bdi>{counts[s]}</bdi>
              </span>
            ))}
          </div>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label={project.name}>
        {TAB_GROUPS.map((g) => (
          <div key={g.id} className="tab-group" role="presentation" data-group={t(g.label)}>
            {g.tabs.map((k) => (
              <button
                key={k}
                ref={(el) => {
                  tabRefs.current[k] = el;
                }}
                type="button"
                role="tab"
                id={`tab-${k}`}
                aria-selected={tab === k}
                aria-controls="tab-panel"
                tabIndex={tab === k ? 0 : -1}
                className={tab === k ? 'on' : ''}
                onClick={() => setTab(k)}
                onKeyDown={onTabKey}
                title={`${t(TAB_META[k].label)} · ${t(g.label)}${tabDigit(k) ? ` (${mod(tabDigit(k))})` : ''}`}
              >
                <Icon name={TAB_META[k].icon} size={15} />
                <span>{t(TAB_META[k].label)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>

      <div className="tab-panel" role="tabpanel" id="tab-panel" aria-labelledby={`tab-${tab}`}>
        {tab === 'script' && <ScriptTab project={project} lines={lines} takes={takes} reload={reload} />}
        {tab === 'tashkeel' && <TashkeelTab key={steps} project={project} lines={lines} reload={reload} />}
        {tab === 'voice' && (
          <VoiceTab key={`${steps}-${project.id}`} project={project} characters={characters} onSaved={reload} />
        )}
        {tab === 'studio' && <StudioTab project={project} lines={lines} reload={reload} />}
        {tab === 'import' && (
          <ImportTab
            project={project}
            onDone={() => {
              reload();
              setTab('script');
            }}
          />
        )}
        {tab === 'review' && <ReviewTab project={project} reload={reload} />}
        {tab === 'lexicon' && <LexiconTab key={steps} project={project} />}
        {tab === 'export' && <ExportTab key={steps} project={project} onSaved={reload} />}
        {tab === 'crowd' && <CrowdTab project={project} reload={reload} />}
        {tab === 'project' && <ProjectTab key={steps} project={project} onSaved={reload} onDeleted={onDeleted} />}
        {tab === 'history' && <HistoryTab project={project} version={version} reload={stepped} />}
      </div>
    </div>
  );
}

/** Ungrouped projects first, then each group (A–Z); order inside a group is kept (most recent first). */
function groupProjects(list: ProjectSummary[]): [string, ProjectSummary[]][] {
  const map = new Map<string, ProjectSummary[]>();
  for (const p of list) {
    const g = p.settings.group?.trim() ?? '';
    map.set(g, [...(map.get(g) ?? []), p]);
  }
  return [...map].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
}
