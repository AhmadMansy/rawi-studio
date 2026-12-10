import { useState } from 'react';
import { api, type Project } from './api.ts';
import { Icon } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { cleanError, Field, useLoad, useToast } from './ui.tsx';

export function LexiconTab({ project }: { project: Project }) {
  const { t } = useI18n();
  const toast = useToast();
  const [entries, reload] = useLoad(() => api.listLexicon(project.id), [project.id]);
  const [word, setWord] = useState('');
  const [replacement, setReplacement] = useState('');
  const [ipa, setIpa] = useState('');
  const [note, setNote] = useState('');
  const [global, setGlobal] = useState(false);

  const add = async () => {
    try {
      await api.addLexiconEntry({
        projectId: global ? null : project.id,
        word,
        replacement: replacement || undefined,
        phoneme: ipa || undefined,
        note: note || undefined,
      });
      setWord('');
      setReplacement('');
      setIpa('');
      setNote('');
      reload();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  return (
    <div className="tab-body">
      <section className="card">
        <p className="muted">{t('lexiconHint')}</p>
        <div className="grid4 lexicon-form">
          <Field label={t('word')}>
            <input dir="auto" className="arabic-big" value={word} onChange={(e) => setWord(e.target.value)} />
          </Field>
          <Field label={t('replacement')}>
            <input
              dir="auto"
              className="arabic-big"
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
            />
          </Field>
          <Field label={t('ipa')} hint={t('ipaHint')}>
            <input
              dir="ltr"
              className="mono"
              value={ipa}
              placeholder="raːwiː"
              onChange={(e) => setIpa(e.target.value)}
            />
          </Field>
          <Field label={t('note')}>
            <input value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Field label="&nbsp;">
            <div className="row">
              <select value={global ? 'g' : 'p'} onChange={(e) => setGlobal(e.target.value === 'g')}>
                <option value="p">{t('thisProject')}</option>
                <option value="g">{t('global')}</option>
              </select>
              <button
                type="button"
                className="primary"
                disabled={!word.trim() || (!replacement.trim() && !ipa.trim())}
                onClick={add}
              >
                {t('add')}
              </button>
            </div>
          </Field>
        </div>
        <table className="lines">
          <tbody>
            {entries?.map((e) => (
              <tr key={e.id}>
                <td dir="auto" className="arabic-big">
                  {e.word}
                </td>
                <td className="muted">
                  <Icon name="arrow" size={14} />
                </td>
                <td dir="auto" className="arabic-big">
                  {e.replacement || <span className="muted small">{t('keepsWord')}</span>}
                </td>
                <td dir="ltr" className="mono small">
                  {e.phoneme ? `/${e.phoneme}/` : ''}
                </td>
                <td className="muted">{e.note}</td>
                <td className="muted small">{e.projectId ? t('thisProject') : t('global')}</td>
                <td>
                  <button
                    type="button"
                    className="icon-btn ghost danger"
                    aria-label={t('delete')}
                    title={t('delete')}
                    onClick={() => api.deleteLexiconEntry(e.id).then(reload)}
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
