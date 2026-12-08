import { useEffect, useMemo, useState } from 'react';
import { api, type Project } from './api.ts';
import { CrowdTab } from './CrowdTab.tsx';
import { ExportTab, ProjectTab } from './ExportTab.tsx';
import { ImportTab } from './ImportTab.tsx';
import { I18n, type Lang, makeT, useI18n } from './i18n.ts';
import { LexiconTab } from './LexiconTab.tsx';
import { LibraryView } from './LibraryView.tsx';
import { ReviewTab } from './ReviewTab.tsx';
import { ScriptTab } from './ScriptTab.tsx';
import { SettingsView } from './SettingsView.tsx';
import { TashkeelTab } from './TashkeelTab.tsx';
import { cleanError, Field, Modal, ToastHost, useLoad, useToast } from './ui.tsx';
import { VoiceTab } from './VoiceTab.tsx';

export function App() {
  const [lang, setLang] = useState<Lang>('ar');
  useEffect(() => {
    api.getAppSettings().then((s) => setLang(s.uiLanguage));
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);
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
  return (
    <I18n.Provider value={ctx}>
      <ToastHost>
        <Shell />
      </ToastHost>
    </I18n.Provider>
  );
}

function Shell() {
  const { t, lang, setLang } = useI18n();
  const toast = useToast();
  const [projects, reloadProjects] = useLoad(() => api.listProjects(), []);
  const [view, setView] = useState<{ kind: 'project'; id: string } | { kind: 'settings' } | { kind: 'library' } | null>(
    null,
  );
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');

  useEffect(() => {
    if (!view && projects?.[0]) setView({ kind: 'project', id: projects[0].id });
  }, [projects, view]);

  const create = async () => {
    try {
      const p = await api.createProject({ name });
      setCreating(false);
      setName('');
      reloadProjects();
      setView({ kind: 'project', id: p.id });
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  return (
    <div className="shell">
      <nav className="sidebar">
        <div className="brand">
          <span className="logo" aria-hidden>
            ر
          </span>
          <div>
            <div className="brand-name">{t('appName')}</div>
            <div className="muted small">{t('tagline')}</div>
          </div>
        </div>
        <div className="side-head">
          <span>{t('projects')}</span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setCreating(true)}
            aria-label={t('newProject')}
            title={t('newProject')}
          >
            +
          </button>
        </div>
        <ul className="project-list">
          {projects?.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className={view?.kind === 'project' && view.id === p.id ? 'on' : ''}
                onClick={() => setView({ kind: 'project', id: p.id })}
              >
                <span className="grow">{p.name}</span>
                <span className="muted small">
                  {p.approvedCount}/{p.lineCount}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {projects && !projects.length && <p className="muted small pad">{t('noProjects')}</p>}
        <span className="grow" />
        <ul className="project-list side-links">
          <li>
            <button
              type="button"
              className={view?.kind === 'library' ? 'on' : ''}
              onClick={() => setView({ kind: 'library' })}
            >
              <span aria-hidden>🎙</span> <span className="grow">{t('library')}</span>
            </button>
          </li>
        </ul>
        <div className="side-foot">
          <button
            type="button"
            className={view?.kind === 'settings' ? 'on' : ''}
            onClick={() => setView({ kind: 'settings' })}
          >
            ⚙ {t('settings')}
          </button>
          <button type="button" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')} title={t('language')}>
            {lang === 'ar' ? 'EN' : 'ع'}
          </button>
        </div>
      </nav>
      <main className="main">
        {view?.kind === 'settings' && <SettingsView />}
        {view?.kind === 'library' && <LibraryView />}
        {view?.kind === 'project' && (
          <ProjectView
            key={view.id}
            id={view.id}
            onChanged={reloadProjects}
            onDeleted={() => {
              setView(null);
              reloadProjects();
            }}
          />
        )}
        {!view && <p className="empty">{t('pickProject')}</p>}
      </main>
      {creating && (
        <Modal title={t('newProject')} onClose={() => setCreating(false)}>
          <Field label={t('projectName')}>
            <input
              // biome-ignore lint/a11y/noAutofocus: modal's primary input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && name.trim() && create()}
            />
          </Field>
          <div className="row end">
            <button type="button" onClick={() => setCreating(false)}>
              {t('cancel')}
            </button>
            <button type="button" className="primary" disabled={!name.trim()} onClick={create}>
              {t('create')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

type Tab = 'script' | 'tashkeel' | 'voice' | 'review' | 'import' | 'lexicon' | 'export' | 'crowd' | 'project';

function ProjectView({ id, onChanged, onDeleted }: { id: string; onChanged: () => void; onDeleted: () => void }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>('script');
  const [tick, setTick] = useState(0);
  const [project, setProject] = useState<Project>();
  const [lines, setLines] = useState<Awaited<ReturnType<typeof api.getLines>>>([]);
  const [takes, setTakes] = useState<Awaited<ReturnType<typeof api.takesForProject>>>([]);
  const reload = () => setTick((n) => n + 1);

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick triggers reload
  useEffect(() => {
    Promise.all([api.getProject(id), api.getLines(id), api.takesForProject(id)]).then(([p, l, tk]) => {
      setProject(p);
      setLines(l);
      setTakes(tk);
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
  if (!project) return <p className="empty">{t('loading')}</p>;

  const tabs: [Tab, string][] = [
    ['script', t('tabScript')],
    ['tashkeel', t('tabTashkeel')],
    ['voice', t('tabVoice')],
    ['import', t('tabImport')],
    ['review', t('tabReview')],
    ['lexicon', t('tabLexicon')],
    ['export', t('tabExport')],
    ['crowd', t('tabCrowd')],
    ['project', t('tabProject')],
  ];

  return (
    <div className="page">
      <header className="page-head">
        <h1>{project.name}</h1>
        <span className="muted">
          <bdi>{project.settings.voicing.provider}</bdi> · <bdi>{project.settings.voicing.voice}</bdi> ·{' '}
          <bdi>
            {lines.length} {t('lines')}
          </bdi>
        </span>
      </header>
      <div className="tabs" role="tablist">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className={tab === k ? 'on' : ''}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'script' && <ScriptTab project={project} lines={lines} takes={takes} reload={reload} />}
      {tab === 'tashkeel' && <TashkeelTab project={project} lines={lines} reload={reload} />}
      {tab === 'voice' && <VoiceTab project={project} characters={characters} onSaved={reload} />}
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
      {tab === 'lexicon' && <LexiconTab project={project} />}
      {tab === 'export' && <ExportTab project={project} onSaved={reload} />}
      {tab === 'crowd' && <CrowdTab project={project} reload={reload} />}
      {tab === 'project' && <ProjectTab project={project} onSaved={reload} onDeleted={onDeleted} />}
    </div>
  );
}
