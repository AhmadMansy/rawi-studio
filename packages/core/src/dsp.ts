/*
 * Signal processing for the local audio models: FFT of any size, windows, mel filter banks and the
 * feature extractors the models were trained with. Pure functions, no Node imports.
 */

/** Complex FFT of a fixed size, in place. Radix 2 for powers of two, Bluestein for the rest. */
export class FFT {
  readonly n: number;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rev: Uint32Array | null = null;
  private readonly chirp: { re: Float64Array; im: Float64Array } | null = null;
  private readonly kernel: { re: Float64Array; im: Float64Array } | null = null;
  private readonly inner: FFT | null = null;
  private readonly wr: Float64Array | null = null;
  private readonly wi: Float64Array | null = null;

  constructor(n: number) {
    this.n = n;
    if ((n & (n - 1)) === 0) {
      this.cos = new Float64Array(n / 2);
      this.sin = new Float64Array(n / 2);
      for (let i = 0; i < n / 2; i++) {
        this.cos[i] = Math.cos((2 * Math.PI * i) / n);
        this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
      }
      const bits = Math.log2(n);
      const rev = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        let r = 0;
        for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
        rev[i] = r;
      }
      this.rev = rev;
      return;
    }
    this.cos = new Float64Array(0);
    this.sin = new Float64Array(0);
    let m = 1;
    while (m < 2 * n - 1) m *= 2;
    this.inner = new FFT(m);
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      // i² mod 2n keeps the angle small, so it stays exact for large i.
      const a = (Math.PI * ((i * i) % (2 * n))) / n;
      re[i] = Math.cos(a);
      im[i] = -Math.sin(a);
    }
    this.chirp = { re, im };
    const kr = new Float64Array(m);
    const ki = new Float64Array(m);
    for (let i = 0; i < n; i++) {
      kr[i] = re[i] as number;
      ki[i] = -(im[i] as number);
      if (i) {
        kr[m - i] = kr[i] as number;
        ki[m - i] = ki[i] as number;
      }
    }
    this.inner.forward(kr, ki);
    this.kernel = { re: kr, im: ki };
    this.wr = new Float64Array(m);
    this.wi = new Float64Array(m);
  }

  forward(re: Float64Array, im: Float64Array): void {
    if (this.inner) {
      this.bluestein(re, im);
      return;
    }
    const n = this.n;
    const rev = this.rev as Uint32Array;
    for (let i = 0; i < n; i++) {
      const j = rev[i] as number;
      if (j > i) {
        const a = re[i] as number;
        re[i] = re[j] as number;
        re[j] = a;
        const b = im[i] as number;
        im[i] = im[j] as number;
        im[j] = b;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let i = 0; i < n; i += size)
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const c = this.cos[k] as number;
          const s = this.sin[k] as number;
          const p = i + j;
          const q = p + half;
          const xr = (re[q] as number) * c - (im[q] as number) * s;
          const xi = (re[q] as number) * s + (im[q] as number) * c;
          re[q] = (re[p] as number) - xr;
          im[q] = (im[p] as number) - xi;
          re[p] = (re[p] as number) + xr;
          im[p] = (im[p] as number) + xi;
        }
    }
  }

  /** Inverse transform, scaled by 1/n. */
  inverse(re: Float64Array, im: Float64Array): void {
    // The inverse is the forward transform with real and imaginary parts swapped.
    this.forward(im, re);
    for (let i = 0; i < this.n; i++) {
      re[i] = (re[i] as number) / this.n;
      im[i] = (im[i] as number) / this.n;
    }
  }

  private bluestein(re: Float64Array, im: Float64Array): void {
    const { n } = this;
    const inner = this.inner as FFT;
    const chirp = this.chirp as { re: Float64Array; im: Float64Array };
    const kernel = this.kernel as { re: Float64Array; im: Float64Array };
    const a = (this.wr as Float64Array).fill(0);
    const b = (this.wi as Float64Array).fill(0);
    for (let i = 0; i < n; i++) {
      const cr = chirp.re[i] as number;
      const ci = chirp.im[i] as number;
      a[i] = (re[i] as number) * cr - (im[i] as number) * ci;
      b[i] = (re[i] as number) * ci + (im[i] as number) * cr;
    }
    inner.forward(a, b);
    for (let i = 0; i < inner.n; i++) {
      const x = a[i] as number;
      const y = b[i] as number;
      const kr = kernel.re[i] as number;
      const ki = kernel.im[i] as number;
      a[i] = x * kr - y * ki;
      b[i] = x * ki + y * kr;
    }
    inner.inverse(a, b);
    for (let i = 0; i < n; i++) {
      const cr = chirp.re[i] as number;
      const ci = chirp.im[i] as number;
      re[i] = (a[i] as number) * cr - (b[i] as number) * ci;
      im[i] = (a[i] as number) * ci + (b[i] as number) * cr;
    }
  }
}

const ffts = new Map<number, FFT>();
export function fftOf(n: number): FFT {
  let f = ffts.get(n);
  if (!f) {
    f = new FFT(n);
    ffts.set(n, f);
  }
  return f;
}

/** Periodic Hann window, as torch and librosa use for spectrograms. */
export function hann(n: number): Float64Array {
  return Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
}

/** Mirror the edges without repeating the first and last sample. */
export function reflectPad(x: Float32Array, left: number, right: number): Float32Array {
  const n = x.length;
  const out = new Float32Array(n + left + right);
  if (!n) return out;
  const period = Math.max(1, 2 * (n - 1));
  for (let i = 0; i < out.length; i++) {
    let j = (((i - left) % period) + period) % period;
    if (j >= n) j = period - j;
    out[i] = x[Math.min(j, n - 1)] as number;
  }
  return out;
}

/* ---------------------------------------------------------------------- mel */

const slaneyMel = (hz: number) => (hz < 1000 ? hz / (200 / 3) : 15 + Math.log(hz / 1000) / (Math.log(6.4) / 27));
const slaneyHz = (mel: number) => (mel < 15 ? mel * (200 / 3) : 1000 * Math.exp((mel - 15) * (Math.log(6.4) / 27)));

/** Slaney mel filters with area normalisation (librosa's default): [mel][bin]. */
export function slaneyFilters(mels: number, nFft: number, rate: number, fmin: number, fmax: number): Float64Array[] {
  const lo = slaneyMel(fmin);
  const hi = slaneyMel(fmax);
  const hz = Array.from({ length: mels + 2 }, (_, i) => slaneyHz(lo + ((hi - lo) * i) / (mels + 1)));
  return Array.from({ length: mels }, (_, m) => {
    const [a, b, c] = [hz[m] as number, hz[m + 1] as number, hz[m + 2] as number];
    return Float64Array.from({ length: nFft / 2 + 1 }, (_, k) => {
      const f = (k * rate) / nFft;
      return (Math.max(0, Math.min((f - a) / (b - a), (c - f) / (c - b))) * 2) / (c - a);
    });
  });
}

const melCache = new Map<string, { w: Float64Array; from: number }[]>();

/** The non-zero part of each filter, so a frame costs little more than its bins. */
function sparse(id: string, make: () => Float64Array[]) {
  let c = melCache.get(id);
  if (!c) {
    c = make().map((f) => {
      const from = Math.max(
        0,
        f.findIndex((x) => x > 0),
      );
      let to = f.length;
      while (to > from && !f[to - 1]) to--;
      return { w: f.slice(from, to), from };
    });
    melCache.set(id, c);
  }
  return c;
}

/** Power mel spectrogram, centred frames with reflected edges: values [frame * mels + mel]. */
export function melSpectrogram(
  x: Float32Array,
  o: { rate: number; nFft: number; hop: number; mels: number; fmin: number; fmax: number },
): { data: Float64Array; frames: number } {
  const { nFft, hop, mels } = o;
  const fft = fftOf(nFft);
  const win = hann(nFft);
  const filters = sparse(`slaney:${mels}:${nFft}:${o.rate}:${o.fmin}:${o.fmax}`, () =>
    slaneyFilters(mels, nFft, o.rate, o.fmin, o.fmax),
  );
  const padded = reflectPad(x, nFft / 2, nFft / 2);
  const frames = 1 + Math.floor(x.length / hop);
  const data = new Float64Array(frames * mels);
  const re = new Float64Array(nFft);
  const im = new Float64Array(nFft);
  const power = new Float64Array(nFft / 2 + 1);
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < nFft; i++) {
      re[i] = ((padded[t * hop + i] ?? 0) as number) * (win[i] as number);
      im[i] = 0;
    }
    fft.forward(re, im);
    for (let k = 0; k < power.length; k++) power[k] = (re[k] as number) ** 2 + (im[k] as number) ** 2;
    for (let m = 0; m < mels; m++) {
      const { w, from } = filters[m] as { w: Float64Array; from: number };
      let s = 0;
      for (let k = 0; k < w.length; k++) s += (w[k] as number) * (power[from + k] as number);
      data[t * mels + m] = s;
    }
  }
  return { data, frames };
}

/** Whisper's log-mel input [mels, 3000] for up to 30 s of 16 kHz audio. */
export function whisperMel(x: Float32Array, mels: number): Float32Array {
  const audio = new Float32Array(480_000);
  audio.set(x.subarray(0, 480_000));
  const { data } = melSpectrogram(audio, { rate: 16000, nFft: 400, hop: 160, mels, fmin: 0, fmax: 8000 });
  const out = new Float32Array(mels * 3000);
  let max = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < mels * 3000; i++) {
    const v = Math.log10(Math.max(1e-10, data[i] as number));
    data[i] = v;
    if (v > max) max = v;
  }
  for (let t = 0; t < 3000; t++)
    for (let m = 0; m < mels; m++) out[m * 3000 + t] = (Math.max(data[t * mels + m] as number, max - 8) + 4) / 4;
  return out;
}

/** CLAP's input [1001, 64] (dB mel) for 10 s of 48 kHz audio; shorter clips repeat, then pad. */
export function clapMel(x: Float32Array): Float32Array {
  const n = 480_000;
  const audio = new Float32Array(n);
  if (x.length >= n) audio.set(x.subarray(0, n));
  else if (x.length) {
    const times = Math.floor(n / x.length);
    for (let i = 0; i < times; i++) audio.set(x, i * x.length);
  }
  const { data } = melSpectrogram(audio, { rate: 48000, nFft: 1024, hop: 480, mels: 64, fmin: 50, fmax: 14000 });
  return Float32Array.from(data, (v) => 10 * Math.log10(Math.max(1e-10, v)));
}

const kaldiMel = (hz: number) => 1127 * Math.log(1 + hz / 700);

/** Kaldi filter-bank features (80 mel, 25/10 ms, Hamming), mean-normalised, for speaker models: [frames, 80]. */
export function kaldiFbank(x: Float32Array, mels = 80): { data: Float32Array; frames: number } {
  const size = 400;
  const hop = 160;
  const nFft = 512;
  const frames = x.length < size ? 0 : 1 + Math.floor((x.length - size) / hop);
  const out = new Float32Array(frames * mels);
  if (!frames) return { data: out, frames };
  const fft = fftOf(nFft);
  const win = Float64Array.from({ length: size }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (size - 1)));
  const filters = sparse(`kaldi:${mels}`, () => {
    const lo = kaldiMel(20);
    const step = (kaldiMel(8000) - lo) / (mels + 1);
    return Array.from({ length: mels }, (_, m) => {
      const [a, b, c] = [lo + m * step, lo + (m + 1) * step, lo + (m + 2) * step];
      return Float64Array.from({ length: nFft / 2 }, (_, k) => {
        const f = kaldiMel((k * 16000) / nFft);
        return Math.max(0, Math.min((f - a) / (b - a), (c - f) / (c - b)));
      });
    });
  });
  const re = new Float64Array(nFft);
  const im = new Float64Array(nFft);
  const mean = new Float64Array(mels);
  for (let t = 0; t < frames; t++) {
    re.fill(0);
    im.fill(0);
    let dc = 0;
    for (let i = 0; i < size; i++) {
      const v = (x[t * hop + i] as number) * 32768;
      re[i] = v;
      dc += v;
    }
    dc /= size;
    for (let i = 0; i < size; i++) re[i] = (re[i] as number) - dc;
    for (let i = size - 1; i > 0; i--) re[i] = (re[i] as number) - 0.97 * (re[i - 1] as number);
    re[0] = (re[0] as number) * 0.03;
    for (let i = 0; i < size; i++) re[i] = (re[i] as number) * (win[i] as number);
    fft.forward(re, im);
    for (let m = 0; m < mels; m++) {
      const { w, from } = filters[m] as { w: Float64Array; from: number };
      let s = 0;
      for (let k = 0; k < w.length; k++)
        s += (w[k] as number) * ((re[from + k] as number) ** 2 + (im[from + k] as number) ** 2);
      const v = Math.log(Math.max(1.1920929e-7, s));
      out[t * mels + m] = v;
      mean[m] = (mean[m] as number) + v;
    }
  }
  for (let t = 0; t < frames; t++)
    for (let m = 0; m < mels; m++) out[t * mels + m] = (out[t * mels + m] as number) - (mean[m] as number) / frames;
  return { data: out, frames };
}

/* ------------------------------------------------------------------ vectors */

export function normalize(v: ArrayLike<number>): Float32Array {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += (v[i] as number) ** 2;
  const n = Math.sqrt(s) || 1;
  return Float32Array.from(v, (x) => x / n);
}

/** Cosine similarity of two unit vectors. */
export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] as number) * (b[i] as number);
  return s;
}

/** Numbers that look random but repeat for the same seed (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Normally distributed noise. */
export function gaussian(n: number, random: () => number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 2) {
    const r = Math.sqrt(-2 * Math.log(1 - random()));
    const a = 2 * Math.PI * random();
    out[i] = r * Math.cos(a);
    if (i + 1 < n) out[i + 1] = r * Math.sin(a);
  }
  return out;
}
