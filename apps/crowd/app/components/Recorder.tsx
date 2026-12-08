import { useEffect, useRef, useState } from 'react';

const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

/** Record from the microphone (MediaRecorder), listen back, then hand the clip to onSend. */
export function Recorder({
  maxSeconds,
  labels,
  onSend,
  busy,
}: {
  maxSeconds: number;
  labels: { start: string; stop: string; again: string; send: string; noMic: string };
  onSend: (blob: Blob) => void;
  busy: boolean;
}) {
  const [state, setState] = useState<'idle' | 'recording' | 'done' | 'error'>('idle');
  const [secs, setSecs] = useState(0);
  const [clip, setClip] = useState<{ blob: Blob; url: string } | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearInterval(timer.current);
      for (const tr of rec.current?.stream.getTracks() ?? []) tr.stop();
      if (clip) URL.revokeObjectURL(clip.url);
    },
    [clip],
  );

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
      const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
      const r = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 64000 } : undefined);
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = () => {
        for (const tr of stream.getTracks()) tr.stop();
        window.clearInterval(timer.current);
        const blob = new Blob(chunks, { type: (r.mimeType || 'audio/webm').split(';')[0] });
        setClip({ blob, url: URL.createObjectURL(blob) });
        setState('done');
      };
      rec.current = r;
      r.start();
      setSecs(0);
      setState('recording');
      const t0 = Date.now();
      timer.current = window.setInterval(() => {
        const s = Math.floor((Date.now() - t0) / 1000);
        setSecs(s);
        if (s >= maxSeconds && r.state === 'recording') r.stop();
      }, 250);
    } catch {
      setState('error');
    }
  };

  return (
    <div className="recorder">
      {state === 'error' && <p className="error">{labels.noMic}</p>}
      {state === 'recording' ? (
        <button type="button" className="danger" onClick={() => rec.current?.stop()}>
          ■ {labels.stop} · {secs}s
        </button>
      ) : (
        <button type="button" onClick={start} disabled={busy}>
          ● {state === 'done' ? labels.again : labels.start}
        </button>
      )}
      {state === 'done' && clip && (
        <>
          {/* biome-ignore lint/a11y/useMediaCaption: speech recording preview */}
          <audio controls src={clip.url} />
          <button type="button" className="primary" disabled={busy} onClick={() => onSend(clip.blob)}>
            {labels.send}
          </button>
        </>
      )}
    </div>
  );
}
