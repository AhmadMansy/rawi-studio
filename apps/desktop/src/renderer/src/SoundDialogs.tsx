import { useEffect, useRef, useState } from 'react';
import { NeedsModels, useAudioModels } from './AudioModels.tsx';
import { api, type Line, type Project } from './api.ts';
import { Icon } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { cleanError, EmptyState, Modal, PlayButton, ProgressBar, useLoad, useToast } from './ui.tsx';

type Idea = Awaited<ReturnType<typeof api.suggestSounds>>[number];
type Found = Awaited<ReturnType<typeof api.searchSounds>>[number];

/** Sounds the script calls for: ask, choose, edit the prompts, add them as lines. */
export function SuggestSounds({
  project,
  keys,
  onClose,
  onAdded,
}: {
  project: Project;
  keys: string[];
  onClose: () => void;
  onAdded: (keys: string[]) => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [music, setMusic] = useState(true);
  const [busy, setBusy] = useState(false);
  const [ideas, setIdeas] = useState<(Idea & { on: boolean })[] | null>(null);
  const chosen = ideas?.filter((i) => i.on && i.prompt.trim()) ?? [];

  const ask = async () => {
    setBusy(true);
    try {
      const r = await api.suggestSounds(project.id, { music, ...(keys.length ? { keys } : {}) });
      setIdeas(r.map((i) => ({ ...i, on: true })));
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setBusy(false);
  };
  const add = async () => {
    setBusy(true);
    try {
      const r = await api.addSounds(
        project.id,
        chosen.map(({ on: _on, ...i }) => i),
      );
      toast(t('soundsAdded', { n: r.added }));
      onAdded(chosen.map((i) => i.key));
    } catch (e) {
      toast(cleanError(e), 'error');
      setBusy(false);
    }
  };
  const patch = (key: string, p: Partial<Idea & { on: boolean }>) =>
    setIdeas((list) => list?.map((i) => (i.key === key ? { ...i, ...p } : i)) ?? null);

  return (
    <Modal title={t('soundsSuggest')} icon="sfx" onClose={onClose} wide>
      {!ideas ? (
        <>
          <p>{keys.length ? t('soundsSuggestSome', { n: keys.length }) : t('soundsSuggestBody')}</p>
          <label className="check">
            <input type="checkbox" checked={music} onChange={(e) => setMusic(e.target.checked)} />
            {t('soundsWithMusic')}
          </label>
          <p className="small muted">{t('soundsSuggestCost')}</p>
        </>
      ) : ideas.length ? (
        <ul className="sound-ideas">
          {ideas.map((i) => (
            <li key={i.key}>
              <input
                type="checkbox"
                aria-label={i.key}
                checked={i.on}
                onChange={(e) => patch(i.key, { on: e.target.checked })}
              />
              <div className="grow">
                <div className="row wrap small">
                  <Icon name={i.kind} size={13} />
                  <bdi className="mono">{i.key}</bdi>
                  <span className="muted">
                    {t('soundsAfter', { key: i.after })} · <bdi>{i.seconds} s</bdi>
                    {i.loop ? ` · ${t('soundsLoop')}` : ''}
                  </span>
                </div>
                <textarea
                  rows={2}
                  dir="auto"
                  aria-label={t('promptLabel')}
                  value={i.prompt}
                  onChange={(e) => patch(i.key, { prompt: e.target.value })}
                />
                {i.why && (
                  <div className="small muted" dir="auto">
                    {i.why}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p>{t('soundsNone')}</p>
      )}
      <div className="row end">
        <button type="button" onClick={onClose}>
          {t('cancel')}
        </button>
        {!ideas ? (
          <button type="button" className="primary" disabled={busy} onClick={ask}>
            <Icon name="sparkles" size={15} />
            {busy ? t('soundsReading') : t('soundsAsk')}
          </button>
        ) : (
          <button type="button" className="primary" disabled={busy || !chosen.length} onClick={add}>
            {t('soundsAdd', { n: chosen.length })}
          </button>
        )}
      </div>
    </Modal>
  );
}

/** Find a sound among the user's own by describing it, and use it for a line. */
export function FindSound({ line, onClose, onUsed }: { line: Line; onClose: () => void; onUsed: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const { ready, reload } = useAudioModels();
  const [query, setQuery] = useState(line.text);
  const [found, setFound] = useState<Found[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [settings, reloadSettings] = useLoad(() => api.getAppSettings(), []);
  const folders = settings?.['sounds.folders'] ?? [];
  const job = useRef(`sounds:${Math.random().toString(36).slice(2)}`);

  useEffect(
    () =>
      window.rawi.onProgress((p) => {
        if (p.jobId === job.current) setProgress({ done: p.done, total: p.total });
      }),
    [],
  );
  const setFolders = async (list: string[]) => {
    await api.setAppSettings({ 'sounds.folders': list });
    reloadSettings();
  };
  const search = async () => {
    setProgress({ done: 0, total: 0 });
    try {
      setFound(await api.searchSounds(job.current, query));
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setProgress(null);
  };

  return (
    <Modal title={t('findSound')} icon="search" onClose={onClose} wide>
      <p className="small muted">{t('findSoundHint')}</p>
      <NeedsModels ids={['sound-search']} why={t('needsModelFirst')} onReady={reload} />
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <input
          className="grow"
          dir="auto"
          value={query}
          aria-label={t('findSoundWhat')}
          placeholder={t('findSoundWhat')}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="submit"
          className="primary"
          disabled={!ready('sound-search') || !query.trim() || progress !== null}
        >
          {t('findSoundGo')}
        </button>
      </form>
      {progress && progress.total > 0 && (
        <>
          <ProgressBar value={progress.done} max={progress.total} label={t('findSoundListening')} />
          <p className="small muted">
            {t('findSoundListening')} <bdi>{`${progress.done} / ${progress.total}`}</bdi>
          </p>
        </>
      )}
      {found && !found.length && <EmptyState icon="search" title={t('findSoundNone')} body={t('findSoundNoneBody')} />}
      {found && found.length > 0 && (
        <ul className="takes found-sounds">
          {found.map((f) => (
            <li key={f.file}>
              <PlayButton url={f.url} label={`${t('play')}: ${f.name}`} />
              <div className="grow">
                <bdi className="ellipsis" title={f.file}>
                  {f.name}
                </bdi>
                <div className="small muted">{f.project ?? t('findSoundFolder')}</div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await api.applySound(line.id, f.file);
                    toast(t('findSoundUsed'));
                    onUsed();
                  } catch (e) {
                    toast(cleanError(e), 'error');
                  }
                }}
              >
                {t('findSoundUse')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <h4>{t('soundFolders')}</h4>
      <p className="small muted">{t('soundFoldersHint')}</p>
      <ul className="samples">
        {folders.map((d) => (
          <li key={d} className="row">
            <bdi className="grow mono small ellipsis" title={d}>
              {d}
            </bdi>
            <button type="button" className="link danger" onClick={() => setFolders(folders.filter((x) => x !== d))}>
              {t('remove')}
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={async () => {
          const dir = await api.pickFolder();
          if (dir && !folders.includes(dir)) await setFolders([...folders, dir]);
        }}
      >
        <Icon name="folder" size={15} />
        {t('soundFolderAdd')}
      </button>
    </Modal>
  );
}

/** Lines by meaning, and lines that repeat each other. */
export function MeaningSearch({
  project,
  onClose,
  onOpen,
}: {
  project: Project;
  onClose: () => void;
  onOpen: (key: string) => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const { ready, reload } = useAudioModels();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<Awaited<ReturnType<typeof api.searchLines>> | null>(null);
  const [pairs, setPairs] = useState<Awaited<ReturnType<typeof api.similarLines>> | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setBusy(false);
  };
  const row = (key: string, text: string) => (
    <button type="button" className="found-line" onClick={() => onOpen(key)}>
      <bdi className="mono small muted">{key}</bdi>
      <span dir="auto">{text}</span>
    </button>
  );
  return (
    <Modal title={t('meaningTitle')} icon="search" onClose={onClose} wide>
      <p className="small muted">{t('meaningHint')}</p>
      <NeedsModels ids={['text-search']} why={t('needsModelFirst')} onReady={reload} />
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            setPairs(null);
            setLines(await api.searchLines(project.id, query));
          });
        }}
      >
        <input
          className="grow"
          dir="auto"
          value={query}
          aria-label={t('meaningWhat')}
          placeholder={t('meaningWhat')}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="submit" className="primary" disabled={busy || !query.trim() || !ready('text-search')}>
          {t('findSoundGo')}
        </button>
        <button
          type="button"
          disabled={busy || !ready('text-search')}
          onClick={() =>
            run(async () => {
              setLines(null);
              setPairs(await api.similarLines(project.id));
            })
          }
        >
          {t('meaningSimilar')}
        </button>
      </form>
      {busy && <p className="small muted">{t('working')}</p>}
      {lines && (
        <ul className="found-lines">
          {lines.slice(0, 20).map((l) => (
            <li key={l.key}>{row(l.key, l.text)}</li>
          ))}
        </ul>
      )}
      {pairs && !pairs.length && <p>{t('meaningNoSimilar')}</p>}
      {pairs && pairs.length > 0 && (
        <ul className="found-lines">
          {pairs.map((p) => (
            <li key={`${p.a.key}|${p.b.key}`} className="pair">
              {row(p.a.key, p.a.text)}
              {row(p.b.key, p.b.text)}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
