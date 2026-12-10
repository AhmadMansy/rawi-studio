import { createContext, useContext } from 'react';
import type { IconName } from './Icons.tsx';
import type { Key } from './i18n.ts';

/* Where the app is, and how any screen moves somewhere else (sidebar, Home, palette, shortcuts). */

export type View =
  | { kind: 'home' }
  | { kind: 'project'; id: string }
  | { kind: 'library' }
  | { kind: 'voicelab' }
  | { kind: 'connect' }
  | { kind: 'settings' };

export type ProjectTabId =
  | 'script'
  | 'import'
  | 'tashkeel'
  | 'lexicon'
  | 'voice'
  | 'studio'
  | 'review'
  | 'crowd'
  | 'export'
  | 'project';

export type ThemeChoice = 'system' | 'light' | 'dark';

/** Project tabs in four steps of the work: write, voice, check, ship. Order = Cmd/Ctrl+1…9, 0. */
export const TAB_GROUPS: { id: 'write' | 'voice' | 'check' | 'ship'; label: Key; tabs: ProjectTabId[] }[] = [
  { id: 'write', label: 'groupWrite', tabs: ['script', 'import', 'tashkeel', 'lexicon'] },
  { id: 'voice', label: 'groupVoice', tabs: ['voice', 'studio'] },
  { id: 'check', label: 'groupCheck', tabs: ['review', 'crowd'] },
  { id: 'ship', label: 'groupShip', tabs: ['export', 'project'] },
];

export const TAB_ORDER: ProjectTabId[] = TAB_GROUPS.flatMap((g) => g.tabs);

export const TAB_META: Record<ProjectTabId, { label: Key; icon: IconName }> = {
  script: { label: 'tabScript', icon: 'script' },
  import: { label: 'tabImport', icon: 'import' },
  tashkeel: { label: 'tabTashkeel', icon: 'tashkeel' },
  lexicon: { label: 'tabLexicon', icon: 'lexicon' },
  voice: { label: 'tabVoice', icon: 'mic' },
  studio: { label: 'tabStudio', icon: 'studio' },
  review: { label: 'tabReview', icon: 'review' },
  crowd: { label: 'tabCrowd', icon: 'crowd' },
  export: { label: 'tabExport', icon: 'export' },
  project: { label: 'tabProject', icon: 'folder' },
};

/** Shortcut digit for a tab: 1…9, then 0. */
export const tabDigit = (tab: ProjectTabId) => {
  const i = TAB_ORDER.indexOf(tab);
  return i < 9 ? String(i + 1) : '0';
};

export interface Nav {
  view: View;
  tab: ProjectTabId;
  go: (view: View, tab?: ProjectTabId) => void;
  setTab: (tab: ProjectTabId) => void;
  /** Opens the new-project dialog; the new project opens on `thenTab`. */
  newProject: (thenTab?: ProjectTabId) => void;
  /** Asks which project to open on `tab` (or creates one when there is none). */
  pickProject: (tab: ProjectTabId) => void;
  openPalette: () => void;
  openShortcuts: () => void;
  theme: ThemeChoice;
  setTheme: (t: ThemeChoice) => void;
}

export const NavCtx = createContext<Nav>({
  view: { kind: 'home' },
  tab: 'script',
  go: () => {},
  setTab: () => {},
  newProject: () => {},
  pickProject: () => {},
  openPalette: () => {},
  openShortcuts: () => {},
  theme: 'system',
  setTheme: () => {},
});

export const useNav = () => useContext(NavCtx);

/** The theme in effect (system resolved). */
export const effectiveTheme = (t: ThemeChoice): 'light' | 'dark' =>
  t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;

/** True while the user is typing (shortcuts with plain keys must not fire). */
export const isTyping = (e: Event) => {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
};
