import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { useI18n } from './i18n.ts';
import { cleanError, useToast } from './ui.tsx';

/*
 * Record a take with the microphone (a voice actor, a scratch read, a reference for cloning).
 * MediaRecorder gives WebM/Opus; the main process converts it to WAV and keeps it as a take.
 * A live level meter shows the input is working; recording stops at maxSeconds.
 */

export function useRecorder(maxSeconds = 120) {
  const [state, setState] = useState<'idle' | 'recording' | 'saving'>('idle');
  const [level, setLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; ctx: AudioContext; timer: number } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: release the microphone on unmount only
  useEffect(() => () => stopTracks(), []);

  function stopTracks() {
    const r = rec.current;
    if (!r) return;
    clearInterval(r.timer);
    for (const t of r.stream.getTracks()) t.stop();
    r.ctx.close().catch(() => {});
    rec.current = null;
  }

  /** Starts recording; `done` resolves with the audio once stop() is called (or at maxSeconds). */
  async function start(): Promise<{ done: Promise<Blob> }> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const mr = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
    const chunks: Blob[] = [];
    mr.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise<Blob>((resolve) => {
      mr.onstop = () => resolve(new Blob(chunks, { type: 'audio/webm' }));
    });
    const t0 = Date.now();
    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      setLevel(peak);
      const s = (Date.now() - t0) / 1000;
      setElapsed(s);
      if (s >= maxSeconds && mr.state === 'recording') mr.stop();
    }, 60);
    rec.current = { mr, stream, ctx, timer };
    mr.start(250);
    setState('recording');
    setElapsed(0);
    return {
      done: done.finally(() => {
        stopTracks();
        setLevel(0);
      }),
    };
  }

  function stop() {
    if (rec.current?.mr.state === 'recording') rec.current.mr.stop();
  }

  return { state, setState, level, elapsed, start, stop };
}

/** Record button for one line: click to record, click again to keep the take. */
export function RecordButton({
  lineId,
  onSaved,
  approve = false,
}: {
  lineId: string;
  onSaved: () => void;
  approve?: boolean;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const r = useRecorder();
  const pending = useRef<Promise<Blob> | null>(null);

  const click = async () => {
    if (r.state === 'recording') {
      r.stop();
      r.setState('saving');
      try {
        const blob = await pending.current;
        if (!blob || blob.size < 2000) throw new Error(t('recTooShort'));
        await api.addRecordedTake(lineId, new Uint8Array(await blob.arrayBuffer()), 'webm', approve);
        toast(t('recSaved'));
        onSaved();
      } catch (e) {
        toast(cleanError(e), 'error');
      } finally {
        r.setState('idle');
      }
      return;
    }
    try {
      pending.current = (await r.start()).done;
    } catch (e) {
      toast(`${t('recNoMic')} ${cleanError(e)}`, 'error');
    }
  };

  const label = r.state === 'recording' ? t('recStop') : t('recStart');
  return (
    <button
      type="button"
      className={`icon-btn rec-btn ${r.state === 'recording' ? 'recording' : ''}`}
      onClick={click}
      disabled={r.state === 'saving'}
      title={label}
      aria-label={label}
      aria-pressed={r.state === 'recording'}
    >
      <span className="rec-dot" aria-hidden />
      {r.state === 'recording' && (
        <>
          <span className="rec-meter" aria-hidden>
            <span style={{ inlineSize: `${Math.min(100, Math.round(r.level * 140))}%` }} />
          </span>
          <bdi className="mono small">{r.elapsed.toFixed(1)}s</bdi>
        </>
      )}
    </button>
  );
}
