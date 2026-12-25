import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { processAudio } from './audio.ts';
import { recordUsage, withProviderKeys } from './engine.ts';
import { savePreset } from './library.ts';
import { denoiseFile } from './local-audio.ts';
import { takesDir } from './paths.ts';
import { PROVIDERS, provider } from './providers/index.ts';
import type { AudioInput, VoiceInfo } from './providers/types.ts';
import type { Source } from './types.ts';
import { emit } from './webhooks.ts';

/*
 * Voice lab: make new voices. Design one from a description (no recording needed), or clone a real
 * person's voice from their recordings. Either way the new voice belongs to the provider account and
 * is also saved in Rawi's voice library, so it can be applied to projects like any other voice.
 *
 * Cloning needs the speaker's consent: every call must say so (consent: true) and the app asks for it
 * explicitly. Rawi keeps a note of who confirmed it and when, in the library entry.
 */

const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
};

export interface DesignPreview {
  previewId: string;
  /** Saved locally under _previews so the app can play it. */
  file: string;
  mime: string;
  durationMs?: number;
}

export function voiceLabProviders() {
  return PROVIDERS.filter((p) => p.designVoice || p.cloneVoice || p.soundEffect || p.music).map((p) => ({
    id: p.id,
    label: p.label,
    design: Boolean(p.designVoice && p.saveDesignedVoice),
    clone: Boolean(p.cloneVoice),
    sfx: Boolean(p.soundEffect),
    music: Boolean(p.music),
    sfxModel: p.about?.sfxModel,
    musicModel: p.about?.musicModel,
  }));
}

export async function designVoice(
  providerId: string,
  req: { description: string; text?: string; model?: string; language?: string; seed?: number },
  source: Source = 'ui',
): Promise<DesignPreview[]> {
  const prov = provider(providerId);
  const design = prov.designVoice;
  if (!design) throw new Error(`${prov.label} cannot design voices.`);
  if (req.description.trim().length < 10)
    throw new Error('Describe the voice in a sentence or two (age, accent, tone, character).');
  const previews = await withProviderKeys(prov.id, req.model ?? 'design', (key) => design.call(prov, key, req));
  recordUsage({
    provider: prov.id,
    model: req.model ?? 'voice-design',
    chars: (req.text ?? req.description).length,
    source,
  });
  const dir = takesDir('_previews');
  return previews.map((v) => {
    const file = path.join(dir, `design-${v.previewId.replace(/[^\w-]/g, '_')}.${v.ext}`);
    fs.writeFileSync(file, v.audio);
    fs.writeFileSync(
      path.join(dir, `design-${v.previewId.replace(/[^\w-]/g, '_')}.json`),
      JSON.stringify({ provider: prov.id, mime: v.mime, ext: v.ext, state: v.state ?? null }),
    );
    return { previewId: v.previewId, file, mime: v.mime, durationMs: v.durationMs };
  });
}

/** The audio file of a design candidate kept by designVoice (for the local API). */
export function designPreviewFile(previewId: string): { file: string; mime: string } {
  const base = path.join(takesDir('_previews'), `design-${previewId.replace(/[^\w-]/g, '_')}`);
  try {
    const meta = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8')) as { mime: string; ext: string };
    const file = `${base}.${meta.ext}`;
    if (fs.existsSync(file)) return { file, mime: meta.mime };
  } catch {
    // falls through
  }
  throw new Error(`No design preview ${previewId}.`);
}

/** Preview audio and provider state kept by designVoice, for providers whose design call is stateless. */
function keptPreview(
  providerId: string,
  previewId: string,
): { preview?: { audio: Buffer; mime: string }; state?: Record<string, unknown> } {
  const base = path.join(takesDir('_previews'), `design-${previewId.replace(/[^\w-]/g, '_')}`);
  try {
    const meta = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8')) as {
      provider: string;
      mime: string;
      ext: string;
      state: Record<string, unknown> | null;
    };
    if (meta.provider !== providerId) return {};
    return {
      preview: { audio: fs.readFileSync(`${base}.${meta.ext}`), mime: meta.mime },
      ...(meta.state ? { state: meta.state } : {}),
    };
  } catch {
    return {};
  }
}

export async function saveDesignedVoice(
  providerId: string,
  input: { previewId: string; name: string; description: string; tags?: string[] },
): Promise<VoiceInfo> {
  const prov = provider(providerId);
  const save = prov.saveDesignedVoice;
  if (!save) throw new Error(`${prov.label} cannot save designed voices.`);
  const kept = keptPreview(prov.id, input.previewId);
  const voice = await withProviderKeys(prov.id, 'design', (key) =>
    save.call(prov, key, {
      previewId: input.previewId,
      name: input.name,
      description: input.description,
      ...kept,
    }),
  );
  savePreset({
    name: input.name,
    voicing: { provider: prov.id, model: prov.defaultModel, voice: voice.id },
    notes: `Designed: ${input.description}`,
    tags: ['designed', ...(input.tags ?? [])],
  });
  emit('voice.created', { provider: prov.id, voiceId: voice.id, name: input.name, how: 'design' });
  return voice;
}

export interface CloneInput {
  name: string;
  description?: string;
  /** Recordings: file paths, or bytes from the app's recorder. */
  files: (string | AudioInput)[];
  language?: string;
  removeNoise?: boolean;
  /** Clean the recordings on this computer before they are used (local model `denoise`). */
  cleanFirst?: boolean;
  /** What is said in the recordings (optional; used by providers that take a reference text). */
  transcript?: string;
  /** Required: the speaker agreed to have their voice cloned for this use. */
  consent: boolean;
  /** Who confirmed consent (kept in the library notes). */
  consentBy?: string;
  tags?: string[];
}

export async function cloneVoice(providerId: string, input: CloneInput, source: Source = 'ui'): Promise<VoiceInfo> {
  if (input.consent !== true)
    throw new Error(
      "Voice cloning needs the speaker's consent. Confirm that the person whose voice this is agreed to it (consent: true).",
    );
  const prov = provider(providerId);
  const clone = prov.cloneVoice;
  if (!clone) throw new Error(`${prov.label} cannot clone voices.`);
  if (!input.name.trim()) throw new Error('Give the new voice a name.');
  if (!input.files.length) throw new Error('Add at least one recording.');
  const files: AudioInput[] = [];
  for (const f of input.files) files.push(await asCloneSample(f, input.cleanFirst));
  const size = files.reduce((n, f) => n + f.data.length, 0);
  if (size > 100 * 1024 * 1024) throw new Error('Recordings are too large (over 100 MB together).');
  const voice = await withProviderKeys(prov.id, 'clone', (key) =>
    clone.call(prov, key, {
      name: input.name.trim(),
      description: input.description,
      files,
      language: input.language,
      removeNoise: input.removeNoise,
      transcript: input.transcript?.trim() || undefined,
    }),
  );
  recordUsage({ provider: prov.id, model: 'voice-clone', chars: 0, source });
  savePreset({
    name: input.name.trim(),
    voicing: { provider: prov.id, model: prov.defaultModel, voice: voice.id },
    notes: `Cloned with consent${input.consentBy ? ` (confirmed by ${input.consentBy})` : ''} on ${new Date().toISOString().slice(0, 10)}.${input.description ? ` ${input.description}` : ''}`,
    tags: ['cloned', ...(input.tags ?? [])],
  });
  emit('voice.created', { provider: prov.id, voiceId: voice.id, name: input.name, how: 'clone' });
  return voice;
}

/**
 * A sample as the provider wants it: a path is read; browser recordings (WebM/Opus) are converted to
 * 44.1 kHz mono WAV, which every cloning API accepts.
 */
async function asCloneSample(f: string | AudioInput, clean = false): Promise<AudioInput> {
  if (typeof f === 'string') {
    const ext = path.extname(f).toLowerCase();
    if (!MIME[ext]) throw new Error(`Unsupported audio file ${path.basename(f)}`);
    f = { data: fs.readFileSync(f), mime: MIME[ext] as string, name: path.basename(f) };
  }
  if (!clean && f.mime !== 'audio/webm' && f.mime !== 'audio/ogg') return f;
  const tmp = path.join(os.tmpdir(), `rawi-clone-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    fs.writeFileSync(`${tmp}.in`, f.data);
    if (clean) await denoiseFile(`${tmp}.in`, `${tmp}.wav`);
    else await processAudio(`${tmp}.in`, `${tmp}.wav`, { format: 'wav', mono: true, sampleRate: 44100 });
    return { data: fs.readFileSync(`${tmp}.wav`), mime: 'audio/wav', name: `${f.name.replace(/\.[^.]+$/, '')}.wav` };
  } finally {
    fs.rmSync(`${tmp}.in`, { force: true });
    fs.rmSync(`${tmp}.wav`, { force: true });
  }
}

export async function deleteProviderVoice(providerId: string, voiceId: string): Promise<void> {
  const prov = provider(providerId);
  const del = prov.deleteVoice;
  if (!del) throw new Error(`${prov.label} cannot delete voices from here.`);
  await withProviderKeys(prov.id, 'clone', (key) => del.call(prov, key, voiceId));
}
