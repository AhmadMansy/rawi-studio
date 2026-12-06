import { useEffect, useState } from 'react';
import { api, type Project } from './api.ts';
import { useI18n } from './i18n.ts';
import { cleanError, Field, useToast } from './ui.tsx';

type Format = 'auto' | 'text' | 'csv' | 'tsv' | 'json' | 'yaml' | 'srt' | 'markdown';
const FIELDS = ['key', 'text', 'character', 'style', 'notes'] as const;

export function ImportTab({ project, onDone }: { project: Project; onDone: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [content, setContent] = useState('');
  const [fileName, setFileName] = useState<string>();
  const [format, setFormat] = useState<Format>('auto');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ key: string; text: string; character?: string; style?: string }[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!content.trim()) {
      setPreview([]);
      setError(null);
      return;
    }
    const id = setTimeout(() => {
      const m = Object.fromEntries(Object.entries(mapping).filter(([, v]) => v));
      api
        .previewImport(content, format, m, fileName)
        .then((p) => {
          setPreview(p);
          setError(null);
        })
        .catch((e) => setError(cleanError(e)));
    }, 250);
    return () => clearTimeout(id);
  }, [content, format, mapping, fileName]);

  const open = async () => {
    const f = await api.pickTextFile();
    if (f) {
      setContent(f.content);
      setFileName(f.name);
    }
  };

  const doImport = async () => {
    try {
      const m = Object.fromEntries(Object.entries(mapping).filter(([, v]) => v));
      const r = await api.importScript(project.id, content, { format, mapping: m, fileName });
      toast(t('importDone', r));
      setContent('');
      setFileName(undefined);
      onDone();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  const importAudio = async () => {
    const dir = await api.pickFolder();
    if (!dir) return;
    try {
      toast(t('loading'), 'info');
      const r = await api.importAudioFolder(project.id, dir);
      toast(t('importAudioDone', r));
      onDone();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  return (
    <div className="tab-body">
      <section className="card">
        <div className="row">
          <h3 className="grow">{t('importText')}</h3>
          <button type="button" onClick={open}>
            {t('openFile')}
          </button>
        </div>
        <p className="muted">{t('formatsHint')}</p>
        <textarea
          className="mono"
          dir="auto"
          rows={10}
          value={content}
          placeholder={'greeting: مَرْحَبًا\n[Narrator] كَانَ يَا مَا كَانَ…'}
          onChange={(e) => {
            setContent(e.target.value);
            setFileName(undefined);
          }}
        />
        <div className="grid3">
          <Field label={t('format')}>
            <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
              <option value="auto">{t('auto')}</option>
              {['text', 'csv', 'tsv', 'json', 'yaml', 'srt', 'markdown'].map((f) => (
                <option key={f} value={f}>
                  {f.toUpperCase()}
                </option>
              ))}
            </select>
          </Field>
          {fileName && (
            <Field label="File">
              <input readOnly value={fileName} />
            </Field>
          )}
        </div>
        <details>
          <summary>{t('mapping')}</summary>
          <p className="muted">{t('mappingHint')}</p>
          <div className="grid3">
            {FIELDS.map((f) => (
              <Field key={f} label={t(f)}>
                <input
                  dir="ltr"
                  value={mapping[f] ?? ''}
                  placeholder={f}
                  onChange={(e) => setMapping({ ...mapping, [f]: e.target.value })}
                />
              </Field>
            ))}
          </div>
        </details>
        {error && <p className="warn">{error}</p>}
        {preview.length > 0 && (
          <>
            <h4>
              {t('preview')} ({preview.length})
            </h4>
            <div className="table-wrap short">
              <table className="lines">
                <tbody>
                  {preview.slice(0, 50).map((l, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: keys may repeat in an unsaved preview
                    <tr key={`${l.key}-${i}`}>
                      <td className="c-key mono">{l.key}</td>
                      <td dir="auto">{l.text}</td>
                      <td>{l.character}</td>
                      <td className="muted">{l.style}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row end">
              <button type="button" className="primary" onClick={doImport}>
                {t('importLines', { n: preview.length })}
              </button>
            </div>
          </>
        )}
      </section>
      <section className="card">
        <h3>{t('importAudio')}</h3>
        <p className="muted">{t('importAudioHint')}</p>
        <button type="button" onClick={importAudio}>
          {t('choose')}
        </button>
      </section>
    </div>
  );
}
