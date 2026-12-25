import { useState } from 'react';
import { NeedsModels, useAudioModels } from './AudioModels.tsx';
import { api, EXPORT_PRESETS, type ExportPresetId, type ExportProfile, type Project } from './api.ts';
import { Icon } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { cleanError, Field, Segmented, useToast } from './ui.tsx';

const PRESETS: ExportPresetId[] = ['web', 'mobile', 'unity', 'godot', 'master'];
const FORMATS: [ExportProfile['format'], string][] = [
  ['mp3', 'MP3'],
  ['m4a', 'M4A (AAC)'],
  ['ogg', 'Ogg Opus (web)'],
  ['ogg-vorbis', 'Ogg Vorbis (games)'],
  ['wav', 'WAV'],
];

export function ExportTab({ project, onSaved }: { project: Project; onSaved: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [p, setP] = useState<ExportProfile>(project.settings.export);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<{ dir: string; written: number; skipped: { key: string; reason: string }[] } | null>(
    null,
  );
  const set = (patch: Partial<ExportProfile>) => setP({ ...p, ...patch });

  const save = async () => {
    await api.updateProject(project.id, { export: p });
    onSaved();
  };

  const { ready, reload } = useAudioModels();
  const [wantMark, setWantMark] = useState(false);
  const checkMark = async () => {
    if (!ready('watermark')) return setWantMark(true);
    const [file] = await api.pickFile('audio');
    if (!file) return;
    try {
      const r = await api.whoseSound(file);
      toast(
        r.marked ? t('watermarkFound', { p: r.projects.join(', ') || t('watermarkUnknown') }) : t('watermarkNone'),
        'info',
      );
    } catch (e) {
      toast(cleanError(e), 'error');
    }
  };

  const run = async () => {
    setBusy(true);
    try {
      await save();
      const r = await api.exportProject(project.id);
      setLast(r);
      toast(t('exportDone', { n: r.written }));
    } catch (e) {
      toast(cleanError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tab-body">
      <section className="card">
        <div className="row">
          <Field label={t('exportFolder')} wide>
            <div className="row">
              <input
                className="grow mono"
                dir="ltr"
                value={p.dir ?? ''}
                onChange={(e) => set({ dir: e.target.value })}
              />
              <button
                type="button"
                onClick={async () => {
                  const d = await api.pickFolder();
                  if (d) set({ dir: d });
                }}
              >
                {t('choose')}
              </button>
            </div>
          </Field>
        </div>
        <div className="row">
          <span className="small muted">{t('presets')}:</span>
          {PRESETS.map((id) => (
            <button key={id} type="button" title={t(`presetHint_${id}`)} onClick={() => set(EXPORT_PRESETS[id])}>
              {t(`preset_${id}`)}
            </button>
          ))}
        </div>
        <div className="grid3">
          <Field label={t('pattern')}>
            <input className="mono" dir="ltr" value={p.pattern} onChange={(e) => set({ pattern: e.target.value })} />
          </Field>
          <Field label={t('format')}>
            <select value={p.format} onChange={(e) => set({ format: e.target.value as ExportProfile['format'] })}>
              {FORMATS.map(([f, label]) => (
                <option key={f} value={f}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('bitrate')}>
            <input
              type="number"
              value={p.bitrateKbps ?? ''}
              onChange={(e) => set({ bitrateKbps: e.target.value ? Number(e.target.value) : undefined })}
            />
          </Field>
          <Field label={t('sampleRate')}>
            <select
              value={p.sampleRate ?? ''}
              onChange={(e) => set({ sampleRate: e.target.value ? Number(e.target.value) : undefined })}
            >
              <option value="">—</option>
              {[16000, 22050, 24000, 44100, 48000].map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('loudness')} hint={t('loudnessOff')}>
            <input
              type="number"
              value={p.loudnessLufs ?? ''}
              onChange={(e) => set({ loudnessLufs: e.target.value ? Number(e.target.value) : undefined })}
            />
          </Field>
          <Field label={t('which')}>
            <select value={p.only} onChange={(e) => set({ only: e.target.value as ExportProfile['only'] })}>
              <option value="approved">{t('onlyApproved')}</option>
              <option value="latest">{t('latest')}</option>
            </select>
          </Field>
        </div>
        {(p.watermark || wantMark) && <NeedsModels ids={['watermark']} why={t('needsModelFirst')} onReady={reload} />}
        <div className="row wrap">
          <label className="check">
            <input type="checkbox" checked={Boolean(p.mono)} onChange={(e) => set({ mono: e.target.checked })} />
            {t('mono')}
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={Boolean(p.trimSilence)}
              onChange={(e) => set({ trimSilence: e.target.checked })}
            />
            {t('trimSilence')}
          </label>
          <label className="check" title={t('watermarkHint')}>
            <input
              type="checkbox"
              checked={Boolean(p.watermark)}
              onChange={(e) => set({ watermark: e.target.checked })}
            />
            {t('watermarkExport')}
          </label>
          <button type="button" className="link" onClick={checkMark}>
            {t('watermarkCheck')}
          </button>
        </div>
        <div className="grid3">
          <Field label={t('manifest')}>
            <select value={p.manifest} onChange={(e) => set({ manifest: e.target.value as ExportProfile['manifest'] })}>
              <option value="none">{t('manifestNone')}</option>
              <option value="json">{t('manifestJson')}</option>
              <option value="js-global">{t('manifestJs')}</option>
            </select>
          </Field>
          {p.manifest !== 'none' && (
            <Field label={t('manifestPath')}>
              <input
                className="mono"
                dir="ltr"
                value={p.manifestPath ?? ''}
                onChange={(e) => set({ manifestPath: e.target.value || undefined })}
              />
            </Field>
          )}
          {p.manifest === 'js-global' && (
            <Field label={t('manifestGlobal')}>
              <input
                className="mono"
                dir="ltr"
                value={p.manifestGlobal ?? ''}
                onChange={(e) => set({ manifestGlobal: e.target.value })}
              />
            </Field>
          )}
        </div>
        <div className="row end">
          <button type="button" onClick={() => save().then(() => toast(t('saved')))}>
            {t('save')}
          </button>
          <button type="button" className="primary" disabled={busy || !p.dir} onClick={run}>
            {busy ? t('loading') : t('exportNow')}
          </button>
        </div>
        {last && (
          <div className="result">
            <p>
              {t('exportDone', { n: last.written })}
              {last.skipped.length ? ` · ${last.skipped.length} ✕` : ''}{' '}
              <button type="button" className="link" onClick={() => api.openFolder(last.dir)}>
                {t('openFolder')}
              </button>
            </p>
            {last.skipped.length > 0 && (
              <p className="muted small mono">
                {last.skipped
                  .slice(0, 30)
                  .map((s) => `${s.key} (${s.reason})`)
                  .join(', ')}
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export function ProjectTab({
  project,
  onSaved,
  onDeleted,
}: {
  project: Project;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [name, setName] = useState(project.name);
  const [language, setLanguage] = useState(project.language);
  const [mcp, setMcp] = useState(project.mcpEnabled);
  const [takes, setTakes] = useState<'approved' | 'all' | 'none'>('approved');
  const [group, setGroup] = useState(project.settings.group ?? '');
  return (
    <div className="tab-body">
      <section className="card">
        <div className="grid3">
          <Field label={t('projectName')}>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('projectLanguage')}>
            <input dir="ltr" value={language} onChange={(e) => setLanguage(e.target.value)} />
          </Field>
          <Field label={t('projectGroup')}>
            <input value={group} placeholder={t('projectGroupHint')} onChange={(e) => setGroup(e.target.value)} />
          </Field>
        </div>
        <label className="check">
          <input type="checkbox" checked={mcp} onChange={(e) => setMcp(e.target.checked)} />
          {t('mcpShare')}
        </label>
        <div className="row end">
          <button
            type="button"
            className="primary"
            onClick={async () => {
              try {
                await api.updateProject(project.id, { name, language, mcpEnabled: mcp, group });
                toast(t('saved'));
                onSaved();
              } catch (e) {
                toast(cleanError(e), 'error');
              }
            }}
          >
            {t('save')}
          </button>
        </div>
      </section>
      <section className="card">
        <h3>{t('bundleTitle')}</h3>
        <p className="muted small">{t('bundleHint')}</p>
        <div className="row wrap">
          <Segmented
            label={t('bundleTakes')}
            value={takes}
            onChange={setTakes}
            options={(['approved', 'all', 'none'] as const).map((v) => ({ value: v, label: t(`bundle_${v}`) }))}
          />
          <span className="grow" />
          <button
            type="button"
            onClick={async () => {
              try {
                const r = await api.saveBundle(project.id, takes);
                if (r) toast(t('bundleSaved', { l: r.lines, t: r.takes, mb: (r.bytes / 1e6).toFixed(1) }));
              } catch (e) {
                toast(cleanError(e), 'error');
              }
            }}
          >
            <Icon name="export" size={15} />
            {t('bundleSave')}
          </button>
        </div>
      </section>
      <section className="card danger-zone">
        <button
          type="button"
          className="danger"
          onClick={async () => {
            if (!confirm(t('confirmDeleteProject'))) return;
            await api.deleteProject(project.id);
            onDeleted();
          }}
        >
          {t('deleteProject')}
        </button>
      </section>
    </div>
  );
}
