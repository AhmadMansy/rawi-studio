import crypto from 'node:crypto';
import { openDb } from './db.ts';
import { getLines, getProject, updateProject, upsertLines } from './engine.ts';
import { PROVIDERS, provider } from './providers/index.ts';
import type { Capability, Provider, VoiceInfo, VoiceSettings } from './providers/types.ts';
import { activeKeys } from './secrets.ts';
import type { Project, Voicing } from './types.ts';

/*
 * Voice library: voices saved across providers, each with its model, style and settings, so one
 * entry is both a favourite and a preset. Applying an entry copies it into the project (default
 * voice, a character or some lines); editing the entry later never changes a project silently.
 *
 * Provider switch: move a whole project (default voice, cast and line overrides) to another
 * provider, with a suggested voice for each place and the settings the new provider can't use
 * dropped and listed.
 */

const db = () => openDb();
const now = () => Date.now();
type Row = Record<string, unknown>;

export interface VoicePreset {
  id: string;
  name: string;
  voicing: Voicing;
  notes: string | null;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

const toPreset = (r: Row): VoicePreset => ({
  id: r.id as string,
  name: r.name as string,
  voicing: JSON.parse(r.voicing as string),
  notes: (r.notes as string | null) ?? null,
  tags: JSON.parse(r.tags as string),
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});

export function listPresets(opts: { provider?: string; tag?: string } = {}): VoicePreset[] {
  const all = (db().prepare('SELECT * FROM voice_presets ORDER BY name COLLATE NOCASE').all() as Row[]).map(toPreset);
  return all.filter(
    (p) => (!opts.provider || p.voicing.provider === opts.provider) && (!opts.tag || p.tags.includes(opts.tag)),
  );
}

export function getPreset(idOrName: string): VoicePreset {
  const r = db()
    .prepare('SELECT * FROM voice_presets WHERE id = ? OR name = ? COLLATE NOCASE')
    .get(idOrName, idOrName) as Row | undefined;
  if (!r) throw new Error(`No saved voice named "${idOrName}".`);
  return toPreset(r);
}

/** Create, or update the entry with this id (or, without an id, this name). */
export function savePreset(input: {
  id?: string;
  name: string;
  voicing: Voicing;
  notes?: string | null;
  tags?: string[];
}): VoicePreset {
  const name = input.name.trim();
  if (!name) throw new Error('Give the voice a name.');
  const v = input.voicing;
  if (!v?.provider || !v.voice) throw new Error('A saved voice needs a provider and a voice.');
  provider(v.provider);
  const clean: Voicing = {
    provider: v.provider,
    model: v.model ?? '',
    voice: v.voice,
    ...(v.style?.trim() ? { style: v.style.trim() } : {}),
    ...(v.settings && Object.keys(v.settings).length ? { settings: v.settings } : {}),
    ...(v.fallbackModels?.length ? { fallbackModels: v.fallbackModels } : {}),
  };
  const tags = [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))];
  const existing = input.id
    ? getPreset(input.id)
    : (db().prepare('SELECT * FROM voice_presets WHERE name = ? COLLATE NOCASE').get(name) as Row | undefined);
  const id = existing ? (existing as { id: string }).id : crypto.randomUUID();
  const clash = db().prepare('SELECT id FROM voice_presets WHERE name = ? COLLATE NOCASE AND id <> ?').get(name, id);
  if (clash) throw new Error(`There is already a saved voice named "${name}".`);
  if (existing)
    db()
      .prepare('UPDATE voice_presets SET name = ?, voicing = ?, notes = ?, tags = ?, updated_at = ? WHERE id = ?')
      .run(name, JSON.stringify(clean), input.notes ?? null, JSON.stringify(tags), now(), id);
  else
    db()
      .prepare(
        'INSERT INTO voice_presets(id, name, voicing, notes, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, name, JSON.stringify(clean), input.notes ?? null, JSON.stringify(tags), now(), now());
  return getPreset(id);
}

export function deletePreset(idOrName: string): void {
  db().prepare('DELETE FROM voice_presets WHERE id = ?').run(getPreset(idOrName).id);
}

/** updateProject merges the default voicing, so name every field to replace it whole. */
const whole = (v: Voicing): Voicing => ({
  ...v,
  style: v.style ?? '',
  settings: v.settings ?? {},
  fallbackModels: v.fallbackModels ?? [],
});

export type PresetTarget = { to: 'default' } | { to: 'character'; name: string } | { to: 'lines'; keys: string[] };

/** Copy a saved voice into a project: its default voice, one character, or some lines. */
export function applyPreset(projectId: string, idOrName: string, target: PresetTarget): Project {
  const p = getProject(projectId);
  const v = getPreset(idOrName).voicing;
  if (target.to === 'default') {
    // The whole voicing is replaced, so settings from the old voice don't carry over.
    updateProject(p.id, { voicing: whole(v) });
  } else if (target.to === 'character') {
    const name = target.name.trim();
    if (!name) throw new Error('Name the character.');
    updateProject(p.id, { cast: { ...p.settings.cast, [name]: { ...v } } });
  } else {
    const lines = getLines(p.id, { keys: target.keys });
    const missing = target.keys.filter((k) => !lines.some((l) => l.key === k));
    if (missing.length) throw new Error(`Unknown keys: ${missing.slice(0, 10).join(', ')}`);
    upsertLines(
      p.id,
      lines.map((l) => ({ key: l.key, text: l.text, voiceOverride: { ...v } })),
    );
  }
  return getProject(p.id);
}

/* ------------------------------------------------------------ provider switch */

const SETTING_NEEDS: Record<keyof VoiceSettings, Capability> = {
  speed: 'speed',
  stability: 'voiceSettings',
  similarity: 'voiceSettings',
  styleExaggeration: 'voiceSettings',
  speakerBoost: 'voiceSettings',
  seed: 'seed',
  languageCode: 'languageCode',
  emotion: 'emotion',
  durationSeconds: 'soundEffects',
  loop: 'soundEffects',
  promptInfluence: 'soundEffects',
};

/** Keep only what the provider understands; say what was dropped. */
export function fitToProvider(v: Partial<Voicing>, prov: Provider): { voicing: Partial<Voicing>; dropped: string[] } {
  const caps = new Set(prov.capabilities);
  const dropped: string[] = [];
  const out: Partial<Voicing> = { ...v };
  if (out.style && !caps.has('styleInstructions')) {
    dropped.push(`style "${out.style}"`);
    delete out.style;
  }
  if (out.settings) {
    const s: VoiceSettings = {};
    for (const [k, val] of Object.entries(out.settings) as [keyof VoiceSettings, never][]) {
      if (val === undefined) continue;
      const ok =
        caps.has(SETTING_NEEDS[k]) && (k !== 'emotion' || (prov.emotions ?? []).includes(val as unknown as string));
      if (ok) s[k] = val;
      else dropped.push(`${k} ${String(val)}`);
    }
    out.settings = s;
  }
  if (out.fallbackModels?.length) {
    dropped.push(`fallback models ${out.fallbackModels.join(', ')}`);
    delete out.fallbackModels;
  }
  return { voicing: out, dropped };
}

export interface SwitchPlace {
  /** "default", "cast:<character>" or "line:<key>". */
  id: string;
  label: string;
  from: { provider: string; voice: string };
  gender?: string;
  /** Suggested voice on the new provider. */
  voice: string;
}

export interface SwitchPlan {
  provider: string;
  model: string;
  places: SwitchPlace[];
  /** Voices of the new provider (empty when they could not be listed). */
  voices: VoiceInfo[];
  /** Settings the new provider can't use, by place. */
  dropped: Record<string, string[]>;
  warnings: SwitchWarning[];
}

export interface SwitchWarning {
  code: 'noKey' | 'listFailed' | 'noVoicesInLanguage';
  provider: string;
  /** English text for the CLI and MCP; the app shows its own words for the code. */
  message: string;
}

const keyFor = (prov: Provider) => (prov.needsKey === false ? '' : activeKeys(prov.id)[0]?.value);
const genderOf = (g?: string) => {
  const x = g?.toLowerCase() ?? '';
  return x.startsWith('f') ? 'female' : x.startsWith('m') ? 'male' : undefined;
};

async function voicesOf(prov: Provider, warnings: SwitchWarning[]): Promise<VoiceInfo[]> {
  const key = keyFor(prov);
  if (key === undefined) {
    warnings.push({
      code: 'noKey',
      provider: prov.id,
      message: `No key for ${prov.label}, so its voices could not be listed; type the voice ids.`,
    });
    return [];
  }
  try {
    return await prov.listVoices(key);
  } catch (e) {
    warnings.push({
      code: 'listFailed',
      provider: prov.id,
      message: `Could not list ${prov.label} voices: ${e instanceof Error ? e.message : String(e)}`,
    });
    return [];
  }
}

/** Every place in a project that names a voice on another provider, with a suggestion for each. */
export async function planProviderSwitch(
  projectId: string,
  to: { provider: string; model?: string },
): Promise<SwitchPlan> {
  const p = getProject(projectId);
  const target = provider(to.provider);
  const model = to.model || target.defaultModel;
  const warnings: SwitchWarning[] = [];
  const base = p.settings.voicing;

  const raw: { id: string; label: string; v: Partial<Voicing>; from: { provider: string; voice: string } }[] = [];
  if (base.provider !== target.id)
    raw.push({ id: 'default', label: 'Default voice', v: base, from: { provider: base.provider, voice: base.voice } });
  for (const [name, c] of Object.entries(p.settings.cast)) {
    const prov = c.provider ?? base.provider;
    // A character that only changes the style follows the default voice.
    if (prov !== target.id && (c.provider || c.voice))
      raw.push({ id: `cast:${name}`, label: name, v: c, from: { provider: prov, voice: c.voice ?? base.voice } });
  }
  for (const l of getLines(p.id)) {
    const o = l.voice;
    if (!o || !(o.provider || o.voice)) continue;
    const prov = o.provider ?? (l.character ? p.settings.cast[l.character]?.provider : undefined) ?? base.provider;
    if (prov !== target.id)
      raw.push({ id: `line:${l.key}`, label: l.key, v: o, from: { provider: prov, voice: o.voice ?? base.voice } });
  }

  const voices = await voicesOf(target, warnings);
  const lang = p.language.split('-')[0]?.toLowerCase() ?? '';
  const inLang = voices.filter((v) => !lang || !v.language || v.language.toLowerCase().startsWith(lang));
  const pool = inLang.length ? inLang : voices;
  if (voices.length && !inLang.length && lang)
    warnings.push({
      code: 'noVoicesInLanguage',
      provider: target.id,
      message: `${target.label} lists no voices for "${p.language}".`,
    });

  // Learn the gender of the current voices where their provider can list them.
  const known = new Map<string, VoiceInfo[]>();
  for (const pr of new Set(raw.map((r) => r.from.provider))) {
    const prov = PROVIDERS.find((x) => x.id === pr);
    known.set(pr, prov ? await voicesOf(prov, []) : []);
  }

  const used = new Set<string>();
  const pick = (gender?: string) => {
    const match = (v: VoiceInfo) => !gender || genderOf(v.gender) === gender;
    const v =
      pool.find((x) => match(x) && !used.has(x.id)) ??
      pool.find(match) ??
      pool[0] ??
      ({ id: target.defaultVoice } as VoiceInfo);
    used.add(v.id);
    return v.id;
  };
  const dropped: Record<string, string[]> = {};
  const places = raw.map((r) => {
    const gender = genderOf(known.get(r.from.provider)?.find((v) => v.id === r.from.voice)?.gender);
    const d = fitToProvider(r.v, target).dropped;
    if (d.length) dropped[r.id] = d;
    return { id: r.id, label: r.label, from: r.from, ...(gender ? { gender } : {}), voice: pick(gender) };
  });
  return { provider: target.id, model, places, voices: pool, dropped, warnings };
}

/**
 * Apply a switch. `voices` maps place ids from the plan to voices on the new provider; a place not
 * given gets the plan's suggestion. Takes are kept; lines are regenerated with the new voices.
 */
export async function applyProviderSwitch(
  projectId: string,
  to: { provider: string; model?: string; voices?: Record<string, string> },
): Promise<{ project: Project; changed: number; dropped: Record<string, string[]> }> {
  const plan = await planProviderSwitch(projectId, to);
  const target = provider(plan.provider);
  const p = getProject(projectId);
  const voiceFor = (id: string) =>
    to.voices?.[id] ?? plan.places.find((x) => x.id === id)?.voice ?? target.defaultVoice;
  const ids = new Set(plan.places.map((x) => x.id));
  const unknown = Object.keys(to.voices ?? {}).filter((k) => !ids.has(k));
  if (unknown.length) throw new Error(`Not in the plan: ${unknown.join(', ')}`);

  let voicing = p.settings.voicing;
  if (ids.has('default')) {
    const fit = fitToProvider(voicing, target).voicing as Voicing;
    voicing = whole({ ...fit, provider: target.id, model: plan.model, voice: voiceFor('default') });
  }
  const cast = { ...p.settings.cast };
  for (const [name, c] of Object.entries(cast)) {
    if (ids.has(`cast:${name}`)) {
      const fit = fitToProvider(c, target).voicing;
      cast[name] = { ...fit, provider: target.id, model: plan.model, voice: voiceFor(`cast:${name}`) };
    } else if (c.settings || c.style) cast[name] = fitToProvider(c, target).voicing;
  }
  updateProject(p.id, { voicing, cast });
  const lineIds = plan.places.filter((x) => x.id.startsWith('line:'));
  if (lineIds.length) {
    const lines = getLines(p.id, { keys: lineIds.map((x) => x.id.slice(5)) });
    upsertLines(
      p.id,
      lines.map((l) => ({
        key: l.key,
        text: l.text,
        voiceOverride: {
          ...fitToProvider(l.voice ?? {}, target).voicing,
          provider: target.id,
          model: plan.model,
          voice: voiceFor(`line:${l.key}`),
        },
      })),
    );
  }
  return { project: getProject(p.id), changed: plan.places.length, dropped: plan.dropped };
}
