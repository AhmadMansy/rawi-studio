import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectSummary } from './api.ts';
import { Icon, type IconName } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { effectiveTheme, TAB_GROUPS, TAB_META, tabDigit, useNav } from './nav.ts';
import { Kbd, mod } from './ui.tsx';

interface Command {
  id: string;
  group: string;
  label: string;
  icon: IconName;
  hint?: string;
  keywords?: string;
  shortcut?: string;
  run: () => void;
}

/** Lower-case, no Arabic diacritics or tatweel, unified alef forms: so “مشروع” finds “مَشْرُوع”. */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');

/** Cmd/Ctrl+K: search projects, jump to views and tabs, run actions. */
export function CommandPalette({
  projects,
  onClose,
  toggleLang,
}: {
  projects: ProjectSummary[];
  onClose: () => void;
  toggleLang: () => void;
}) {
  const { t } = useI18n();
  const nav = useNav();
  const ref = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const commands = useMemo(() => {
    const out: Command[] = [];
    const current =
      nav.view.kind === 'project'
        ? projects.find((p) => nav.view.kind === 'project' && p.id === nav.view.id)
        : undefined;
    const gNav = t('paletteNavigate');
    out.push(
      { id: 'home', group: gNav, label: t('navHome'), icon: 'home', run: () => nav.go({ kind: 'home' }) },
      { id: 'library', group: gNav, label: t('library'), icon: 'library', run: () => nav.go({ kind: 'library' }) },
      { id: 'lab', group: gNav, label: t('navVoiceLab'), icon: 'lab', run: () => nav.go({ kind: 'voicelab' }) },
      {
        id: 'connect',
        group: gNav,
        label: t('navConnect'),
        icon: 'plug',
        keywords: 'mcp api webhook claude agent',
        run: () => nav.go({ kind: 'connect' }),
      },
      {
        id: 'usage',
        group: gNav,
        label: t('navUsage'),
        icon: 'chart',
        keywords: 'cost price budget quota requests billing',
        run: () => nav.go({ kind: 'usage' }),
      },
      {
        id: 'settings',
        group: gNav,
        label: t('settings'),
        icon: 'settings',
        keywords: 'keys api preferences',
        shortcut: mod(','),
        run: () => nav.go({ kind: 'settings' }),
      },
    );
    if (current) {
      const g = t('paletteInProject', { name: current.name });
      for (const grp of TAB_GROUPS)
        for (const k of grp.tabs)
          out.push({
            id: `tab-${k}`,
            group: g,
            label: t(TAB_META[k].label),
            hint: t(grp.label),
            icon: TAB_META[k].icon,
            shortcut: tabDigit(k) ? mod(tabDigit(k)) : undefined,
            run: () => nav.setTab(k),
          });
    }
    const gProj = t('projects');
    for (const p of projects)
      out.push({
        id: `p-${p.id}`,
        group: gProj,
        label: p.name,
        hint: `${p.approvedCount}/${p.lineCount}`,
        icon: 'folder',
        run: () => nav.go({ kind: 'project', id: p.id }),
      });
    const gAct = t('paletteActions');
    const dark = effectiveTheme(nav.theme) === 'dark';
    out.push(
      {
        id: 'new',
        group: gAct,
        label: t('newProject'),
        icon: 'plus',
        shortcut: mod('N'),
        run: () => nav.newProject(),
      },
      {
        id: 'open-file',
        group: gAct,
        label: t('bundleOpen'),
        icon: 'folder',
        keywords: 'rawi bundle backup',
        run: () => nav.openProjectFile(),
      },
      {
        id: 'import',
        group: gAct,
        label: t('qaImportTitle'),
        icon: 'import',
        run: () => nav.pickProject('import'),
      },
      {
        id: 'dub',
        group: gAct,
        label: t('qaDubTitle'),
        icon: 'video',
        run: () => nav.pickProject('studio'),
      },
      {
        id: 'sounds',
        group: gAct,
        label: t('soundsSuggest'),
        icon: 'sfx',
        keywords: 'sfx sound effects music مؤثرات',
        run: () => nav.pickProject('script'),
      },
      {
        id: 'models',
        group: gNav,
        label: t('modelsTitle'),
        icon: 'bolt',
        keywords: 'local offline whisper download نماذج',
        run: () => {
          nav.go({ kind: 'settings' });
          // The section appears once its list has loaded.
          let tries = 0;
          const timer = setInterval(() => {
            const el = document.getElementById('audio-models');
            el?.scrollIntoView();
            if (el || ++tries > 20) clearInterval(timer);
          }, 100);
        },
      },
      {
        id: 'theme',
        group: gAct,
        label: dark ? t('switchToLight') : t('switchToDark'),
        icon: dark ? 'sun' : 'moon',
        keywords: 'theme dark light appearance',
        run: () => nav.setTheme(dark ? 'light' : 'dark'),
      },
      {
        id: 'theme-system',
        group: gAct,
        label: t('useSystemTheme'),
        icon: 'monitor',
        keywords: 'theme system appearance',
        run: () => nav.setTheme('system'),
      },
      {
        id: 'lang',
        group: gAct,
        label: t('switchLanguage'),
        icon: 'globe',
        keywords: 'language arabic english لغة',
        run: toggleLang,
      },
      {
        id: 'keys',
        group: gAct,
        label: t('shortcutsTitle'),
        icon: 'keyboard',
        shortcut: '?',
        run: () => nav.openShortcuts(),
      },
    );
    return out;
  }, [nav, projects, t, toggleLang]);

  const shown = useMemo(() => {
    const words = norm(q).split(/\s+/).filter(Boolean);
    if (!words.length) return commands;
    return commands.filter((c) => {
      const hay = norm(`${c.label} ${c.hint ?? ''} ${c.group} ${c.keywords ?? ''}`);
      return words.every((w) => hay.includes(w));
    });
  }, [commands, q]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll the newly selected option into view
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };

  let lastGroup = '';
  return (
    <dialog ref={ref} className="palette" aria-label={t('paletteTitle')} onClose={onClose} onCancel={onClose}>
      <div className="palette-input">
        <Icon name="search" size={18} />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={shown[sel] ? `cmd-${shown[sel].id}` : undefined}
          aria-autocomplete="list"
          placeholder={t('palettePlaceholder')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(shown.length - 1, s + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(shown[sel]);
            }
          }}
        />
        <Kbd keys="Esc" />
      </div>
      <div className="palette-list" id="palette-list" role="listbox" ref={listRef} aria-label={t('paletteTitle')}>
        {shown.map((c, i) => {
          const head = c.group !== lastGroup ? c.group : null;
          lastGroup = c.group;
          return (
            <div key={c.id} role="presentation">
              {head && (
                <div className="palette-group" role="presentation">
                  {head}
                </div>
              )}
              {/* biome-ignore lint/a11y/useFocusableInteractive: focus stays in the input (aria-activedescendant) */}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled by the input */}
              <div
                id={`cmd-${c.id}`}
                role="option"
                aria-selected={i === sel}
                className={`palette-item${i === sel ? ' on' : ''}`}
                onMouseMove={() => i !== sel && setSel(i)}
                onClick={() => run(c)}
              >
                <Icon name={c.icon} size={16} />
                <span className="grow ellipsis">{c.label}</span>
                {c.hint && (
                  <span className="muted small">
                    <bdi>{c.hint}</bdi>
                  </span>
                )}
                {c.shortcut && <Kbd keys={c.shortcut} />}
              </div>
            </div>
          );
        })}
        {!shown.length && <p className="palette-empty muted">{t('paletteNothing', { q })}</p>}
      </div>
      <footer className="palette-foot">
        <span>
          <Kbd keys="↑" /> <Kbd keys="↓" /> {t('paletteMove')}
        </span>
        <span>
          <Kbd keys="↵" /> {t('paletteOpen')}
        </span>
        <span>
          <Kbd keys="Esc" /> {t('close')}
        </span>
      </footer>
    </dialog>
  );
}
