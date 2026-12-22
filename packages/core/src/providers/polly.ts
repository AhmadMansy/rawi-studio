import { signV4 } from './aws.ts';
import { deadline, failure, splitKey, TIMEOUT_MS, xmlEscape } from './http.ts';
import type { Provider, SynthResult, VoiceInfo } from './types.ts';

/* Amazon Polly. Checked 2026-12-06: POST /v1/speech, GET /v1/voices, SigV4 signing.
 * Arabic: Zeina (arb, standard), Hala and Zayd (ar-AE, neural, bilingual).
 * Text ≤ 3000 billed characters. The key is stored as "region:accessKeyId:secretAccessKey". */

const parse = (key: string) => {
  const [region = '', accessKeyId = '', secretAccessKey = ''] = splitKey(
    'Amazon Polly',
    key,
    3,
    'region:accessKeyId:secretAccessKey, e.g. us-east-1:AKIA…:wJal…',
  );
  return { region, accessKeyId, secretAccessKey };
};

async function call(
  key: string,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const k = parse(key);
  const url = `https://polly.${k.region}.amazonaws.com${path}`;
  const payload = body ? JSON.stringify(body) : '';
  const headers = signV4({
    method,
    url,
    region: k.region,
    service: 'polly',
    accessKeyId: k.accessKeyId,
    secretAccessKey: k.secretAccessKey,
    body: payload,
    headers: body ? { 'content-type': 'application/json' } : {},
  });
  const res = await fetch(url, {
    method,
    headers,
    body: body ? payload : undefined,
    signal: deadline(TIMEOUT_MS, signal),
  });
  if (!res.ok)
    throw await failure('Amazon Polly', res, (status, text) => {
      const type = `${res.headers.get('x-amzn-errortype') ?? ''} ${text}`;
      if (/Throttling|TooManyRequests/i.test(type) || status === 429) return { quota: true, retryAfterMs: 10_000 };
      if (
        /UnrecognizedClient|InvalidSignature|AccessDenied|SignatureDoesNotMatch|ExpiredToken|InvalidClientTokenId/i.test(
          type,
        )
      )
        return { auth: true, quota: false };
      return undefined;
    });
  return res;
}

export const polly: Provider = {
  id: 'polly',
  label: 'Amazon Polly',
  capabilities: ['tts', 'voices', 'speed', 'languageCode'],
  defaultModel: 'neural',
  defaultVoice: 'Hala',
  keyFormat: 'region:accessKeyId:secretAccessKey',
  envVar: 'POLLY_KEY',
  keyUrl: 'https://console.aws.amazon.com/iam/home#/security_credentials',

  async listModels() {
    return [
      { id: 'neural', label: 'Neural (Hala, Zayd for Arabic)', maxChars: 3000 },
      { id: 'standard', label: 'Standard (Zeina for Arabic)', maxChars: 3000 },
      { id: 'generative', label: 'Generative', maxChars: 3000 },
      { id: 'long-form', label: 'Long-form', maxChars: 3000 },
    ];
  },

  async listVoices(key, search) {
    const out: VoiceInfo[] = [];
    let token: string | undefined;
    do {
      const q = new URLSearchParams();
      if (token) q.set('NextToken', token);
      const r = (await (await call(key, 'GET', `/v1/voices${q.size ? `?${q}` : ''}`)).json()) as {
        Voices: {
          Id: string;
          Name?: string;
          Gender?: string;
          LanguageCode?: string;
          LanguageName?: string;
          SupportedEngines?: string[];
          AdditionalLanguageCodes?: string[];
        }[];
        NextToken?: string;
      };
      for (const v of r.Voices) {
        out.push({
          id: v.Id,
          name: `${v.Name ?? v.Id} · ${v.LanguageName ?? v.LanguageCode ?? ''}`,
          description: `Engines: ${(v.SupportedEngines ?? []).join(', ')}${v.AdditionalLanguageCodes?.length ? ` · also ${v.AdditionalLanguageCodes.join(', ')}` : ''}`,
          gender: v.Gender?.toLowerCase(),
          language: v.LanguageCode,
        });
      }
      token = r.NextToken;
    } while (token);
    out.sort(
      (a, b) =>
        Number(!/^ar/.test(a.language ?? '')) - Number(!/^ar/.test(b.language ?? '')) || a.id.localeCompare(b.id),
    );
    const q = search?.toLowerCase();
    return q ? out.filter((v) => `${v.id} ${v.name}`.toLowerCase().includes(q)) : out;
  },

  async verifyKey(key) {
    await call(key, 'GET', '/v1/voices?LanguageCode=arb');
  },

  async synthesize(key, req): Promise<SynthResult> {
    const speed = req.settings?.speed;
    const ssml = speed && speed !== 1;
    const body: Record<string, unknown> = {
      Engine: req.model || 'neural',
      OutputFormat: 'mp3',
      SampleRate: req.model === 'standard' ? '22050' : '24000',
      Text: ssml
        ? `<speak><prosody rate="${Math.round(Math.min(2, Math.max(0.2, speed)) * 100)}%">${xmlEscape(req.text)}</prosody></speak>`
        : req.text,
      TextType: ssml ? 'ssml' : 'text',
      VoiceId: req.voice,
    };
    if (req.settings?.languageCode) body.LanguageCode = req.settings.languageCode;
    const res = await call(key, 'POST', '/v1/speech', body, req.signal);
    return {
      audio: Buffer.from(await res.arrayBuffer()),
      mime: 'audio/mpeg',
      ext: 'mp3',
      model: req.model,
      chars: req.text.length,
    };
  },
};
