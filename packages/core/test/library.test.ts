import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-lib-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('../src/index.ts');
const { azureSsml } = await import('../src/providers/azure.ts');

const sent: { provider: string; text: string; phonemes?: unknown }[] = [];
function fakeProvider(
  id: string,
  caps: core.Capability[],
  voices: core.VoiceInfo[],
  extra: Partial<core.Provider> = {},
): core.Provider {
  return {
    id,
    label: id,
    capabilities: caps,
    defaultModel: `${id}-model`,
    defaultVoice: voices[0]?.id ?? 'v',
    needsKey: false,
    listModels: async () => [],
    listVoices: async () => voices,
    async synthesize(_key, req) {
      sent.push({ provider: id, text: req.text, phonemes: req.phonemes });
      return { audio: Buffer.from('ID3'), mime: 'audio/mpeg', ext: 'mp3', model: req.model, chars: req.text.length };
    },
    ...extra,
  };
}

describe('voice library, provider switch and IPA', () => {
  let pid = '';
  beforeAll(() => {
    core.registerProvider(
      fakeProvider(
        'alpha',
        ['tts', 'voices', 'styleInstructions', 'speed'],
        [
          { id: 'a-she', name: 'She', gender: 'female', language: 'ar-EG' },
          { id: 'a-he', name: 'He', gender: 'male', language: 'ar-EG' },
        ],
      ),
    );
    core.registerProvider(
      fakeProvider(
        'beta',
        ['tts', 'voices', 'speed', 'emotion', 'phonemes'],
        [
          { id: 'b-en', name: 'English', gender: 'Female', language: 'en-US' },
          { id: 'b-f1', name: 'Salma', gender: 'Female', language: 'ar-EG' },
          { id: 'b-m1', name: 'Shakir', gender: 'Male', language: 'ar-EG' },
          { id: 'b-m2', name: 'Hamed', gender: 'Male', language: 'ar-SA' },
        ],
        { emotions: ['cheerful'] },
      ),
    );
    pid = core.createProject({ name: 'Library', language: 'ar' }).id;
    core.updateProject(pid, {
      voicing: {
        provider: 'alpha',
        model: 'alpha-model',
        voice: 'a-she',
        style: 'warmly',
        settings: { speed: 0.9, emotion: 'sad' },
        fallbackModels: ['alpha-old'],
      },
      cast: { Fox: { voice: 'a-he' }, Owl: { style: 'slowly' }, Bat: { provider: 'beta', voice: 'b-m2' } },
    });
    core.upsertLines(pid, [
      { key: 'one', text: 'كان يا ما كان' },
      { key: 'two', text: 'قال راوي', voiceOverride: { voice: 'a-he' } },
    ]);
  });
  afterAll(() => {
    core.closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('saves, renames and lists voices; names are unique regardless of case', () => {
    const p = core.savePreset({
      name: 'Warm narrator',
      voicing: { provider: 'alpha', model: 'alpha-model', voice: 'a-she', style: 'warmly', settings: {} },
      tags: ['kids', 'kids', ' '],
    });
    expect(p.tags).toEqual(['kids']);
    expect(p.voicing).toEqual({ provider: 'alpha', model: 'alpha-model', voice: 'a-she', style: 'warmly' });
    core.savePreset({ name: 'Deep', voicing: { provider: 'beta', model: '', voice: 'b-m1' } });
    expect(() => core.savePreset({ id: p.id, name: 'deep', voicing: p.voicing })).toThrow(/already/);
    // Saving with the same name updates that entry.
    core.savePreset({ name: 'warm narrator', voicing: { ...p.voicing, voice: 'a-he' }, notes: 'for stories' });
    expect(core.getPreset('WARM NARRATOR')).toMatchObject({ id: p.id, notes: 'for stories' });
    expect(core.listPresets().map((x) => x.name)).toEqual(['Deep', 'warm narrator']);
    expect(core.listPresets({ provider: 'beta' }).map((x) => x.name)).toEqual(['Deep']);
    expect(core.listPresets({ tag: 'kids' })).toHaveLength(0); // the update had no tags
    expect(() => core.savePreset({ name: 'x', voicing: { provider: 'nope', model: '', voice: 'v' } })).toThrow();
  });

  it('applies a saved voice to the default, a character or lines (as a copy)', () => {
    const q = core.createProject({ name: 'Apply' }).id;
    core.updateProject(q, {
      voicing: { provider: 'alpha', model: 'm', voice: 'a-she', style: 'old', fallbackModels: ['x'] },
    });
    core.upsertLines(q, [{ key: 'l1', text: 'نص' }]);
    let p = core.applyPreset(q, 'Deep', { to: 'default' });
    expect(p.settings.voicing).toMatchObject({ provider: 'beta', voice: 'b-m1', style: '', fallbackModels: [] });
    p = core.applyPreset(q, 'Deep', { to: 'character', name: 'Fox' });
    expect(p.settings.cast.Fox).toMatchObject({ provider: 'beta', voice: 'b-m1' });
    core.applyPreset(q, 'Deep', { to: 'lines', keys: ['l1'] });
    expect(core.getLines(q, { keys: ['l1'] })[0]?.voice).toMatchObject({ provider: 'beta', voice: 'b-m1' });
    expect(() => core.applyPreset(q, 'Deep', { to: 'lines', keys: ['nope'] })).toThrow(/Unknown keys/);
    // Editing the saved voice later does not change the project.
    core.savePreset({ name: 'Deep', voicing: { provider: 'beta', model: '', voice: 'b-m2' } });
    expect(core.getProject(q).settings.voicing.voice).toBe('b-m1');
    core.deletePreset('Deep');
    expect(() => core.getPreset('Deep')).toThrow(/No saved voice/);
  });

  it('keeps only the settings a provider supports', () => {
    const beta = core.provider('beta');
    const r = core.fitToProvider(
      { style: 'warmly', settings: { speed: 1.1, stability: 0.5, emotion: 'sad' }, fallbackModels: ['x'] },
      beta,
    );
    expect(r.voicing).toEqual({ settings: { speed: 1.1 } });
    expect(r.dropped).toEqual(['style "warmly"', 'stability 0.5', 'emotion sad', 'fallback models x']);
    expect(core.fitToProvider({ settings: { emotion: 'cheerful' } }, beta).dropped).toEqual([]);
  });

  it('plans a provider switch with gender- and language-matched voices', async () => {
    const plan = await core.planProviderSwitch(pid, { provider: 'beta' });
    expect(plan.model).toBe('beta-model');
    // Owl only changes the style and Bat is already on beta, so neither needs a new voice.
    expect(plan.places.map((p) => [p.id, p.gender, p.voice])).toEqual([
      ['default', 'female', 'b-f1'],
      ['cast:Fox', 'male', 'b-m1'],
      ['line:two', 'male', 'b-m2'],
    ]);
    expect(plan.voices.map((v) => v.id)).not.toContain('b-en');
    expect(plan.dropped.default).toEqual(['style "warmly"', 'emotion sad', 'fallback models alpha-old']);
  });

  it('applies the switch, with chosen voices where given', async () => {
    await expect(core.applyProviderSwitch(pid, { provider: 'beta', voices: { 'cast:Nobody': 'x' } })).rejects.toThrow(
      /Not in the plan/,
    );
    const r = await core.applyProviderSwitch(pid, { provider: 'beta', voices: { 'cast:Fox': 'b-m2' } });
    expect(r.changed).toBe(3);
    const s = r.project.settings;
    expect(s.voicing).toEqual({
      provider: 'beta',
      model: 'beta-model',
      voice: 'b-f1',
      style: '',
      settings: { speed: 0.9 },
      fallbackModels: [],
    });
    expect(s.cast.Fox).toMatchObject({ provider: 'beta', voice: 'b-m2' });
    expect(s.cast.Owl).toEqual({}); // its style can't be used by beta
    expect(s.cast.Bat).toEqual({ provider: 'beta', voice: 'b-m2' });
    expect(core.getLines(pid, { keys: ['two'] })[0]?.voice).toMatchObject({ provider: 'beta', voice: 'b-m2' });
    expect((await core.planProviderSwitch(pid, { provider: 'beta' })).places).toEqual([]);
  });

  it('sends IPA to providers that take it and the replacement to the rest', async () => {
    core.addLexiconEntry({ projectId: pid, word: 'راوي', replacement: 'رَاوِي', phoneme: '/raːwiː/' });
    expect(() => core.addLexiconEntry({ projectId: pid, word: 'x' })).toThrow(/replacement/);
    expect(core.listLexicon(pid)[0]?.phoneme).toBe('raːwiː');
    core.setAppSettings({ concurrency: 1 });

    sent.length = 0;
    const est = core.estimate(pid, { keys: ['two'] });
    expect(est.items[0]).toMatchObject({ text: 'قال راوي', phonemes: [{ word: 'راوي', ipa: 'raːwiː' }] });
    await core.generate(pid, { keys: ['two'] });
    expect(sent).toEqual([{ provider: 'beta', text: 'قال راوي', phonemes: [{ word: 'راوي', ipa: 'raːwiː' }] }]);

    sent.length = 0;
    core.upsertLines(pid, [{ key: 'two', text: 'قال راوي', voiceOverride: { provider: 'alpha', voice: 'a-he' } }]);
    await core.generate(pid, { keys: ['two'] });
    expect(sent).toEqual([{ provider: 'alpha', text: 'قال رَاوِي', phonemes: undefined }]);
  });

  it('caches previews and applies the project lexicon to them', async () => {
    sent.length = 0;
    const v = { provider: 'beta', model: 'beta-model', voice: 'b-f1' };
    const a = await core.previewVoice(v, 'مرحبا راوي', pid);
    const b = await core.previewVoice(v, 'مرحبا راوي', pid);
    expect(a.cached).toBe(false);
    expect(b).toMatchObject({ cached: true, file: a.file });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.phonemes).toEqual([{ word: 'راوي', ipa: 'raːwiː' }]);
  });

  it('writes <phoneme> into Azure SSML in one pass, escaped', () => {
    const s = azureSsml('راوي قال: راوي <و> راويان', 'ar-EG-SalmaNeural', {
      phonemes: [
        { word: 'راوي', ipa: 'raːwiː' },
        { word: '<و>', ipa: 'wa"' },
      ],
    });
    expect(s).toContain(
      '<phoneme alphabet="ipa" ph="raːwiː">راوي</phoneme> قال: <phoneme alphabet="ipa" ph="raːwiː">راوي</phoneme>',
    );
    expect(s).toContain('<phoneme alphabet="ipa" ph="wa&quot;">&lt;و&gt;</phoneme> راويان');
  });
});
