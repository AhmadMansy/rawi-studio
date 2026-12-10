import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* Word splicing: words of one take replaced with the same words from another take. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-splice-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('../src/index.ts');

const RATE = 48000;

/** Tone bursts (one per word) separated by silence; returns the WAV and the word timings. */
function speech(words: { word: string; seconds: number; hz: number }[], gap = 0.2) {
  const parts: number[] = [];
  const timings: core.WordTiming[] = [];
  const push = (s: number, hz: number) => {
    const n = Math.round(s * RATE);
    for (let i = 0; i < n; i++) parts.push(hz ? Math.round(Math.sin((2 * Math.PI * hz * i) / RATE) * 8000) : 0);
  };
  push(gap, 0);
  for (const w of words) {
    const start = parts.length / RATE;
    push(w.seconds, w.hz);
    timings.push({ word: w.word, start, end: parts.length / RATE });
    push(gap, 0);
  }
  const pcm = Buffer.alloc(parts.length * 2);
  parts.forEach((v, i) => {
    pcm.writeInt16LE(v, i * 2);
  });
  return { wav: core.pcmToWav(pcm, RATE), timings };
}

/** Zero crossings per second in [a, b) seconds: about 2 × frequency for a tone. */
function crossings(pcm: Int16Array, a: number, b: number) {
  let n = 0;
  const lo = Math.round(a * RATE);
  const hi = Math.round(b * RATE);
  for (let i = lo + 1; i < hi; i++) if ((pcm[i - 1] as number) < 0 !== (pcm[i] as number) < 0) n++;
  return n / (b - a);
}

describe('word splicing', () => {
  afterAll(() => {
    core.closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('maps a word range across two takes of the same text', () => {
    const t = (ws: string[]) => ws.map((word, i) => ({ word, start: i, end: i + 0.5 }));
    expect(core.mapWordRange(t(['قال', 'الولد', 'شكرا']), t(['قال', 'الولدُ', 'شكرا']), 1, 1)).toEqual({
      from: 1,
      to: 1,
    });
    expect(core.mapWordRange(t(['a', 'b', 'c']), t(['x', 'a', 'b', 'c']), 1, 2)).toEqual({ from: 2, to: 3 });
    expect(core.mapWordRange(t(['a', 'b']), t(['y', 'z']), 0, 0)).toEqual({ from: 0, to: 0 }); // substitution
    expect(core.mapWordRange(t(['a']), [], 0, 0)).toBeNull();
  });

  it('replaces a word with the donor take, shifts timings and keeps both originals', async () => {
    const pid = core.createProject({ name: 'Splice' }).id;
    core.upsertLines(pid, [{ key: 'l1', text: 'one two three' }]);
    const line = core.getLines(pid)[0] as core.Line;
    // Base: "two" at 300 Hz. Donor: a slower, longer "two" at 1200 Hz with a different lead.
    const base = speech([
      { word: 'one', seconds: 0.4, hz: 300 },
      { word: 'two', seconds: 0.4, hz: 300 },
      { word: 'three', seconds: 0.4, hz: 300 },
    ]);
    const donor = speech(
      [
        { word: 'one', seconds: 0.3, hz: 1200 },
        { word: 'two', seconds: 0.7, hz: 1200 },
        { word: 'three', seconds: 0.3, hz: 1200 },
      ],
      0.3,
    );
    const b = await core.addAudioTake(line.id, base.wav, { ext: 'wav', provider: 'fakelab', timings: base.timings });
    const d = await core.addAudioTake(line.id, donor.wav, { ext: 'wav', provider: 'fakelab', timings: donor.timings });
    expect(b.timings).toHaveLength(3);

    const out = await core.spliceTakes({ baseTakeId: b.id, from: 1, to: 1, donorTakeId: d.id });
    expect(core.listTakes(line.id)).toHaveLength(3);
    expect(out.provider).toBe('fakelab');
    expect(out.settings.splice).toMatchObject({ base: b.id, donor: d.id, words: [1, 1], donorWords: [1, 1] });
    expect(out.timings?.map((w) => w.word)).toEqual(['one', 'two', 'three']);

    // 0.3 s longer than the base (0.7 s word instead of 0.4 s), within a few ms of the cut search.
    const baseMs = (base.timings.at(-1)?.end ?? 0) * 1000 + 200;
    expect(Math.abs((out.durationMs ?? 0) - (baseMs + 300))).toBeLessThan(40);

    const pcm = await core.decodePcm(out.file, RATE);
    const [one, two, three] = out.timings as core.WordTiming[];
    expect(two?.end - two?.start).toBeCloseTo(0.7, 2);
    // The new "two" is the donor's 1200 Hz tone; its neighbours are still the base's 300 Hz.
    expect(crossings(pcm, (two?.start ?? 0) + 0.05, (two?.end ?? 0) - 0.05)).toBeGreaterThan(2000);
    expect(crossings(pcm, (one?.start ?? 0) + 0.05, (one?.end ?? 0) - 0.05)).toBeLessThan(800);
    expect(crossings(pcm, (three?.start ?? 0) + 0.05, (three?.end ?? 0) - 0.05)).toBeLessThan(800);

    // The spliced take can be spliced again (its timings line up with its audio).
    const again = await core.spliceTakes({ baseTakeId: out.id, from: 2, to: 2, donorTakeId: d.id });
    expect(again.timings?.map((w) => w.word)).toEqual(['one', 'two', 'three']);
  });

  it('refuses takes without timings, from other lines, or out-of-range words', async () => {
    const pid = core.createProject({ name: 'Splice 2' }).id;
    core.upsertLines(pid, [
      { key: 'a', text: 'one' },
      { key: 'b', text: 'one' },
    ]);
    const [la, lb] = core.getLines(pid) as core.Line[];
    const s = speech([{ word: 'one', seconds: 0.3, hz: 300 }]);
    const t1 = await core.addAudioTake(la?.id ?? '', s.wav, { ext: 'wav', timings: s.timings });
    const t2 = await core.addAudioTake(la?.id ?? '', s.wav, { ext: 'wav' });
    const t3 = await core.addAudioTake(lb?.id ?? '', s.wav, { ext: 'wav', timings: s.timings });
    await expect(core.spliceTakes({ baseTakeId: t1.id, from: 0, to: 0, donorTakeId: t2.id })).rejects.toThrow(
      /word timings/,
    );
    await expect(core.spliceTakes({ baseTakeId: t1.id, from: 0, to: 0, donorTakeId: t3.id })).rejects.toThrow(
      /same line/,
    );
    await expect(core.spliceTakes({ baseTakeId: t1.id, from: 0, to: 4, donorTakeId: t1.id })).rejects.toThrow();
  });
});
