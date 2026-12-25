import { useI18n } from './i18n.ts';
import { TAB_META, TAB_ORDER, tabDigit } from './nav.ts';
import { Kbd, Modal, mod } from './ui.tsx';

/** The “?” overlay: every keyboard shortcut in the app. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const groups: { title: string; items: [string, string][] }[] = [
    {
      title: t('scGeneral'),
      items: [
        [mod('K'), t('paletteTitle')],
        [mod('N'), t('newProject')],
        [mod(','), t('settings')],
        [mod('Z'), t('undo')],
        [mod('Shift+Z'), t('redo')],
        ['?', t('shortcutsTitle')],
        ['/', t('scFocusSearch')],
        ['Esc', t('scClose')],
      ],
    },
    {
      title: t('scProjectTabs'),
      items: TAB_ORDER.filter(tabDigit).map((k) => [mod(tabDigit(k)), t(TAB_META[k].label)]),
    },
    {
      title: t('scLists'),
      items: [
        ['←→', t('scTabsArrows')],
        ['Enter', t('scOpenLine')],
        ['Space', t('scToggle')],
      ],
    },
  ];
  return (
    <Modal title={t('shortcutsTitle')} icon="keyboard" onClose={onClose} wide>
      <div className="shortcut-grid">
        {groups.map((g) => (
          <section key={g.title}>
            <h4>{g.title}</h4>
            <dl className="shortcut-list">
              {g.items.map(([k, label]) => (
                <div key={`${k}-${label}`}>
                  <dt>{label}</dt>
                  <dd>
                    <Kbd keys={k} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
