import { recordUsage } from './engine.ts';
import { anthropicClient, anthropicError } from './providers/anthropic.ts';
import { googleFailure } from './providers/http.ts';
import { ProviderError } from './providers/types.ts';
import { hasKey } from './secrets.ts';
import { withKeys } from './tashkeel.ts';
import type { Source } from './types.ts';

/*
 * Small jobs for a language model that answer in JSON (sound prompts, sound ideas), with the user's Claude or
 * Gemini key. Requests as in translate.ts; Claude model ids checked 2026-12-25 on platform.claude.com.
 */

export interface TextEngine {
  id: 'claude' | 'gemini';
  label: string;
  keyProvider: string;
  /** Best, and quick and cheap for tiny jobs. */
  model: string;
  small: string;
}

export const TEXT_ENGINES: TextEngine[] = [
  {
    id: 'claude',
    label: 'Claude',
    keyProvider: 'anthropic',
    model: 'claude-opus-5-6',
    small: 'claude-haiku-5-5',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    keyProvider: 'gemini',
    model: 'gemini-3.8-flash',
    small: 'gemini-3.5-flash-lite',
  },
];

type Schema = Record<string, unknown>;

/** The engine asked for, else the first one with a key. */
export function textEngine(id?: string): TextEngine {
  if (id) {
    const e = TEXT_ENGINES.find((x) => x.id === id);
    if (!e) throw new Error(`Unknown text engine "${id}". Known: ${TEXT_ENGINES.map((x) => x.id).join(', ')}`);
    return e;
  }
  const e = TEXT_ENGINES.find((x) => hasKey(x.keyProvider));
  if (!e) throw new Error('This needs a Claude or Gemini key. Add one in Settings → Providers.');
  return e;
}

/** Gemini's schema dialect: upper-case types, no additionalProperties. */
function geminiSchema(s: Schema): Schema {
  const out: Schema = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'additionalProperties') continue;
    if (k === 'type') out.type = String(v).toUpperCase();
    else if (k === 'properties')
      out.properties = Object.fromEntries(Object.entries(v as Schema).map(([n, p]) => [n, geminiSchema(p as Schema)]));
    else if (k === 'items') out.items = geminiSchema(v as Schema);
    else out[k] = v;
  }
  return out;
}

async function askClaude(key: string, model: string, system: string, user: string, schema: Schema) {
  try {
    const res = await anthropicClient(key).beta.messages.create({
      model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content: user }],
    });
    if (res.stop_reason === 'refusal') throw new ProviderError('Claude declined this text.', 400);
    if (res.stop_reason === 'max_tokens') throw new ProviderError('Claude ran out of output tokens.', 400);
    return res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
  } catch (e) {
    throw anthropicError(e);
  }
}

async function askGemini(key: string, model: string, system: string, user: string, schema: Schema) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { responseMimeType: 'application/json', responseSchema: geminiSchema(schema) },
      }),
      signal: AbortSignal.timeout(180_000),
    },
  );
  if (!res.ok) throw await googleFailure('Gemini', res);
  const j = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return (j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
}

export async function askJson<T>(o: {
  engine?: string;
  small?: boolean;
  system: string;
  user: string;
  schema: Schema;
  source?: Source;
  projectId?: string;
}): Promise<{ data: T; engine: string }> {
  const e = textEngine(o.engine);
  const model = o.small ? e.small : e.model;
  const ask = e.id === 'claude' ? askClaude : askGemini;
  const text = await withKeys(e, model, (key) => ask(key, model, o.system, o.user, o.schema));
  recordUsage({
    provider: e.keyProvider,
    model,
    chars: o.user.length,
    source: o.source ?? 'ui',
    projectId: o.projectId ?? null,
  });
  try {
    return { data: JSON.parse(text) as T, engine: e.id };
  } catch {
    throw new ProviderError(`${e.label} did not answer in the expected form.`, 502);
  }
}
