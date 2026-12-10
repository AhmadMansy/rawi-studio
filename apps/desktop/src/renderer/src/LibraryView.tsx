import { useMemo, useState } from 'react';
import { api, type VoiceInfo, type VoicePreset, type Voicing } from './api.ts';
import { Icon } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { cleanError, Field, Modal, PageHeader, PlayButton, play, useLoad, useToast } from './ui.tsx';
import { VoicePicker } from './VoiceTab.tsx';

/** A saved voice being written: the voice may still be incomplete. */
type Draft = Omit<Partial<VoicePreset>, 'voicing'> & { voicing: Partial<Voicing> };

const splitTags = (s: string) =>
  s
    .split(/[,،]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Name, notes, tags and the voice itself, for a new or existing saved voice. */
export function PresetEditor({
  initial,
  onClose,
  onSaved,
}: {
  initial: Draft;
  onClose: () => void;
  onSaved?: (p: VoicePreset) => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [name, setName] = useState(initial.name ?? '');
  const [notes, setNotes] = useState(initial.notes ?? '');
  const [tags, setTags] = useState((initial.tags ?? []).join(', '));
  const [voicing, setVoicing] = useState<Partial<Voicing>>(initial.voicing);
  const save = async () => {
    try {
      const p = await api.savePreset({
        id: initial.id,
        name,
        voicing: voicing as Voicing,
        notes: notes.trim() || null,
        tags: splitTags(tags),
      });
      toast(t('savedVoice', { name: p.name }));
      onSaved?.(p);
      onClose();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };
  return (
    <Modal title={initial.id ? t('editSavedVoice') : t('saveToLibrary')} onClose={onClose}>
      <div className="grid3">
        <Field label={t('voiceName')}>
          {/* biome-ignore lint/a11y/noAutofocus: modal's primary input */}
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('tags')}>
          <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t('tagsPlaceholder')} />
        </Field>
        <Field label={t('notes')}>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
      <VoicePicker value={voicing} onChange={setVoicing} noLibrary />
      <div className="row end">
        <button type="button" onClick={onClose}>
          {t('cancel')}
        </button>
        <button type="button" className="primary" disabled={!name.trim() || !voicing.voice} onClick={save}>
          {t('save')}
        </button>
      </div>
    </Modal>
  );
}

export function LibraryView() {
  const { t } = useI18n();
  const toast = useToast();
  const [presets, reload] = useLoad(() => api.listPresets(), []);
  const [providers] = useLoad(() => api.providers(), []);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sample, setSample] = useState(t('sampleDefault'));
  const [samples, setSamples] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [tag, setTag] = useState('');

  const allTags = useMemo(() => [...new Set((presets ?? []).flatMap((p) => p.tags))].sort(), [presets]);
  const shown = (presets ?? []).filter((p) => !tag || p.tags.includes(tag));
  const label = (id: string) => providers?.find((p) => p.id === id)?.label ?? id;

  /** Same sentence, every selected voice; each sample is paid for once and then reused. */
  const compare = async (ids: string[]) => {
    const out: Record<string, string> = {};
    for (const id of ids) {
      const p = presets?.find((x) => x.id === id);
      if (!p) continue;
      setBusy(id);
      try {
        out[id] = await api.previewVoice(p.voicing, sample);
        setSamples((s) => ({ ...s, [id]: out[id] as string }));
      } catch (e) {
        toast(`${p.name}: ${cleanError(e)}`, 'error');
      }
    }
    setBusy(null);
    const first = ids.find((id) => out[id]);
    if (first) play(out[first] as string);
  };

  return (
    <div className="page library">
      <PageHeader icon="library" title={t('library')} subtitle={t('libraryHint')}>
        <button type="button" className="primary" onClick={() => setEditing({ voicing: {} })}>
          <Icon name="plus" size={15} />
          {t('newSavedVoice')}
        </button>
      </PageHeader>

      <section className="card">
        <div className="row wrap">
          <h3 className="grow">{t('savedVoices')}</h3>
          {allTags.length > 0 && (
            <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label={t('tags')}>
              <option value="">{t('allTags')}</option>
              {allTags.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          )}
        </div>
        {!shown.length ? (
          <p className="empty">{t('noSavedVoices')}</p>
        ) : (
          <>
            <div className="row try-row">
              <input
                className="grow"
                dir="auto"
                value={sample}
                onChange={(e) => setSample(e.target.value)}
                aria-label={t('sampleText')}
              />
              <button
                type="button"
                className="primary"
                disabled={!picked.size || Boolean(busy) || !sample.trim()}
                onClick={() => compare(shown.filter((p) => picked.has(p.id)).map((p) => p.id))}
              >
                {busy ? t('loading') : t('compareSelected', { n: picked.size })}
              </button>
            </div>
            <p className="small muted">{t('compareHint')}</p>
            <table className="lines presets">
              <tbody>
                {shown.map((p) => (
                  <tr key={p.id} className={busy === p.id ? 'busy' : ''}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={p.name}
                        checked={picked.has(p.id)}
                        onChange={(e) => {
                          const next = new Set(picked);
                          if (e.target.checked) next.add(p.id);
                          else next.delete(p.id);
                          setPicked(next);
                        }}
                      />
                    </td>
                    <td>
                      <strong>{p.name}</strong>
                      {p.notes && <div className="muted small">{p.notes}</div>}
                    </td>
                    <td className="small">
                      {label(p.voicing.provider)} · <span dir="ltr">{p.voicing.voice}</span>
                      {p.voicing.model && (
                        <div className="muted mono" dir="ltr">
                          {p.voicing.model}
                        </div>
                      )}
                      {p.voicing.style && <div className="muted">“{p.voicing.style}”</div>}
                    </td>
                    <td>
                      {p.tags.map((x) => (
                        <span key={x} className="chip small">
                          {x}
                        </span>
                      ))}
                    </td>
                    <td className="row">
                      {samples[p.id] ? (
                        <PlayButton url={samples[p.id] as string} label={t('play')} />
                      ) : (
                        <button
                          type="button"
                          className="icon-btn"
                          title={t('tryVoice')}
                          aria-label={`${t('tryVoice')} ${p.name}`}
                          disabled={Boolean(busy) || !sample.trim()}
                          onClick={() => compare([p.id])}
                        >
                          <Icon name="play" size={14} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn ghost"
                        aria-label={t('edit')}
                        title={t('edit')}
                        onClick={() => setEditing(p)}
                      >
                        <Icon name="edit" size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn ghost danger"
                        aria-label={t('delete')}
                        title={t('delete')}
                        onClick={() =>
                          api
                            .deletePreset(p.id)
                            .then(reload)
                            .catch((e) => toast(cleanError(e), 'error'))
                        }
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <BrowseVoices presets={presets ?? []} sample={sample} onSave={(v) => setEditing(v)} />

      {editing && <PresetEditor initial={editing} onClose={() => setEditing(null)} onSaved={reload} />}
    </div>
  );
}

/** Every provider's voices in one place; the star saves one to the library. */
function BrowseVoices({
  presets,
  sample,
  onSave,
}: {
  presets: VoicePreset[];
  sample: string;
  onSave: (v: { name: string; voicing: Partial<Voicing> }) => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [providers] = useLoad(() => api.providers(), []);
  const [providerId, setProviderId] = useState('gemini');
  const prov = providers?.find((p) => p.id === providerId);
  const [voices, , err] = useLoad(() => api.listVoices(providerId), [providerId, prov?.hasKey]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (voices ?? []).filter((v) =>
      `${v.name} ${v.description ?? ''} ${v.accent ?? ''} ${v.gender ?? ''} ${v.language ?? ''}`
        .toLowerCase()
        .includes(q),
    );
  }, [voices, search]);
  const saved = (v: VoiceInfo) => presets.some((p) => p.voicing.provider === providerId && p.voicing.voice === v.id);

  const listen = async (v: VoiceInfo) => {
    if (v.previewUrl) return play(v.previewUrl);
    setBusy(v.id);
    try {
      play(await api.previewVoice({ provider: providerId, model: prov?.defaultModel ?? '', voice: v.id }, sample));
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setBusy(null);
  };

  return (
    <section className="card">
      <h3>{t('browseVoices')}</h3>
      <div className="grid3">
        <Field label={t('provider')}>
          <select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
            {providers?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
                {p.hasKey ? '' : ' ⚠'}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('voiceSearch')}>
          <input value={search} onChange={(e) => setSearch(e.target.value)} />
        </Field>
      </div>
      {prov?.needsKey && !prov.hasKey && <p className="warn">{t('noKey')}</p>}
      {err && <p className="warn">{err}</p>}
      <ul className="voice-grid">
        {filtered.slice(0, 200).map((v) => (
          <li key={v.id}>
            <button
              type="button"
              className="icon-btn"
              aria-label={`${t('tryVoice')} ${v.name}`}
              disabled={busy === v.id}
              onClick={() => listen(v)}
            >
              {busy === v.id ? <span className="spinner" /> : <Icon name="play" size={14} />}
            </button>
            <div className="grow">
              <div>{v.name}</div>
              <div className="muted small">
                {[v.gender, v.language, v.accent, v.description].filter(Boolean).join(' · ')}
              </div>
            </div>
            <button
              type="button"
              className={`icon-btn ${saved(v) ? 'active' : ''}`}
              aria-label={t('saveToLibrary')}
              title={saved(v) ? t('inLibrary') : t('saveToLibrary')}
              onClick={() =>
                onSave({
                  name: v.name.split(' · ')[0] ?? v.name,
                  voicing: { provider: providerId, model: prov?.defaultModel ?? '', voice: v.id },
                })
              }
            >
              <Icon name={saved(v) ? 'starFill' : 'star'} size={15} />
            </button>
          </li>
        ))}
      </ul>
      {filtered.length > 200 && <p className="small muted">{t('moreVoices', { n: filtered.length - 200 })}</p>}
    </section>
  );
}
