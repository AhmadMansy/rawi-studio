import { openDb } from './db.ts';
import {
  createProject,
  getLines,
  getProject,
  guardRemote,
  listProjects,
  updateProject,
  upsertLines,
} from './engine.ts';
import { anthropicClient, anthropicError } from './providers/anthropic.ts';
import { googleFailure } from './providers/http.ts';
import { ProviderError } from './providers/types.ts';
import { hasKey } from './secrets.ts';
import { withKeys } from './tashkeel.ts';
import type { Line, Project, Source } from './types.ts';
import { emit } from './webhooks.ts';

/*
 * Translate-and-voice: a project in one language becomes a project in another with the same keys,
 * characters, sections, kinds and cue times, so the same app or game code plays either. The target
 * keeps where it came from (settings.translatedFrom); Rawi Crowd uses the same pairing (source project)
 * to show volunteers the original next to the translation.
 *
 * Engines (checked 2026-12-10): Claude through the official SDK with structured JSON output and the
 * server-side refusal fallback, like Claude tashkeel; Gemini generateContent with a response schema.
 * Lines go in batches with their key, speaker and notes; the reply must give a translation for every
 * key. Sound-effect and music prompts are copied, not translated (generators follow English best).
 * Quran quoted inside a line is kept in Arabic as written: it is never paraphrased by an engine.
 */

export interface TranslationItem {
  key: string;
  text: string;
  character?: string | null;
  notes?: string | null;
}

export interface TranslationEngine {
  id: string;
  label: string;
  keyProvider: string;
  models: { id: string; label: string; note?: string }[];
  defaultModel: string;
  translate(
    key: string,
    model: string,
    items: TranslationItem[],
    o: { from: string; to: string; context?: string },
  ): Promise<Record<string, string>>;
}

const SYSTEM = `You translate scripts for voice-over in apps, games, stories and audiobooks.
Rules:
- Translate every item into the target language. Keep the meaning, register and emotion; write natural
  speech that a voice actor can read aloud, suitable for the stated audience.
- Keep names, numbers, placeholders ({name}, %s, {{count}}), markup and emoji exactly as they are.
- Keep the length close to the original: the audio has to fit the same place in the app or video.
- If an item quotes the Quran, keep the Quranic Arabic exactly as written and translate only the rest.
- Return one translation for every key, and nothing else.`;

const SCHEMA = {
  type: 'object',
  properties: {
    translations: {
      type: 'array',
      items: {
        type: 'object',
        properties: { key: { type: 'string' }, text: { type: 'string' } },
        required: ['key', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['translations'],
  additionalProperties: false,
};

function prompt(items: TranslationItem[], o: { from: string; to: string; context?: string }): string {
  return [
    `Source language: ${o.from}. Target language: ${o.to}.`,
    o.context ? `About the text: ${o.context}` : '',
    'Items (JSON):',
    JSON.stringify(
      items.map((i) => ({
        key: i.key,
        text: i.text,
        ...(i.character ? { speaker: i.character } : {}),
        ...(i.notes ? { notes: i.notes } : {}),
      })),
    ),
  ]
    .filter(Boolean)
    .join('\n');
}

function parse(text: string, label: string, items: TranslationItem[]): Record<string, string> {
  let list: { key?: unknown; text?: unknown }[] = [];
  try {
    const j = JSON.parse(text) as { translations?: unknown };
    if (Array.isArray(j.translations)) list = j.translations as typeof list;
  } catch {
    /* fall through */
  }
  const out: Record<string, string> = {};
  for (const t of list)
    if (typeof t.key === 'string' && typeof t.text === 'string' && t.text.trim()) out[t.key] = t.text.trim();
  if (!items.some((i) => out[i.key])) throw new ProviderError(`${label} returned no usable translations.`, 502);
  return out;
}

export const claudeTranslation: TranslationEngine = {
  id: 'claude',
  label: 'Claude',
  keyProvider: 'anthropic',
  models: [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Best' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Faster' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Cheapest' },
  ],
  defaultModel: 'claude-opus-5-5',
  async translate(key, model, items, o) {
    const client = anthropicClient(key);
    try {
      const res = await client.beta.messages.create({
        model,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM,
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
        messages: [{ role: 'user', content: prompt(items, o) }],
      });
      if (res.stop_reason === 'refusal') throw new ProviderError('Claude declined this text.', 400);
      if (res.stop_reason === 'max_tokens') throw new ProviderError('Claude ran out of output tokens.', 400);
      const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      return parse(text, 'Claude', items);
    } catch (e) {
      throw anthropicError(e);
    }
  },
};

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';

export const geminiTranslation: TranslationEngine = {
  id: 'gemini',
  label: 'Gemini',
  keyProvider: 'gemini',
  models: [
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', note: 'Best' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', note: 'Cheapest' },
  ],
  defaultModel: 'gemini-3.8-flash',
  async translate(key, model, items, o) {
    const res = await fetch(`${GEMINI}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: prompt(items, o) }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              translations: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: { key: { type: 'STRING' }, text: { type: 'STRING' } },
                  required: ['key', 'text'],
                },
              },
            },
            required: ['translations'],
          },
        },
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) throw await googleFailure('Gemini', res);
    const j = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return parse((j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join(''), 'Gemini', items);
  },
};

export const TRANSLATION_ENGINES: TranslationEngine[] = [claudeTranslation, geminiTranslation];

export function translationEngine(id: string): TranslationEngine {
  const e = TRANSLATION_ENGINES.find((x) => x.id === id);
  if (!e)
    throw new Error(`Unknown translation engine "${id}". Known: ${TRANSLATION_ENGINES.map((x) => x.id).join(', ')}`);
  return e;
}

export function registerTranslationEngine(e: TranslationEngine): void {
  const i = TRANSLATION_ENGINES.findIndex((x) => x.id === e.id);
  if (i >= 0) TRANSLATION_ENGINES[i] = e;
  else TRANSLATION_ENGINES.push(e);
}

export interface TranslateOptions {
  /** Target language (ISO 639-1, e.g. en, ar, fr). */
  language: string;
  /** Target project name or id; created when missing. Default "<source> (<language>)". */
  target?: string;
  engine?: string;
  model?: string;
  keys?: string[];
  /** Only lines the target does not have yet (or has empty). */
  onlyMissing?: boolean;
  context?: string;
  /** Copy the default voice and the cast to a new target (default true; multilingual voices carry over). */
  copyVoices?: boolean;
  source?: Source;
  onProgress?: (done: number, total: number) => void;
}

export interface TranslateResult {
  project: Project;
  translated: number;
  copied: number;
  unchanged: number;
  failed: { key: string; error: string }[];
}

const BATCH = 40;

export async function translateProject(sourceId: string, o: TranslateOptions): Promise<TranslateResult> {
  const src = getProject(sourceId);
  const language = o.language.trim().toLowerCase();
  if (!language) throw new Error('Give the target language, e.g. en or fr.');
  if (language === src.language) throw new Error(`"${src.name}" is already in ${language}.`);
  const engine = translationEngine(o.engine ?? 'claude');
  const model = o.model ?? engine.defaultModel;
  const source = o.source ?? 'ui';

  // Target: given, else "<name> (<lang>)"; created with the source's voices and export profile.
  const targetName = o.target?.trim() || `${src.name} (${language})`;
  const existing = listProjects().find((p) => p.id === targetName || p.name.toLowerCase() === targetName.toLowerCase());
  const target =
    existing ??
    createProject({
      name: targetName,
      language,
      settings: {
        voicing:
          o.copyVoices === false
            ? undefined
            : { ...src.settings.voicing, settings: { ...src.settings.voicing.settings, languageCode: language } },
        cast: o.copyVoices === false ? {} : src.settings.cast,
        export: { ...src.settings.export, dir: undefined },
        ...(src.settings.sfx ? { sfx: src.settings.sfx } : {}),
        ...(src.settings.music ? { music: src.settings.music } : {}),
      } as Project['settings'],
    });
  if (existing && existing.id === src.id) throw new Error('Source and target are the same project.');

  let lines = getLines(src.id, o.keys?.length ? { keys: o.keys } : {}).filter((l) => l.text.trim());
  if (o.onlyMissing) {
    const have = new Set(
      getLines(target.id)
        .filter((l) => l.text.trim())
        .map((l) => l.key),
    );
    lines = lines.filter((l) => !have.has(l.key));
  }
  const speech = lines.filter((l) => l.kind === 'speech');
  const sounds = lines.filter((l) => l.kind !== 'speech');
  guardRemote(
    src,
    source,
    speech.reduce((n, l) => n + l.text.length, 0),
  );

  const base = (l: Line) => ({
    key: l.key,
    character: l.character ?? undefined,
    style: l.style ?? undefined,
    notes: l.notes ?? undefined,
    kind: l.kind,
    startMs: l.startMs,
    endMs: l.endMs,
    section: l.section,
  });
  let translated = 0;
  let unchanged = 0;
  const failed: TranslateResult['failed'] = [];

  const copied = sounds.length
    ? upsertLines(
        target.id,
        sounds.map((l) => ({ ...base(l), text: l.text })),
      )
    : null;
  for (let i = 0; i < speech.length; i += BATCH) {
    const batch = speech.slice(i, i + BATCH);
    try {
      const out = await withKeys(engine, model, (key) =>
        engine.translate(
          key,
          model,
          batch.map((l) => ({ key: l.key, text: l.text, character: l.character, notes: l.notes })),
          { from: src.language, to: language, context: o.context },
        ),
      );
      const rows = batch
        .filter((l) => out[l.key])
        .map((l) => ({ ...base(l), text: out[l.key] as string, tashkeel: null }));
      for (const l of batch) if (!out[l.key]) failed.push({ key: l.key, error: 'No translation returned.' });
      const r = upsertLines(target.id, rows);
      translated += r.added + r.updated;
      unchanged += r.unchanged;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      for (const l of batch) failed.push({ key: l.key, error });
      if (e instanceof ProviderError && e.auth) break;
    }
    o.onProgress?.(Math.min(i + BATCH, speech.length), speech.length);
  }
  const project = updateProject(target.id, {});
  // Remember the pairing (not part of ProjectPatch: set directly on the stored settings).
  const withMeta = {
    ...project.settings,
    translatedFrom: { projectId: src.id, language: src.language, engine: engine.id, at: Date.now() },
  };
  setProjectSettings(project.id, withMeta);
  emit('translation.completed', {
    projectId: project.id,
    project: project.name,
    sourceProjectId: src.id,
    language,
    translated,
    failed: failed.length,
  });
  return {
    project: getProject(project.id),
    translated,
    copied: copied ? copied.added + copied.updated : 0,
    unchanged,
    failed,
  };
}

function setProjectSettings(id: string, settings: Project['settings']): void {
  openDb()
    .prepare('UPDATE projects SET settings = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(settings), Date.now(), id);
}

export function listTranslationEngines() {
  return TRANSLATION_ENGINES.map((e) => ({
    id: e.id,
    label: e.label,
    models: e.models,
    defaultModel: e.defaultModel,
    keyProvider: e.keyProvider,
    hasKey: hasKey(e.keyProvider),
  }));
}
