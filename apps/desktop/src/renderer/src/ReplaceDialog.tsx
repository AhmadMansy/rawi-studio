import { useEffect, useMemo, useState } from 'react';
import { api, type Project } from './api.ts';
import { ChangeList } from './Diff.tsx';
import { Icon } from './Icons.tsx';
import { type Key, useI18n } from './i18n.ts';
import { cleanError, Field, Modal, useToast } from './ui.tsx';

type Plan = Awaited<ReturnType<typeof api.planReplace>>;
type FieldName = Plan['matches'][number]['field'];
const FIELDS: FieldName[] = ['text', 'tashkeel', 'character', 'style', 'notes', 'section'];
const SHOWN = 80;

/** Find and replace over the script, with every change shown before it is made. */
export function ReplaceDialog({
  project,
  selected,
  onClose,
  onDone,
}: {
  project: Project;
  selected: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [fields, setFields] = useState<FieldName[]>(['text', 'tashkeel']);
  const [wholeWord, setWhole] = useState(false);
  const [matchCase, setCase] = useState(false);
  const [ignoreMarks, setMarks] = useState(true);
  const [onlySelected, setOnly] = useState(selected.length > 0);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);

  const opts = useMemo(
    () => ({
      find,
      replace,
      fields,
      wholeWord,
      matchCase,
      ignoreMarks,
      ...(onlySelected && selected.length ? { keys: selected } : {}),
    }),
    [find, replace, fields, wholeWord, matchCase, ignoreMarks, onlySelected, selected],
  );
  useEffect(() => {
    let alive = true;
    if (!opts.find || !opts.fields.length) {
      setPlan(null);
      return;
    }
    const id = setTimeout(() => {
      api
        .planReplace(project.id, opts)
        .then((p) => alive && setPlan(p))
        .catch(() => alive && setPlan(null));
    }, 200);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [project.id, opts]);

  const run = async () => {
    setBusy(true);
    try {
      const r = await api.replaceInLines(project.id, opts);
      toast(t('replaceDone', { n: r.count }));
      onDone();
      onClose();
    } catch (e) {
      toast(cleanError(e), 'error');
      setBusy(false);
    }
  };

  const check = (label: Key, value: boolean, set: (v: boolean) => void, vars?: Record<string, number>) => (
    <label className="check">
      <input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} />
      {t(label, vars)}
    </label>
  );
  return (
    <Modal title={t('replaceTitle')} icon="search" onClose={onClose} wide>
      <div className="grid2">
        <Field label={t('replaceFind')}>
          <input
            // biome-ignore lint/a11y/noAutofocus: modal's primary input
            autoFocus
            dir="auto"
            value={find}
            onChange={(e) => setFind(e.target.value)}
          />
        </Field>
        <Field label={t('replaceWith')}>
          <input dir="auto" value={replace} onChange={(e) => setReplace(e.target.value)} />
        </Field>
      </div>
      <fieldset className="chips">
        <legend className="field-label">{t('replaceIn')}</legend>
        {FIELDS.map((f) => (
          <button
            key={f}
            type="button"
            className={`chip${fields.includes(f) ? ' on' : ''}`}
            aria-pressed={fields.includes(f)}
            onClick={() => setFields(fields.includes(f) ? fields.filter((x) => x !== f) : [...fields, f])}
          >
            {t(`field_${f}`)}
          </button>
        ))}
      </fieldset>
      <div className="row wrap replace-options">
        {check('replaceWhole', wholeWord, setWhole)}
        {check('replaceMarks', ignoreMarks, setMarks)}
        {check('replaceCase', matchCase, setCase)}
        {selected.length > 0 && check('replaceOnlySelected', onlySelected, setOnly, { n: selected.length })}
      </div>
      {plan && (
        <>
          <p className="strong" role="status">
            {plan.count ? t('replaceCount', { n: plan.count, l: plan.lines }) : t('replaceNone')}
          </p>
          {plan.quran.length > 0 && (
            <p className="warn">
              {t('replaceQuran', { keys: plan.quran.slice(0, 10).join(lang === 'ar' ? '، ' : ', ') })}
            </p>
          )}
          {plan.count > 0 && (
            <div className="scroll-area">
              <ChangeList
                changes={plan.matches.slice(0, SHOWN).map((m) => ({
                  entity: 'line',
                  id: `${m.key}-${m.field}`,
                  key: m.key,
                  op: 'edit',
                  fields: [{ field: m.field, before: m.before, after: m.after }],
                }))}
                total={plan.matches.length}
              />
            </div>
          )}
        </>
      )}
      <p className="muted small">{t('replaceApprovalHint')}</p>
      <div className="row end">
        <button type="button" onClick={onClose}>
          {t('cancel')}
        </button>
        <button type="button" className="primary" disabled={!plan?.count || busy} onClick={run}>
          <Icon name="check" size={15} />
          {t('replaceRun', { n: plan?.count ?? 0 })}
        </button>
      </div>
    </Modal>
  );
}
