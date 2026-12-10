import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.ts';
import type { TashkeelEngine } from './tashkeel.ts';

/*
 * Local tashkeel with the rawi-ensemble model (TigreGotico/rawi-ensemble on Hugging Face,
 * Apache-2.0; checked 2026-12-07): a gated ensemble of two BiLSTMs in one ONNX graph, run with
 * onnxruntime-node on the CPU. Free and offline, a few milliseconds per line.
 *
 * I/O (from the model card): input `input` int64 [1, N] = ids of the NFD letters with every
 * mark removed (vocab.json char_to_idx, 1 = unknown); output `gated_cls` int64 [1, N] = one
 * diacritic class per position (vocab.json diac_to_idx; 0 = none).
 *
 * The model also predicts hamza and madda (NFD splits أ into ا + hamza). Those change the
 * letter, so we keep the hamza and madda the text already has and take only harakat, shadda,
 * sukun, tanween and the dagger alef from the model.
 *
 * Files are pinned to one revision and checked against SHA-256 before use.
 */
const REPO = 'TigreGotico/rawi-ensemble';
const REVISION = 'de3fca3a2f24cf7315a955ba09f73def025209d8';
export const LOCAL_MODEL = {
  id: 'rawi-ensemble-int8',
  label: 'rawi-ensemble (int8)',
  source: `https://huggingface.co/${REPO}`,
  license: 'Apache-2.0',
  files: [
    {
      name: 'rawi_ensemble.int8.onnx',
      size: 4942235,
      sha256: '429333d9825ca70d2482885547a61a41fdcd6f67d7b96bb09e852fdcf3bd266c',
    },
    { name: 'vocab.json', size: 3334, sha256: '5a8972bc1c5985092973d543d8b04f4c9317b2d11625c242420baf69bb4bf037' },
  ],
};
const TOTAL = LOCAL_MODEL.files.reduce((a, f) => a + f.size, 0);

const modelDir = () => path.join(dataDir(), 'models', `rawi-ensemble-${REVISION.slice(0, 8)}`);

export function localModelStatus(): { ready: boolean; bytes: number; dir: string; source: string; license: string } {
  const dir = modelDir();
  const ready = LOCAL_MODEL.files.every((f) => fs.existsSync(path.join(dir, f.name)));
  return { ready, bytes: TOTAL, dir, source: LOCAL_MODEL.source, license: LOCAL_MODEL.license };
}

const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/** Download the model files (about 5 MB) once; each is checked before it is kept. */
export async function downloadLocalModel(
  onProgress?: (done: number, total: number) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<{ dir: string }> {
  const dir = modelDir();
  fs.mkdirSync(dir, { recursive: true });
  let done = 0;
  for (const f of LOCAL_MODEL.files) {
    const target = path.join(dir, f.name);
    if (fs.existsSync(target)) {
      done += f.size;
      continue;
    }
    const res = await fetchImpl(`https://huggingface.co/${REPO}/resolve/${REVISION}/${f.name}`, {
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok || !res.body) throw new Error(`Downloading ${f.name} failed: HTTP ${res.status}`);
    const chunks: Buffer[] = [];
    for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(c));
      done += c.byteLength;
      onProgress?.(Math.min(done, TOTAL), TOTAL);
    }
    const buf = Buffer.concat(chunks);
    if (sha256(buf) !== f.sha256) throw new Error(`${f.name} did not match its checksum; not kept.`);
    fs.writeFileSync(`${target}.part`, buf);
    fs.renameSync(`${target}.part`, target);
  }
  onProgress?.(TOTAL, TOTAL);
  session = null;
  return { dir };
}

/* ------------------------------------------------------------------ inference */

/** onnxruntime-node 1.31 ships binaries for macOS arm64, Linux and Windows (x64, arm64), not macOS Intel. */
export const localEngineSupported = (platform = process.platform, arch = process.arch) =>
  !(platform === 'darwin' && arch === 'x64');

type Ort = typeof import('onnxruntime-node');
interface Loaded {
  run: (ids: BigInt64Array) => Promise<BigInt64Array>;
  charId: Map<string, number>;
  classes: string[];
}
let session: Promise<Loaded> | null = null;

function load(): Promise<Loaded> {
  if (session) return session;
  session = (async () => {
    const st = localModelStatus();
    if (!st.ready) throw new Error('The local tashkeel model is not downloaded yet (about 5 MB). Download it first.');
    // Loaded on first use so the CLI and app start without the native runtime.
    if (!localEngineSupported())
      throw new Error(
        'The local tashkeel engine does not run on Intel Macs (onnxruntime-node ships no macOS Intel build). Use Claude, Gemini or a cloud engine.',
      );
    const ort = (await import('onnxruntime-node')) as unknown as Ort & { default?: Ort };
    const rt = (ort.InferenceSession ? ort : ort.default) as Ort;
    const s = await rt.InferenceSession.create(path.join(st.dir, LOCAL_MODEL.files[0]?.name ?? ''));
    const vocab = JSON.parse(fs.readFileSync(path.join(st.dir, 'vocab.json'), 'utf8')) as {
      char_to_idx: Record<string, number>;
      diac_to_idx: Record<string, number>;
    };
    const classes: string[] = [];
    for (const [marks, i] of Object.entries(vocab.diac_to_idx)) classes[i] = marks;
    const loaded: Loaded = {
      charId: new Map(Object.entries(vocab.char_to_idx)),
      classes,
      run: async (ids: BigInt64Array) => {
        const out = await s.run({ input: new rt.Tensor('int64', ids, [1, ids.length]) });
        return out.gated_cls?.data as BigInt64Array;
      },
    };
    return loaded;
  })().catch((e) => {
    session = null;
    throw e;
  });
  return session;
}

const IS_MARK = /\p{M}/u;
/** Hamza above/below and madda: part of the letter, never taken from the model. */
const LETTER_MARKS = /[\u{0653}-\u{0655}]/gu;
/** Marks the model may give: harakat, tanween, shadda, sukun, dagger alef. */
const MODEL_MARKS = /[\u{064B}-\u{0652}\u{0670}]/u;
const ARABIC_LETTER = /[\u{0621}-\u{064A}\u{0671}-\u{06D3}]/u;

interface Encoded {
  ids: number[];
  /** Per word: where it starts in ids, and its letters with the hamza/madda marks it had. */
  spans: { start: number; bases: { ch: string; keep: string }[] }[];
}

/** One id sequence for the whole line (the model uses the context), remembering each word. */
export function encodeLine(words: string[], charId: Map<string, number>): Encoded {
  const ids: number[] = [];
  const spans: Encoded['spans'] = [];
  words.forEach((w, n) => {
    if (n) ids.push(charId.get(' ') ?? 1);
    const bases: { ch: string; keep: string }[] = [];
    for (const c of w.normalize('NFD')) {
      if (IS_MARK.test(c)) {
        const last = bases.at(-1);
        if (last && c.match(LETTER_MARKS)) last.keep += c;
        continue;
      }
      bases.push({ ch: c, keep: '' });
    }
    spans.push({ start: ids.length, bases });
    for (const b of bases) ids.push(charId.get(b.ch) ?? 1);
  });
  return { ids, spans };
}

/** Put the model's marks back on the letters; hamza and madda stay as written. */
export function decodeLine(
  words: string[],
  enc: Encoded,
  cls: ArrayLike<bigint | number>,
  classes: string[],
): string[] {
  return words.map((w, n) => {
    const s = enc.spans[n];
    if (!s || !ARABIC_LETTER.test(w)) return w;
    let out = '';
    s.bases.forEach((b, i) => {
      const marks = ARABIC_LETTER.test(b.ch)
        ? [...(classes[Number(cls[s.start + i])] ?? '')].filter((c) => MODEL_MARKS.test(c)).join('')
        : '';
      out += b.ch + b.keep + marks;
    });
    return out.normalize('NFC');
  });
}

/** Diacritize one line given as words. */
export async function diacritizeWords(words: string[]): Promise<string[]> {
  const m = await load();
  const enc = encodeLine(words, m.charId);
  if (!enc.ids.length) return words;
  const cls = await m.run(BigInt64Array.from(enc.ids.map(BigInt)));
  return decodeLine(words, enc, cls, m.classes);
}

export const localTashkeel: TashkeelEngine = {
  id: 'rawi-local',
  label: 'rawi-ensemble (local)',
  keyProvider: '',
  needsKey: false,
  local: true,
  models: [{ id: LOCAL_MODEL.id, label: LOCAL_MODEL.label, note: 'Free, offline' }],
  defaultModel: LOCAL_MODEL.id,
  async diacritize(_key, _model, lines) {
    const out: string[][] = [];
    for (const l of lines) out.push(await diacritizeWords(l));
    return out;
  },
};

/** Forget the loaded session (tests, or after the files change). */
export function resetLocalModel(): void {
  session = null;
}
