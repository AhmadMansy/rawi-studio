import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { dataDir } from './paths.ts';
import { localEngineSupported } from './tashkeel-local.ts';

/*
 * Models that run inside Rawi (ONNX on the CPU, no Python, no account): speech-to-text, noise removal,
 * speaker checks, sound effects… Each is downloaded on request from Hugging Face, pinned to one revision
 * and checked against SHA-256, into <data>/models. Repositories, files and licences checked 2026-12-25.
 *
 * Only models whose code and weights allow commercial use are listed. Rehosted weights are judged by
 * their original licence: Open-Unmix UMX-L, for one, is labelled MIT in places but is CC BY-NC-SA, so
 * vocals are separated with HTDemucs (MIT). A model with `terms` is only downloaded after a person has
 * accepted them in the app or on the command line; agents (MCP, API) cannot accept.
 */

export interface ModelFile {
  name: string;
  size: number;
  sha256: string;
  /** Another repository to take this file from. */
  from?: { repo: string; revision: string };
}

export interface ModelTerms {
  id: string;
  /** What the person must know, in plain words (the app translates by id). */
  points: string[];
  links: { label: string; url: string }[];
}

export interface AudioModel {
  id: string;
  label: string;
  license: string;
  terms?: ModelTerms;
  /** Other models this one works with; downloaded together. */
  needs?: string[];
  /** Attribution the licence asks us to show. */
  credit?: string;
  repo: string;
  revision: string;
  files: ModelFile[];
}

/** Stability AI Community License (last updated 2024-07-05) and Gemma Terms of Use, read 2026-12-25. */
const STABLE_AUDIO_TERMS: ModelTerms = {
  id: 'stable-audio-3',
  points: [
    'Free for people and organisations with under 1,000,000 US dollars of yearly revenue; above that Stability AI sells a licence.',
    'For commercial use, register with Stability AI first (free, at the link).',
    'The sounds you make are yours. You may not use them to train a foundation model, or for anything on the prohibited-use lists.',
  ],
  links: [
    { label: 'Stability AI Community License', url: 'https://stability.ai/community-license-agreement' },
    { label: 'Register for commercial use', url: 'https://stability.ai/community-license' },
    { label: 'Gemma Terms of Use', url: 'https://ai.google.dev/gemma/terms' },
    { label: 'Gemma Prohibited Use Policy', url: 'https://ai.google.dev/gemma/prohibited_use_policy' },
  ],
};

export const AUDIO_MODELS: AudioModel[] = [
  {
    id: 'vad',
    label: 'Silero VAD',
    license: 'MIT',
    repo: 'onnx-community/silero-vad',
    revision: 'e71cae966052b992a7eca6b17738916ce0eca4ec',
    files: [
      {
        name: 'onnx/model.onnx',
        size: 2243022,
        sha256: 'a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808',
      },
    ],
  },
  {
    id: 'denoise',
    label: 'DeepFilterNet3',
    license: 'MIT',
    repo: 'soniqo/DeepFilterNet3-ONNX',
    revision: '63d8ba442ba900143c468b798e94a04009b2f0c9',
    files: [
      {
        name: 'deepfilter.onnx',
        size: 8608859,
        sha256: 'e1157049059434ae0d5857e32c812abea227b975e946b2eb64d001abbce156d3',
      },
      {
        name: 'deepfilter-auxiliary.bin',
        size: 126976,
        sha256: '47e84480f823ab95bee69d9f8a2344074e3d8e7dbb4370d44785b91698a4dca1',
      },
    ],
  },
  {
    id: 'separate',
    label: 'HTDemucs',
    license: 'MIT',
    repo: 'timcsy/demucs-web-onnx',
    revision: '92e33df61cfc9eb820272aaa62d2ef6dcf4d950d',
    files: [
      {
        name: 'htdemucs_embedded.onnx',
        size: 180534758,
        sha256: 'e5e425c17683f163a472462eb5f5a4ffcd11c31858d57fbd0833b012d8b88077',
      },
    ],
  },
  {
    id: 'speaker',
    label: 'WeSpeaker ResNet34-LM',
    license: 'CC-BY-4.0',
    credit: 'WeSpeaker (wenet-e2e), VoxCeleb ResNet34-LM',
    repo: 'onnx-community/wespeaker-voxceleb-resnet34-LM',
    revision: '6a61a1833ff2583aabeba044f5c8221f00b67ceb',
    files: [
      {
        name: 'onnx/model.onnx',
        size: 26535549,
        sha256: '3955447b0499dc9e0a4541a895df08b03c69098eba4e56c02b5603e9f7f4fcbb',
      },
      {
        name: 'preprocessor_config.json',
        size: 371,
        sha256: 'a81bbded0530b1bf5c3d395d2c5c7c266686e348be5989171290ace960f24ec2',
      },
    ],
  },
  {
    id: 'diarize',
    needs: ['speaker'],
    label: 'pyannote segmentation 3.0',
    license: 'MIT',
    repo: 'onnx-community/pyannote-segmentation-3.0',
    revision: '733a93b6473d019a773298e08cefa686894b1854',
    files: [
      {
        name: 'onnx/model.onnx',
        size: 5986908,
        sha256: '057ee564753071c0b09b5b611648b50ac188d50846bff5f01e9f7bbf1591ea25',
      },
    ],
  },
  {
    id: 'whisper-small',
    needs: ['vad'],
    label: 'Whisper small',
    license: 'MIT',
    repo: 'onnx-community/whisper-small_timestamped',
    revision: '65caa70f294b46e1c33ff820aae6b16d048ab818',
    files: [
      {
        name: 'onnx/encoder_model_int8.onnx',
        size: 92240465,
        sha256: '496dac83b9392d70cc6f5d54a0abf0d6965e3fbf429910377e8c30dfecb2e1a7',
      },
      {
        name: 'onnx/decoder_model_merged_int8.onnx',
        size: 156795750,
        sha256: 'c831996a6d5a535cf17447b0d7ecc36da6b72696e6fb906852ba6136b9199abb',
      },
      { name: 'config.json', size: 2227, sha256: '457854d452f17661e197d74aee12b8e74fb75ba30ebfaa7426d0d61ea1e08a18' },
      {
        name: 'generation_config.json',
        size: 3893,
        sha256: 'f538b28220c6a6d6f1af1458d4141cacb4ef4963df3de98a19490440c412ddf0',
      },
      { name: 'vocab.json', size: 1036584, sha256: '50d6a919f0a0601d56a04eb583c780d18553aa388254ba3158eb6a00f13e2c1a' },
      {
        name: 'added_tokens.json',
        size: 34604,
        sha256: '9715fd2243b6f06a5858b5e32950d2853f73dd5bc201aafcf76f5082a2d8acd1',
      },
    ],
  },
  {
    id: 'whisper-turbo',
    needs: ['vad'],
    label: 'Whisper large-v3 turbo',
    license: 'MIT',
    repo: 'onnx-community/whisper-large-v3-turbo_timestamped',
    revision: 'b3f77bf9a8c4d5ea3415827033d1ffea7955fd9a',
    files: [
      {
        name: 'onnx/encoder_model_q4.onnx',
        size: 425003939,
        sha256: '41ad35ee01012d68837d142d74de34d3bb32dc040a61817de470011219b1b1eb',
      },
      {
        name: 'onnx/decoder_model_merged_q4.onnx',
        size: 334207912,
        sha256: '6bf129462f6bc8722726291e3fdbd8bc07000f66336b4ef1387d5d8d636f4186',
      },
      { name: 'config.json', size: 1330, sha256: '32c02d1dfb9a93ff236cdcf0f741f8f3a4cedb437c407a361a022451ac009131' },
      {
        name: 'generation_config.json',
        size: 3797,
        sha256: '8568ddf83476167b4607014956b87142763fa6923e71259a606734beb39bdfc8',
      },
      { name: 'vocab.json', size: 1036558, sha256: 'e2aa043ef015641d363d8288e7c241c85e36a5c761fb303598e0710233344387' },
      {
        name: 'added_tokens.json',
        size: 34648,
        sha256: '3c51f66c4c21f9e126970078f11ae77a78c74aee8df606ee9daba86e467108e0',
      },
    ],
  },
  {
    id: 'whisper-dialect',
    needs: ['vad'],
    label: 'Whisper small, Arabic dialects',
    license: 'Apache-2.0',
    repo: 'onnx-community/whisper-small-arabic-dialectal-v2-ONNX',
    revision: 'd06e3b21206cb5d1b356c2011012c1f722bd7b75',
    files: [
      {
        name: 'onnx/encoder_model_int8.onnx',
        size: 98075781,
        sha256: '6b0c1c7a57d2d745b49caf26e946ff6a513e7978b9cbb8e94a05bc046283d634',
      },
      {
        name: 'onnx/decoder_model_merged_q4.onnx',
        size: 257725907,
        sha256: 'cad15419de2f50d4f8c4e8535fe1300a7373dc4513972bf34e18b80296c23ea4',
      },
      { name: 'config.json', size: 1202, sha256: 'aa47c8d7b14818f4d7c7b8b312e5dcc3ebd4ecd857f3a0503db56e3ce512d961' },
      {
        name: 'generation_config.json',
        size: 2992,
        sha256: '6df67bad3001af65f0dc01adf6f88333ac8e73ac8089f7aa980a24748492e539',
      },
      // The fine-tune keeps Whisper's vocabulary but its repository leaves it out.
      {
        name: 'vocab.json',
        size: 1036584,
        sha256: '50d6a919f0a0601d56a04eb583c780d18553aa388254ba3158eb6a00f13e2c1a',
        from: {
          repo: 'onnx-community/whisper-small_timestamped',
          revision: '65caa70f294b46e1c33ff820aae6b16d048ab818',
        },
      },
    ],
  },
  {
    id: 'whisper-quran',
    needs: ['vad'],
    label: 'Whisper base, Quran (Tarteel)',
    license: 'Apache-2.0',
    repo: 'YunusZJ/whisper-base-ar-quran-ONNX',
    revision: '51357169bad27dbd0521bdc5fde9ab168ec7e914',
    files: [
      {
        name: 'onnx/encoder_model_int8.onnx',
        size: 23145751,
        sha256: 'c0130e092aba9e81a7c6bd4bf1c748da992fd3a99dea5743be306b192ca66591',
      },
      {
        name: 'onnx/decoder_model_merged_q4.onnx',
        size: 140041318,
        sha256: '60e00f6758db73cb9eb88e7896bda62dd541109d0c641705a69e6d7a960258fd',
      },
      { name: 'config.json', size: 1245, sha256: '65eeb63f04d930d445bf8a7cd5c1ab41234c507e29a3f77a6ae9d9cb342b3cca' },
      {
        name: 'generation_config.json',
        size: 3867,
        sha256: '6a3cf66c688e93e0a035989d1bddc8967c8089dd0a44b8a2a463593803d6a34d',
      },
      { name: 'vocab.json', size: 835528, sha256: '6788c80b082e9b0d1393147d3a3e62ba19285ac0c82ace8e5ef00f37ead58971' },
      {
        name: 'added_tokens.json',
        size: 2108,
        sha256: '5687ef031827f4c9fa3e7cbdd7fd915de0d6c7c6416463a28c63cbe1cf99a07a',
      },
    ],
  },
  {
    id: 'naturalness',
    label: 'UTMOS22 strong',
    license: 'MIT',
    repo: 'OpenVoiceOS-Model-Exports/utmos-onnx',
    revision: '417c324a2fbdaea0ed5db3c719ff108e18b8f019',
    files: [
      {
        name: 'utmos22_strong.onnx',
        size: 411462406,
        sha256: 'ece7ddb0999d0f12ffe8d7586b3618b8b6fa89269b5152288e4440d686409f69',
      },
    ],
  },
  {
    id: 'watermark',
    label: 'AudioSeal 16-bit',
    license: 'MIT',
    repo: 'DarumaHQ/audioseal-onnx',
    revision: '55477a4c93a98fd9c38f59173d506c7e9a803589',
    files: [
      {
        name: 'audioseal_generator_16bits.onnx',
        size: 58818989,
        sha256: 'a413f9653f1724554744343e65153a5c1e28b1dc0d58a586d6102f57367f6aab',
      },
      {
        name: 'audioseal_detector_16bits.onnx',
        size: 34662285,
        sha256: '87ba889b5c097c5e046f44ba916f57b363d88fdaeaf2a4e671faa752eb8e056a',
      },
    ],
  },
  {
    id: 'text-search',
    label: 'multilingual-e5-small',
    license: 'MIT',
    repo: 'Xenova/multilingual-e5-small',
    revision: '761b726dd34fb83930e26aab4e9ac3899aa1fa78',
    files: [
      {
        name: 'onnx/model_quantized.onnx',
        size: 118308185,
        sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
      },
      {
        name: 'tokenizer.json',
        size: 17082730,
        sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
      },
      {
        name: 'tokenizer_config.json',
        size: 443,
        sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
      },
    ],
  },
  {
    id: 'sound-search',
    label: 'CLAP (larger, general)',
    license: 'Apache-2.0',
    repo: 'Xenova/larger_clap_general',
    revision: 'd78c3994912c441f0151a5cc44d86f6b7bf4c861',
    files: [
      {
        name: 'onnx/audio_model_quantized.onnx',
        size: 78155433,
        sha256: '320b831d0043d36aa8cfad0f36b64b7c597fa9ff01a5a9b505e37632923cf9ac',
      },
      {
        name: 'onnx/text_model_quantized.onnx',
        size: 126603263,
        sha256: '045614ce697750cf8876cb965ebfad3ef2d0ae7900dda897d7569f7be86521cd',
      },
      {
        name: 'tokenizer.json',
        size: 2108774,
        sha256: 'dc239041d98de27ffc3975473a1a23e3db4c937b23c138c38bbc66588bd247e5',
      },
      {
        name: 'tokenizer_config.json',
        size: 1392,
        sha256: '2c964a338683aec3695ea37687271e75b40905233f5d2a5bbb9be8cb40c4d0a0',
      },
      {
        name: 'preprocessor_config.json',
        size: 541,
        sha256: '9739f58296aa6f9ac18008fd0150fb2649bc554985fbde86d0a4041c882ac753',
      },
    ],
  },
  {
    id: 'sfx',
    label: 'Stable Audio 3 Small SFX',
    license: 'Stability AI Community License; text encoder: Gemma Terms of Use',
    terms: STABLE_AUDIO_TERMS,
    credit: 'Powered by Stability AI',
    repo: 'moonbox-dev/stable-audio-3-small-sfx-ONNX',
    revision: 'b1437122ba944578c4bdca23b9804418cd747a96',
    files: [
      {
        name: 'fp16/text_encoder.onnx',
        size: 564043717,
        sha256: '64b1d9358fb387a89106545b213014f60ca8429b93e574f01388fb53d11b5896',
      },
      {
        name: 'fp16/dit.onnx',
        size: 920812042,
        sha256: '8b7a8a4205e614cbf481463fa44ad018ec23c41f85b5838dd40b7fd2ec1ffb1f',
      },
      {
        name: 'fp16/decoder.onnx',
        size: 109611941,
        sha256: '63cd2c8d330853edc7f8691682bc8c21dd7a9ba51fd100aba3f2fb37032b3a02',
      },
      {
        name: 'fp16/tokenizer.json',
        size: 34362429,
        sha256: '7794135caa3ea73918949c902a781cc61dab674a4b59c17d85931c77c1114cbd',
      },
      {
        name: 'fp16/config.json',
        size: 553,
        sha256: '3c64b006074c48300766e82aaee2034711836907fd84022c2dca75dc3fb7f945',
      },
      { name: 'LICENSE.md', size: 11852, sha256: 'd6f6b1a4dce5c852bd6d7d9482d002baf0ccdb71e662250b73be9eec8764ee8d' },
      {
        name: 'LICENSE_GEMMA.md',
        size: 10541,
        sha256: 'e77acc0d3163bb7534675045c584b4d04b387b529239fc4b3647da0a01ba4745',
      },
      { name: 'NOTICE', size: 1275, sha256: '15ca12ccd3e4f80ba5270d71656ad2d19a02f577a1a439b66ecea3b9a70362ad' },
    ],
  },
  {
    id: 'sfx-lite',
    label: 'Stable Audio 3 Small SFX (4-bit)',
    license: 'Stability AI Community License; text encoder: Gemma Terms of Use',
    terms: STABLE_AUDIO_TERMS,
    credit: 'Powered by Stability AI',
    repo: 'emojiiii98/magekit-stable-audio-3-small-sfx-q4-onnx',
    revision: 'fa4a98b6ab7cd6214c65a9495f5d40b7623834f2',
    files: [
      {
        name: 'onnx/text_encoder_q4.onnx',
        size: 586197,
        sha256: '56672f117a444f8bf382d777cb5099854c7b2435bd7d98198370bcfcb550011d',
      },
      {
        name: 'onnx/text_encoder_q4-00.data',
        size: 98697216,
        sha256: '2bc7f05ce0cfae7d3665b9f712b861eca6dd7430792eda41547f0ccd3b644a1b',
      },
      {
        name: 'onnx/text_encoder_q4-01.data',
        size: 48193536,
        sha256: 'd8ada23ec53b68a8e3dee86af3194f7d6eadba5dffbb0fddaabaaef3dddd0c36',
      },
      {
        name: 'onnx/dit_q4.onnx',
        size: 2856888,
        sha256: 'dd0439b64f6aa1266dae857c9cbac9400055a606c000030c9f70c72bd5992f4e',
      },
      {
        name: 'onnx/dit_q4-00.data',
        size: 99934208,
        sha256: '903c60d51c7532260dfcc8b192ebf0d9a7ff3cd86b3f37063b1e4a399ca92bf7',
      },
      {
        name: 'onnx/dit_q4-01.data',
        size: 99237888,
        sha256: '2c21c200b9acf5f015c6de70551ae993fe5b40b7f4afbdaee05a26b0a24c946a',
      },
      {
        name: 'onnx/dit_q4-02.data',
        size: 72529920,
        sha256: '0c81ed45c379f37a7aa4c53cb1bf80cdc1789b40093656cd0ea26a43b1a00f1c',
      },
      {
        name: 'onnx/decoder_q4.onnx',
        size: 642289,
        sha256: '2f0081a7a157681ca4f6969be05b2d8f27fab7fd0b841852087ba9324f0dfe32',
      },
      {
        name: 'onnx/decoder_q4-00.data',
        size: 30720000,
        sha256: 'e2f1f60d764371ba7e74c67c85e76ed285f3de6823bda20b3c5a719f00bb36c4',
      },
      {
        name: 'tokenizer.json',
        size: 34362429,
        sha256: '7794135caa3ea73918949c902a781cc61dab674a4b59c17d85931c77c1114cbd',
      },
      { name: 'LICENSE.md', size: 11852, sha256: 'd6f6b1a4dce5c852bd6d7d9482d002baf0ccdb71e662250b73be9eec8764ee8d' },
      {
        name: 'LICENSE_GEMMA.md',
        size: 10541,
        sha256: 'e77acc0d3163bb7534675045c584b4d04b387b529239fc4b3647da0a01ba4745',
      },
      { name: 'NOTICE', size: 1833, sha256: '5abeaf5712538713ec9a7331af9ea074d085af82b07af74ecb2f374926cfdfa2' },
    ],
  },
  {
    id: 'music',
    label: 'Stable Audio 3 Small Music',
    license: 'Stability AI Community License; text encoder: Gemma Terms of Use',
    terms: STABLE_AUDIO_TERMS,
    credit: 'Powered by Stability AI',
    repo: 'moonbox-dev/stable-audio-3-small-music-ONNX',
    revision: '07dc16ef10feca65ef610aed3ac02b5784d26bda',
    files: [
      {
        name: 'fp16/text_encoder.onnx',
        size: 564043717,
        sha256: 'c30c54f420e3837d223ed45e46aa54641ec609a494493e587fbc99f30ba1ba4a',
      },
      {
        name: 'fp16/dit.onnx',
        size: 920812042,
        sha256: '21823d3fecadf69074898ca4176d85c6633fdf4d98f276dff0b760f4b84cfd5b',
      },
      {
        name: 'fp16/decoder.onnx',
        size: 109611941,
        sha256: '63cd2c8d330853edc7f8691682bc8c21dd7a9ba51fd100aba3f2fb37032b3a02',
      },
      {
        name: 'fp16/tokenizer.json',
        size: 34362429,
        sha256: '7794135caa3ea73918949c902a781cc61dab674a4b59c17d85931c77c1114cbd',
      },
      {
        name: 'fp16/config.json',
        size: 555,
        sha256: '54776283c2442accdbbc309df3fbcb41c87fe96a0676f310a91abce62bfb965b',
      },
      { name: 'LICENSE.md', size: 11852, sha256: 'd6f6b1a4dce5c852bd6d7d9482d002baf0ccdb71e662250b73be9eec8764ee8d' },
      {
        name: 'LICENSE_GEMMA.md',
        size: 10541,
        sha256: 'e77acc0d3163bb7534675045c584b4d04b387b529239fc4b3647da0a01ba4745',
      },
      { name: 'NOTICE', size: 1279, sha256: '0e3919eaf0457149b7d26a570be82652dfa89b4212b12fc953aaefe27d1bcb59' },
    ],
  },
];

export function audioModel(id: string): AudioModel {
  const m = AUDIO_MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`Unknown model "${id}". Known: ${AUDIO_MODELS.map((x) => x.id).join(', ')}`);
  return m;
}

const sizeOf = (m: AudioModel) => m.files.reduce((a, f) => a + f.size, 0);
const modelsRoot = () => path.join(dataDir(), 'models');
const dirOf = (m: AudioModel) => path.join(modelsRoot(), `${m.id}-${m.revision.slice(0, 8)}`);

/* -------------------------------------------------------------------- terms */

const termsFile = () => path.join(modelsRoot(), 'terms.json');

function acceptedTerms(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(termsFile(), 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Record that the person at this computer accepted a model's terms. Never call it for an agent. */
export function acceptModelTerms(id: string): void {
  const m = audioModel(id);
  if (!m.terms) return;
  fs.mkdirSync(modelsRoot(), { recursive: true });
  fs.writeFileSync(
    termsFile(),
    `${JSON.stringify({ ...acceptedTerms(), [m.terms.id]: new Date().toISOString() }, null, 2)}\n`,
  );
}

/* ------------------------------------------------------------------- status */

export interface AudioModelStatus {
  id: string;
  label: string;
  license: string;
  credit?: string;
  source: string;
  terms?: ModelTerms;
  /** Terms already accepted, or none needed. */
  accepted: boolean;
  bytes: number;
  ready: boolean;
  /** Download running now, 0–1. */
  progress?: number;
}

const downloads = new Map<string, { done: number; total: number; abort: AbortController; promise: Promise<void> }>();

const hasFile = (m: AudioModel, f: ModelFile) => {
  try {
    return fs.statSync(path.join(dirOf(m), f.name)).size === f.size;
  } catch {
    return false;
  }
};

const filesReady = (m: AudioModel) => m.files.every((f) => hasFile(m, f));

export const modelReady = (id: string): boolean => {
  const m = audioModel(id);
  return filesReady(m) && (m.needs ?? []).every(modelReady);
};

export function audioModels(): AudioModelStatus[] {
  const ok = acceptedTerms();
  return AUDIO_MODELS.map((m) => {
    const d = downloads.get(m.id);
    return {
      id: m.id,
      label: m.label,
      license: m.license,
      ...(m.credit ? { credit: m.credit } : {}),
      source: `https://huggingface.co/${m.repo}`,
      ...(m.terms ? { terms: m.terms } : {}),
      accepted: !m.terms || Boolean(ok[m.terms.id]),
      bytes: sizeOf(m),
      ready: modelReady(m.id),
      ...(d ? { progress: d.done / d.total } : {}),
    };
  });
}

/** A feature was used before its model was downloaded. */
export class ModelMissingError extends Error {
  modelId: string;
  constructor(m: AudioModel) {
    super(
      `${m.label} is not downloaded yet (${Math.max(1, Math.round(sizeOf(m) / 1e6))} MB). Download it in Settings → Models on this computer, or run: rawi models download ${m.id}`,
    );
    this.modelId = m.id;
  }
}

export function requireModel(...ids: string[]): void {
  for (const id of ids) if (!modelReady(id)) throw new ModelMissingError(audioModel(id));
}

/* ----------------------------------------------------------------- download */

export interface DownloadOptions {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

/** Download a model once. An interrupted download continues where it stopped. */
export function downloadModel(id: string, o: DownloadOptions = {}): Promise<void> {
  const m = audioModel(id);
  const running = downloads.get(id);
  if (running) return running.promise;
  if (m.terms && !acceptedTerms()[m.terms.id])
    return Promise.reject(
      new Error(
        `${m.label} has licence terms that a person must accept first: open Settings → Models on this computer, or run: rawi models download ${m.id} --accept`,
      ),
    );
  const abort = new AbortController();
  const stop = () => abort.abort();
  o.signal?.addEventListener('abort', stop, { once: true });
  if (o.signal?.aborted) abort.abort();
  const state = { done: 0, total: sizeOf(m), abort, promise: Promise.resolve() };
  state.promise = (async () => {
    for (const n of m.needs ?? []) await downloadModel(n, { signal: abort.signal, fetchImpl: o.fetchImpl });
    await fetchFiles(m, state, o);
  })().finally(() => {
    downloads.delete(id);
    o.signal?.removeEventListener('abort', stop);
  });
  downloads.set(id, state);
  return state.promise;
}

export function cancelModelDownload(id: string): void {
  downloads.get(id)?.abort.abort();
}

async function fetchFiles(
  m: AudioModel,
  state: { done: number; total: number; abort: AbortController },
  o: DownloadOptions,
): Promise<void> {
  const dir = dirOf(m);
  fs.mkdirSync(dir, { recursive: true });
  const missing = m.files.filter((f) => !hasFile(m, f));
  const need = missing.reduce((a, f) => a + f.size, 0);
  const free = fs.statfsSync(dir);
  // Leave room for the system: a full disk breaks far more than this download.
  if (need + 500e6 > free.bavail * free.bsize)
    throw new Error(
      `Not enough disk space for ${m.label}: it needs ${Math.round(need / 1e6)} MB, plus some room to spare.`,
    );
  const report = () => o.onProgress?.(Math.min(state.done, state.total), state.total);
  state.done = state.total - need;
  report();
  for (const f of missing) {
    const target = path.join(dir, f.name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const before = state.done;
    for (let attempt = 1; ; attempt++) {
      try {
        await fetchFile(m, f, target, state, o.fetchImpl ?? fetch, report);
        break;
      } catch (e) {
        state.done = before;
        if (state.abort.signal.aborted) throw new Error('The download was stopped.');
        if (attempt === 3 || e instanceof ChecksumError) throw e;
      }
    }
  }
}

class ChecksumError extends Error {}

async function fetchFile(
  m: AudioModel,
  f: ModelFile,
  target: string,
  state: { done: number; abort: AbortController },
  fetchImpl: typeof fetch,
  report: () => void,
): Promise<void> {
  const part = `${target}.part`;
  const hash = crypto.createHash('sha256');
  let have = 0;
  try {
    if (fs.statSync(part).size < f.size)
      for await (const c of fs.createReadStream(part)) {
        hash.update(c as Buffer);
        have += (c as Buffer).length;
      }
  } catch {
    /* nothing to continue */
  }
  // A connection that goes silent for a minute counts as dropped; a slow one does not.
  const idle = new AbortController();
  let timer = setTimeout(() => idle.abort(), 60_000);
  const { repo, revision } = f.from ?? m;
  const res = await fetchImpl(`https://huggingface.co/${repo}/resolve/${revision}/${f.name}`, {
    signal: AbortSignal.any([state.abort.signal, idle.signal]),
    ...(have ? { headers: { Range: `bytes=${have}-` } } : {}),
  }).finally(() => clearTimeout(timer));
  if (!res.ok || !res.body) throw new Error(`Downloading ${f.name} failed: HTTP ${res.status}`);
  const resumed = have > 0 && res.status === 206;
  const digest = resumed ? hash : crypto.createHash('sha256');
  if (resumed) state.done += have;
  let got = resumed ? have : 0;
  const body = res.body as unknown as AsyncIterable<Uint8Array>;
  try {
    await pipeline(
      async function* () {
        for await (const c of body) {
          clearTimeout(timer);
          timer = setTimeout(() => idle.abort(), 60_000);
          got += c.byteLength;
          if (got > f.size) throw new ChecksumError(`${f.name} is larger than expected; not kept.`);
          digest.update(c);
          state.done += c.byteLength;
          report();
          yield c;
        }
      },
      fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' }),
    );
  } finally {
    clearTimeout(timer);
  }
  if (got < f.size) throw new Error(`${f.name} stopped early.`);
  if (digest.digest('hex') !== f.sha256) {
    fs.rmSync(part, { force: true });
    throw new ChecksumError(`${f.name} did not match its checksum; not kept.`);
  }
  fs.renameSync(part, target);
}

/** Delete a model's files. */
export async function removeModel(id: string): Promise<void> {
  const m = audioModel(id);
  if (downloads.has(id)) throw new Error(`${m.label} is downloading. Stop it first.`);
  await releaseSessions(id);
  fs.rmSync(dirOf(m), { recursive: true, force: true });
}

export function modelPath(id: string, file: string): string {
  requireModel(id);
  return path.join(dirOf(audioModel(id)), file);
}

export const modelJson = <T>(id: string, file: string): T =>
  JSON.parse(fs.readFileSync(modelPath(id, file), 'utf8')) as T;

/* ----------------------------------------------------------------- sessions */

export type Ort = typeof import('onnxruntime-node');
export type Session = import('onnxruntime-node').InferenceSession;
export type Tensor = import('onnxruntime-node').Tensor;

let runtime: Promise<Ort> | null = null;

/** onnxruntime-node, loaded on first use so the app and CLI start without it. */
export function ortRuntime(): Promise<Ort> {
  if (!localEngineSupported())
    return Promise.reject(
      new Error('Models on this computer do not run on Intel Macs (onnxruntime-node ships no macOS Intel build).'),
    );
  runtime ??= import('onnxruntime-node').then((m) => {
    const x = m as unknown as Ort & { default?: Ort };
    return (x.InferenceSession ? x : x.default) as Ort;
  });
  return runtime;
}

/** The fp16 Stable Audio graphs fail with one of the extended graph fusions (their model card). */
const sessionOptions = (id: string) =>
  id === 'sfx' || id === 'music' ? ({ graphOptimizationLevel: 'basic' } as const) : {};

interface Held {
  model: string;
  session: Promise<Session>;
  busy: number;
  timer?: NodeJS.Timeout;
}
const sessions = new Map<string, Held>();
/** Memory is given back when a model has not been used for this long. */
const IDLE_MS = 180_000;

/** Run work with a model's session; it stays loaded for a while for the next call. */
export async function withSession<T>(id: string, file: string, fn: (s: Session, ort: Ort) => Promise<T>): Promise<T> {
  const key = `${id}/${file}`;
  const full = modelPath(id, file);
  const ort = await ortRuntime();
  let h = sessions.get(key);
  if (!h) {
    // Half the cores: the rest stay free for the app, and more threads barely help these models.
    const threads = Math.max(1, Math.min(8, Math.floor(os.availableParallelism() / 2)));
    h = {
      model: id,
      busy: 0,
      session: ort.InferenceSession.create(full, {
        intraOpNumThreads: threads,
        logSeverityLevel: 3,
        ...sessionOptions(id),
      }),
    };
    sessions.set(key, h);
    h.session.catch(() => sessions.delete(key));
  }
  const held = h;
  clearTimeout(held.timer);
  held.busy++;
  try {
    return await fn(await held.session, ort);
  } finally {
    if (!--held.busy) {
      held.timer = setTimeout(() => drop(key), IDLE_MS);
      held.timer.unref();
    }
  }
}

async function drop(key: string): Promise<void> {
  const h = sessions.get(key);
  if (!h || h.busy) return;
  sessions.delete(key);
  clearTimeout(h.timer);
  await (await h.session.catch(() => null))?.release();
}

/** Free the memory of a model (or of all). Sessions in use stay. */
export async function releaseSessions(id?: string): Promise<void> {
  await Promise.all([...sessions].filter(([, h]) => !id || h.model === id).map(([k]) => drop(k)));
}

/** One heavy job at a time: several at once only slow each other down. */
let queue: Promise<unknown> = Promise.resolve();
export function serially<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const run = queue.then(() => {
    signal?.throwIfAborted();
    return fn();
  });
  queue = run.catch(() => {});
  return run;
}
