import { deadline, failure, getJson, splitKey, TIMEOUT_MS, xmlEscape } from './http.ts';
import type { Phoneme, Provider, SynthResult, VoiceInfo } from './types.ts';

/* Azure AI Speech over REST. Checked 2026-12-06. The key is stored as "region:key"
 * because the endpoint depends on the resource's region. Arabic: 16 locales, e.g.
 * ar-EG-SalmaNeural / ar-EG-ShakirNeural, ar-SA-ZariyahNeural / ar-SA-HamedNeural.
 * Lexicon IPA becomes <phoneme alphabet="ipa" ph="…">word</phoneme> (docs checked 2026-12-07: the
 * phonetic-set page lists IPA for ar-EG and ar-SA; a phone the locale lacks is an HTTP 400). */

/* mstts:express-as styles. A voice ignores a style it does not have (see its StyleList). */
const STYLES = [
  'cheerful',
  'friendly',
  'gentle',
  'calm',
  'excited',
  'hopeful',
  'affectionate',
  'empathetic',
  'sad',
  'serious',
  'whispering',
  'narration-professional',
  'narration-relaxed',
  'documentary-narration',
  'newscast',
  'poetry-reading',
  'chat',
  'assistant',
];

const host = (region: string) => `https://${region}.tts.speech.microsoft.com/cognitiveservices`;
const parse = (key: string) => {
  const [region = '', secret = ''] = splitKey('Azure Speech', key, 2, 'region:key, e.g. eastus:0123abcd…');
  return { region, secret };
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Wrap whole-word matches in <phoneme>, in one pass so a tag is never matched again. */
function withPhonemes(escaped: string, phonemes: Phoneme[]): string {
  const byWord = new Map(phonemes.filter((p) => p.word && p.ipa).map((p) => [xmlEscape(p.word), p.ipa]));
  if (!byWord.size) return escaped;
  const alt = [...byWord.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRe)
    .join('|');
  const re = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${alt})(?![\\p{L}\\p{M}\\p{N}])`, 'gu');
  return escaped.replace(re, (w) => `<phoneme alphabet="ipa" ph="${xmlEscape(byWord.get(w) ?? '')}">${w}</phoneme>`);
}

/** SSML for one line: voice, optional style, speaking rate and IPA for lexicon words. */
export function azureSsml(
  text: string,
  voice: string,
  opts: { style?: string; speed?: number; phonemes?: Phoneme[] } = {},
): string {
  const lang = voice.split('-').slice(0, 2).join('-') || 'ar-EG';
  let inner = withPhonemes(xmlEscape(text), opts.phonemes ?? []);
  if (opts.speed && opts.speed !== 1)
    inner = `<prosody rate="${Math.min(2, Math.max(0.5, opts.speed))}">${inner}</prosody>`;
  if (opts.style) inner = `<mstts:express-as style="${xmlEscape(opts.style)}">${inner}</mstts:express-as>`;
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="${lang}"><voice name="${xmlEscape(voice)}">${inner}</voice></speak>`;
}

type AzureVoice = {
  ShortName: string;
  DisplayName?: string;
  LocalName?: string;
  Gender?: string;
  Locale?: string;
  LocaleName?: string;
  StyleList?: string[];
  VoiceType?: string;
};

export const azure: Provider = {
  id: 'azure',
  label: 'Azure Speech (Microsoft)',
  capabilities: ['tts', 'voices', 'speed', 'emotion', 'phonemes'],
  defaultModel: 'neural',
  defaultVoice: 'ar-EG-SalmaNeural',
  keyFormat: 'region:key   (eastus:0123abcd…)',
  envVar: 'AZURE_SPEECH_KEY',
  keyUrl: 'https://portal.azure.com/#create/Microsoft.CognitiveServicesSpeechServices',
  emotions: STYLES,

  async listModels() {
    return [{ id: 'neural', label: 'Neural voices', note: 'The voice decides the model' }];
  },

  async listVoices(key, search) {
    const { region, secret } = parse(key);
    const list = (await getJson('Azure Speech', `${host(region)}/voices/list`, {
      'Ocp-Apim-Subscription-Key': secret,
    })) as AzureVoice[];
    const all: VoiceInfo[] = list.map((v) => ({
      id: v.ShortName,
      name: `${v.LocalName ?? v.DisplayName ?? v.ShortName} · ${v.ShortName}`,
      description: v.StyleList?.length ? `Styles: ${v.StyleList.join(', ')}` : undefined,
      gender: v.Gender,
      language: v.Locale,
      accent: v.LocaleName,
      category: v.VoiceType,
    }));
    // Arabic first, the rest after.
    all.sort((a, b) => Number(!a.language?.startsWith('ar')) - Number(!b.language?.startsWith('ar')));
    const q = search?.toLowerCase();
    return q ? all.filter((v) => `${v.id} ${v.name} ${v.accent ?? ''}`.toLowerCase().includes(q)) : all;
  },

  async verifyKey(key) {
    await this.listVoices(key);
  },

  async synthesize(key, req): Promise<SynthResult> {
    const { region, secret } = parse(key);
    const res = await fetch(`${host(region)}/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': secret,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3',
        'User-Agent': 'rawi-studio',
      },
      body: azureSsml(req.text, req.voice, {
        style: req.settings?.emotion,
        speed: req.settings?.speed,
        phonemes: req.phonemes,
      }),
      signal: deadline(TIMEOUT_MS, req.signal),
    });
    if (!res.ok)
      throw await failure('Azure Speech', res, (status) =>
        status === 401 ? { auth: true, quota: false } : undefined,
      ).then((e) => {
        if (e.status === 401) e.message += ' (check the key and that the region matches the resource)';
        return e;
      });
    return {
      audio: Buffer.from(await res.arrayBuffer()),
      mime: 'audio/mpeg',
      ext: 'mp3',
      model: req.model,
      chars: req.text.length,
    };
  },
};
