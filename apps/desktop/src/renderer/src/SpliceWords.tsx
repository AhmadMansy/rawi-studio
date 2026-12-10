import { useEffect, useMemo, useRef, useState } from 'react';
import { api, takeUrl, type WordTiming } from './api.ts';
import { Icon } from './Icons.tsx';
import { useI18n } from './i18n.ts';
import { cleanError, PlayButton, useLoad, useToast } from './ui.tsx';

type Range = { from: number; to: number } | null;

/** Click a word to start a range, a second word to end it, a third to start again. */
const pick = (r: Range, i: number): Range =>
  r && r.from === r.to && i !== r.from ? { from: Math.min(r.from, i), to: Math.max(r.from, i) } : { from: i, to: i };

/** Play a part of a take (seconds). */
function useSegmentPlayer() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const stop = useRef<number>(0);
  useEffect(() => () => audio.current?.pause(), []);
  return (takeId: string, start: number, end: number) => {
    audio.current?.pause();
    window.clearTimeout(stop.current);
    const a = new Audio(takeUrl(takeId));
    audio.current = a;
    a.currentTime = Math.max(0, start - 0.05);
    a.play().catch(() => {});
    stop.current = window.setTimeout(() => a.pause(), (end - start + 0.15) * 1000);
  };
}

function Words({
  words,
  range,
  onPick,
  label,
}: {
  words: WordTiming[];
  range: Range;
  onPick: (i: number) => void;
  label: string;
}) {
  return (
    <fieldset className="splice-words" aria-label={label}>
      {words.map((w, i) => {
        const on = range !== null && i >= range.from && i <= range.to;
        return (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: words repeat; position is the identity
            key={i}
            type="button"
            className={`chip ${on ? 'on' : ''}`}
            aria-pressed={on}
            onClick={() => onPick(i)}
            dir="auto"
          >
            {w.word}
          </button>
        );
      })}
    </fieldset>
  );
}

/**
 * Fix a few words of a take with the same words from another take of the line (word splicing).
 * Needs word timings on both takes: from the provider, or from hearing the take back.
 */
export function SpliceWords({
  lineId,
  take,
  onDone,
}: {
  lineId: string;
  take: { id: string; timings: WordTiming[] | null };
  onDone: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [takes] = useLoad(() => api.listTakes(lineId), [lineId, take.id]);
  const donors = useMemo(() => (takes ?? []).filter((x) => x.id !== take.id && x.timings?.length), [takes, take.id]);
  const [donorId, setDonorId] = useState('');
  const [range, setRange] = useState<Range>(null);
  const [donorRange, setDonorRange] = useState<Range>(null);
  const [auto, setAuto] = useState<Range>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const playPart = useSegmentPlayer();
  const donor = donors.find((d) => d.id === donorId) ?? donors[0];
  const base = useMemo(() => take.timings ?? [], [take.timings]);

  // Suggest the donor words that match the chosen ones (same alignment the engine uses).
  useEffect(() => {
    setDonorRange(null);
    if (!range || !donor?.timings) return setAuto(null);
    let i = 0;
    let found: Range = null;
    const key = (s: string) => s.replace(/[ً-ٰٟ]/g, '').toLowerCase();
    // Cheap guess for the UI: same words, in order, nearest to the same position; the engine aligns properly.
    const want = base.slice(range.from, range.to + 1).map((w) => key(w.word));
    for (; i + want.length <= donor.timings.length; i++)
      if (want.every((w, j) => key(donor.timings?.[i + j]?.word ?? '') === w)) {
        const cand = { from: i, to: i + want.length - 1 };
        if (!found || Math.abs(i - range.from) < Math.abs(found.from - range.from)) found = cand;
      }
    setAuto(found);
  }, [range, donor, base]);

  if (!base.length) return <p className="small muted">{t('spliceNeedsTimings')}</p>;
  if (!donors.length) return <p className="small muted">{t('spliceNeedsDonor')}</p>;

  const used = donorRange ?? auto;
  const splice = async () => {
    if (!range || !donor) return;
    setBusy(true);
    try {
      const r = await api.spliceTakes({
        baseTakeId: take.id,
        from: range.from,
        to: range.to,
        donorTakeId: donor.id,
        ...(used ? { donorFrom: used.from, donorTo: used.to } : {}),
      });
      setResult(r.id);
      toast(t('spliceDone'));
    } catch (e) {
      toast(cleanError(e), 'error');
    }
    setBusy(false);
  };
  const approve = async () => {
    if (!result) return;
    await api.approveTake(result);
    toast(t('takeApproved'));
    setResult(null);
    setRange(null);
    onDone();
  };
  const seg = (w: WordTiming[], r: Range) => (r ? [w[r.from]?.start ?? 0, w[r.to]?.end ?? 0] : [0, 0]);

  return (
    <div className="splice">
      <p className="small muted">{t('spliceHint')}</p>
      <Words words={base} range={range} onPick={(i) => setRange((r) => pick(r, i))} label={t('spliceThisTake')} />
      <div className="row wrap">
        <label className="row small">
          {t('spliceFrom')}
          <select value={donor?.id ?? ''} onChange={(e) => setDonorId(e.target.value)}>
            {donors.map((d) => (
              <option key={d.id} value={d.id}>
                {[d.provider, d.voice, new Date(d.createdAt).toLocaleString(), d.settings.splice ? '✂' : '']
                  .filter(Boolean)
                  .join(' · ')}
              </option>
            ))}
          </select>
        </label>
        {donor && <PlayButton url={takeUrl(donor.id)} label={t('play')} />}
      </div>
      {donor?.timings && (
        <Words
          words={donor.timings}
          range={used}
          onPick={(i) => setDonorRange((r) => pick(r ?? null, i))}
          label={t('spliceOtherTake')}
        />
      )}
      {range && !used && <p className="small muted">{t('spliceNoMatch')}</p>}
      <div className="row wrap">
        <button
          type="button"
          disabled={!range}
          onClick={() => range && playPart(take.id, ...(seg(base, range) as [number, number]))}
        >
          <Icon name="play" size={14} /> {t('spliceHearOld')}
        </button>
        <button
          type="button"
          disabled={!used || !donor?.timings}
          onClick={() =>
            donor?.timings && used && playPart(donor.id, ...(seg(donor.timings, used) as [number, number]))
          }
        >
          <Icon name="play" size={14} /> {t('spliceHearNew')}
        </button>
        <span className="grow" />
        <button type="button" className="primary" disabled={!range || busy} onClick={splice}>
          {t('spliceReplace', { n: range ? range.to - range.from + 1 : 0 })}
        </button>
      </div>
      {result && (
        <div className="row wrap splice-result">
          <span className="grow">{t('spliceResult')}</span>
          <PlayButton url={takeUrl(result)} label={t('play')} />
          <button type="button" onClick={onDone}>
            {t('spliceKeep')}
          </button>
          <button type="button" className="primary" onClick={approve}>
            {t('approve')}
          </button>
        </div>
      )}
    </div>
  );
}
