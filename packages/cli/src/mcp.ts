import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as core from '@rawi/core';
import { z } from 'zod';

/*
 * MCP server for Rawi Studio. It works on the same database as the desktop app, so
 * anything Claude does shows up in the app, and the reverse.
 * API keys are never returned. Generation is capped per call and per day (Settings).
 */

const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }],
});
const wrap =
  <A>(fn: (a: A) => unknown | Promise<unknown>) =>
  async (a: A) => {
    try {
      return ok(await fn(a));
    } catch (e) {
      return fail(e);
    }
  };

/** A project the user has shared with MCP (all are, unless turned off in the app). */
function shared(name: string): core.Project {
  const p = core.getProject(name);
  if (!p.mcpEnabled) throw new Error(`Project "${p.name}" is not shared with MCP. Turn it on in the app.`);
  return p;
}

const voicingShape = z
  .object({
    provider: z.string().optional().describe('Provider id from list_providers, e.g. gemini, elevenlabs, azure'),
    model: z.string().optional(),
    voice: z.string().optional().describe('Gemini: prebuilt name like Leda. ElevenLabs: voice_id.'),
    style: z.string().optional().describe('Delivery direction, e.g. "warmly and gently, for young children"'),
    settings: z
      .object({
        speed: z.number().optional(),
        stability: z.number().optional(),
        similarity: z.number().optional(),
        styleExaggeration: z.number().optional(),
        speakerBoost: z.boolean().optional(),
        seed: z.number().int().optional(),
        languageCode: z.string().optional(),
        emotion: z.string().optional().describe("A named style from the provider's emotions"),
      })
      .optional(),
    fallbackModels: z.array(z.string()).optional(),
  })
  .describe('Voice selection; any field left out comes from the project / character / line.');

const lineShape = z.object({
  key: z.string().describe('Stable id; becomes the file name on export'),
  text: z.string(),
  tashkeel: z.string().nullable().optional().describe('Fully diacritized version to speak instead of text'),
  character: z.string().optional().describe('Cast name; its voice comes from the project cast'),
  style: z.string().optional(),
  notes: z.string().optional(),
  voiceOverride: voicingShape.nullable().optional(),
});

const exportShape = {
  preset: z
    .enum(['web', 'mobile', 'unity', 'godot', 'master'])
    .optional()
    .describe(
      'Start from a preset (web: mp3 + JS list, mobile: m4a, unity: wav, godot: ogg vorbis, master: wav 48k); other fields override it',
    ),
  dir: z.string().optional().describe('Target folder'),
  pattern: z.string().optional().describe('File name pattern, default {key}.{ext}'),
  format: z
    .enum(['mp3', 'ogg', 'ogg-vorbis', 'm4a', 'wav'])
    .optional()
    .describe('ogg = Opus (web), ogg-vorbis = game engines'),
  bitrateKbps: z.number().optional(),
  sampleRate: z.number().optional(),
  mono: z.boolean().optional(),
  trimSilence: z.boolean().optional(),
  loudnessLufs: z.number().optional(),
  only: z.enum(['approved', 'latest']).optional(),
  manifest: z.enum(['none', 'json', 'js-global']).optional(),
  manifestPath: z.string().optional(),
  manifestGlobal: z.string().optional(),
};

const projectArg = z.string().describe('Project name or id');
const MAX_LINES_RETURNED = 500;

export async function runMcp(): Promise<void> {
  const server = new McpServer({ name: 'rawi-studio', version: '0.1.0' });

  server.registerTool(
    'list_providers',
    {
      description:
        'Voice providers, their keys (label, characters today, which are resting after a quota or auth error; never the key itself), capabilities, default model and voice. Keys are tried in order: when one is used up the next is used.',
      inputSchema: {},
    },
    wrap(async () =>
      Promise.all(
        core.PROVIDERS.map(async (p) => ({
          id: p.id,
          label: p.label,
          hasKey: core.hasKey(p.id),
          keys: core.keyStatus(p.id).map((k) => ({
            label: k.label,
            enabled: k.enabled,
            charsToday: k.charsToday,
            resting: k.resting.map((r) => ({ model: r.model || 'all', until: new Date(r.until).toISOString() })),
          })),
          capabilities: p.capabilities,
          defaultModel: p.defaultModel,
          defaultVoice: p.defaultVoice,
          // Local engines: ready | apiOff | stopped | missing, and where to get it.
          ...(p.local
            ? {
                local: {
                  ...(await p.local.status().catch(() => ({ state: 'unknown' }))),
                  downloadPage: p.local.downloadPage,
                },
              }
            : {}),
        })),
      ),
    ),
  );

  server.registerTool(
    'list_models',
    { description: 'Text-to-speech models of a provider.', inputSchema: { provider: z.string() } },
    wrap(async ({ provider }) => core.provider(provider).listModels(core.getKey(provider) ?? '')),
  );

  server.registerTool(
    'list_voices',
    {
      description: 'Voices of a provider, optionally filtered by a search string.',
      inputSchema: { provider: z.string(), search: z.string().optional() },
    },
    wrap(async ({ provider, search }) => {
      const key = core.getKey(provider);
      if (!key && provider !== 'gemini') throw new Error(`No API key for ${provider}. Add it in the app.`);
      return core.provider(provider).listVoices(key ?? '', search);
    }),
  );

  server.registerTool(
    'list_projects',
    { description: 'All projects with line counts and default voice.', inputSchema: {} },
    wrap(() =>
      core.listProjects().map((p) => ({
        id: p.id,
        name: p.name,
        language: p.language,
        lines: p.lineCount,
        approved: p.approvedCount,
        mcpEnabled: p.mcpEnabled,
        voicing: p.settings.voicing,
        cast: p.settings.cast,
        export: p.settings.export,
      })),
    ),
  );

  server.registerTool(
    'create_project',
    {
      description: 'Create a project (one per app or audio set).',
      inputSchema: {
        name: z.string(),
        language: z.string().optional().describe('ar, en, …'),
        voicing: voicingShape.optional(),
      },
    },
    wrap(({ name, language, voicing }) =>
      core.createProject({
        name,
        language,
        settings: voicing ? { voicing: { ...core.defaultProjectSettings().voicing, ...voicing } } : undefined,
      }),
    ),
  );

  server.registerTool(
    'update_project',
    {
      description:
        'Change the default voice, the cast (character → voice) or the export profile of a project. Changing the voice does not regenerate anything by itself.',
      inputSchema: {
        project: projectArg,
        name: z.string().optional(),
        voicing: voicingShape.optional(),
        cast: z.record(z.string(), voicingShape).optional().describe('Replaces the whole cast'),
        export: z.object(exportShape).optional(),
      },
    },
    wrap(({ project, export: exp, ...patch }) => {
      const { preset, ...fields } = exp ?? {};
      const exportPatch = exp ? { ...(preset ? core.EXPORT_PRESETS[preset] : {}), ...fields } : undefined;
      return core.updateProject(shared(project).id, { ...patch, export: exportPatch } as core.ProjectPatch);
    }),
  );

  server.registerTool(
    'import_script',
    {
      description:
        'Add or update lines from text in any structure: plain lines ("key: text", "[Character] text"), CSV/TSV with a header, JSON (array of objects, key→text map or nested i18n), YAML, SRT, Markdown. Give either content or a file path.',
      inputSchema: {
        project: projectArg,
        content: z.string().optional(),
        path: z.string().optional().describe('Absolute path of a script file'),
        format: z.enum(['auto', 'text', 'csv', 'tsv', 'json', 'yaml', 'srt', 'markdown']).optional(),
        mapping: z
          .object({
            key: z.string().optional(),
            text: z.string().optional(),
            character: z.string().optional(),
            style: z.string().optional(),
            notes: z.string().optional(),
            voice: z.string().optional(),
          })
          .optional()
          .describe('Which column/field holds what, when the names are unusual'),
      },
    },
    wrap(({ project, content, path: file, format, mapping }) => {
      const p = shared(project);
      if (!content && !file) throw new Error('Give content or path.');
      const text = content ?? fs.readFileSync(file as string, 'utf8');
      return core.importScript(p.id, text, { format, mapping, fileName: file ? path.basename(file) : undefined });
    }),
  );

  server.registerTool(
    'upsert_lines',
    {
      description:
        'Add or edit lines by key (text, tashkeel, character, style, per-line voice). Changing text or tashkeel drops the approval so the line gets regenerated.',
      inputSchema: { project: projectArg, lines: z.array(lineShape) },
    },
    wrap(({ project, lines }) => core.upsertLines(shared(project).id, lines as core.LineInput[])),
  );

  server.registerTool(
    'get_lines',
    {
      description: 'Read lines with their status (draft, generated, approved, failed).',
      inputSchema: {
        project: projectArg,
        keys: z.array(z.string()).optional(),
        status: z.array(z.enum(['draft', 'generated', 'approved', 'failed'])).optional(),
        search: z.string().optional(),
        limit: z.number().int().optional(),
        offset: z.number().int().optional(),
      },
    },
    wrap(({ project, limit, ...f }) => {
      const p = shared(project);
      return core
        .getLines(p.id, { ...f, limit: Math.min(limit ?? 200, MAX_LINES_RETURNED) })
        .map(({ id, key, text, tashkeel, character, style, notes, voice, status, approvedTakeId }) => ({
          id,
          key,
          text,
          tashkeel,
          character,
          style,
          notes,
          voice,
          status,
          approvedTakeId,
        }));
    }),
  );

  server.registerTool(
    'delete_lines',
    {
      description: 'Delete lines (and their takes) by key.',
      inputSchema: { project: projectArg, keys: z.array(z.string()) },
      annotations: { destructiveHint: true },
    },
    wrap(({ project, keys }) => ({ deleted: core.deleteLines(shared(project).id, keys) })),
  );

  server.registerTool(
    'lexicon',
    {
      description:
        'Pronunciation lexicon: a word is replaced (whole words only) before it is sent to a provider, e.g. a fixed tashkeel or a phonetic respelling. An entry may also (or only) give IPA: providers that support it (Azure) then say the word exactly from the IPA instead of the replacement. Omit project for a global entry. With no word, lists the entries.',
      inputSchema: {
        project: z.string().optional(),
        word: z.string().optional(),
        replacement: z.string().optional(),
        phoneme: z
          .string()
          .optional()
          .describe('IPA, e.g. raːwiː (Azure: IPA is documented for ar-EG and ar-SA voices)'),
        note: z.string().optional(),
        remove_id: z.string().optional(),
      },
    },
    wrap(({ project, word, replacement, phoneme, note, remove_id }) => {
      const pid = project ? shared(project).id : undefined;
      if (remove_id) core.deleteLexiconEntry(remove_id);
      if (word) core.addLexiconEntry({ projectId: pid ?? null, word, replacement, phoneme, note });
      return core.listLexicon(pid);
    }),
  );

  /* ------------------------------------------------------------ voice library */

  server.registerTool(
    'voice_library',
    {
      description:
        'Saved voices across providers (each with model, style and settings, so also presets). action: list (filter by provider or tag), save (name + voicing; saving an existing name updates it), delete, apply (copy a saved voice into a project: to=default, to=character with character, or to=lines with keys). Applying changes no audio by itself; generate afterwards.',
      inputSchema: {
        action: z.enum(['list', 'save', 'delete', 'apply']),
        name: z.string().optional().describe('Saved voice name or id'),
        voicing: voicingShape.optional().describe('For save: provider and voice are required'),
        notes: z.string().optional(),
        tags: z.array(z.string()).optional(),
        provider: z.string().optional().describe('For list'),
        tag: z.string().optional().describe('For list'),
        project: projectArg.optional(),
        to: z.enum(['default', 'character', 'lines']).optional(),
        character: z.string().optional(),
        keys: z.array(z.string()).optional(),
      },
    },
    wrap(({ action, name, voicing, notes, tags, provider, tag, project, to, character, keys }) => {
      if (action === 'list') return core.listPresets({ provider, tag });
      if (!name) throw new Error('Give the saved voice name.');
      if (action === 'save') return core.savePreset({ name, voicing: voicing as core.Voicing, notes, tags });
      if (action === 'delete') {
        core.deletePreset(name);
        return core.listPresets();
      }
      if (!project || !to) throw new Error('apply needs project and to.');
      const target: core.PresetTarget =
        to === 'character' ? { to, name: character ?? '' } : to === 'lines' ? { to, keys: keys ?? [] } : { to };
      return core.applyPreset(shared(project).id, name, target).settings;
    }),
  );

  server.registerTool(
    'switch_provider',
    {
      description:
        'Move a whole project to another provider: the default voice, characters and line overrides that name a voice elsewhere. Without apply, returns the plan: each place (id, current voice, suggested voice matched by gender and the project language), the voices available, and settings the new provider cannot use (they are dropped). With apply=true, applies it; voices maps place ids to chosen voices (others get the suggestion). Existing takes are kept; generate again to hear the new voices.',
      inputSchema: {
        project: projectArg,
        provider: z.string(),
        model: z.string().optional(),
        voices: z
          .record(z.string(), z.string())
          .optional()
          .describe('Place id ("default", "cast:Fox", "line:key") → voice id'),
        apply: z.boolean().optional(),
      },
    },
    wrap(async ({ project, provider, model, voices, apply }) => {
      const id = shared(project).id;
      if (!apply) {
        const plan = await core.planProviderSwitch(id, { provider, model });
        return {
          ...plan,
          voices: plan.voices
            .slice(0, 60)
            .map((v) => ({ id: v.id, name: v.name, gender: v.gender, language: v.language })),
        };
      }
      const r = await core.applyProviderSwitch(id, { provider, model, voices });
      return {
        changed: r.changed,
        dropped: r.dropped,
        voicing: r.project.settings.voicing,
        cast: r.project.settings.cast,
      };
    }),
  );

  /* ---------------------------------------------------------------- tashkeel */

  server.registerTool(
    'tashkeel',
    {
      description:
        'Diacritize Arabic lines with an engine (claude or gemini; see list_tashkeel_engines). Each result is kept as a candidate per line; with apply=true it also replaces the unlocked words of the line (this drops the approval of changed lines). Words whose letters an engine changed are rejected. Quran spans, and Quran found but not yet marked (reported as quranUnmarked), are never sent to an engine. Costs API tokens; capped by the MCP per-call limit.',
      inputSchema: {
        project: projectArg,
        engine: z.string().describe('claude | gemini'),
        model: z.string().optional(),
        keys: z.array(z.string()).optional().describe('Lines to diacritize; default all Arabic lines'),
        onlyMissing: z.boolean().optional().describe('Only lines with no tashkeel yet'),
        apply: z.boolean().optional().describe('Put the result into the lines (default false: candidates only)'),
        context: z.string().optional().describe('One sentence about the text, e.g. "a story for young children"'),
      },
    },
    wrap(({ project, ...o }) => core.runTashkeel(shared(project).id, { ...o, source: 'mcp' })),
  );

  server.registerTool(
    'list_tashkeel_engines',
    {
      description:
        'Tashkeel engines, their models, whether a key is set (never the key) and, for the local engine (rawi-local, free and offline), whether its model is downloaded.',
      inputSchema: {},
    },
    wrap(() => core.listTashkeelEngines()),
  );

  server.registerTool(
    'local_tashkeel_model',
    {
      description:
        'The local tashkeel model (rawi-ensemble, Apache-2.0, about 5 MB, checked by SHA-256). action "status" or "download" (once, needed before using the rawi-local engine).',
      inputSchema: { action: z.enum(['status', 'download']) },
    },
    wrap(async ({ action }) => {
      if (action === 'download') await core.downloadLocalModel();
      return core.localModelStatus();
    }),
  );

  server.registerTool(
    'get_tashkeel',
    {
      description:
        'Word-by-word tashkeel of one line: the words of the text (index from 0), the chosen form of each, locked words, Quran spans, and each engine’s candidate (with rejected word indexes).',
      inputSchema: { project: projectArg, key: z.string() },
    },
    wrap(({ project, key }) => core.byKey.get(shared(project).id, key)),
  );

  server.registerTool(
    'edit_tashkeel',
    {
      description:
        'Change the tashkeel of single words (the form must keep the letters of the word), lock or unlock words so engines leave them alone, take every unlocked word from one engine’s candidate (use_engine), or clear the tashkeel (clear). Words inside Quran spans cannot be edited.',
      inputSchema: {
        project: projectArg,
        key: z.string(),
        words: z
          .array(z.object({ index: z.number().int(), form: z.string().optional(), locked: z.boolean().optional() }))
          .optional(),
        use_engine: z.string().optional(),
        clear: z.boolean().optional(),
      },
    },
    wrap(({ project, key, words, use_engine, clear }) => {
      const pid = shared(project).id;
      if (clear) core.byKey.clear(pid, key);
      if (use_engine) core.byKey.apply(pid, key, use_engine);
      return words?.length ? core.byKey.edit(pid, key, words) : core.byKey.get(pid, key);
    }),
  );

  server.registerTool(
    'quran_spans',
    {
      description:
        'Quran in lines. Never diacritize or retype Quran yourself: a Quran span replaces words of a line with the verified Uthmani text (Tanzil). action "suggest" finds Quran passages not yet marked (check ambiguous ones: the same words occur in several ayat); "set" marks words from..to (word indexes of the text) with a reference like 2:255, 2:255-257 or 2:255:3-7; "remove" unmarks the span starting at from; "text" returns the verified text of ref; "download" fetches the verified text once (needed before the others).',
      inputSchema: {
        project: projectArg,
        action: z.enum(['suggest', 'set', 'remove', 'text', 'download']),
        keys: z.array(z.string()).optional().describe('suggest: lines to scan (default all)'),
        key: z.string().optional(),
        from: z.number().int().optional(),
        to: z.number().int().optional(),
        ref: z.string().optional(),
      },
    },
    wrap(async ({ project, action, keys, key, from, to, ref }) => {
      const pid = shared(project).id;
      if (action === 'download') return core.downloadQuran();
      if (action === 'text') return { ref, text: core.quranText(ref ?? ''), source: core.QURAN_SOURCE };
      if (action === 'suggest') return core.suggestQuranSpans(pid, keys);
      if (!key || from === undefined) throw new Error('Give key and from.');
      if (action === 'remove') return core.byKey.unquran(pid, key, from);
      if (to === undefined || !ref) throw new Error('Give to and ref.');
      return core.byKey.quran(pid, key, { from, to, ref });
    }),
  );

  const selectShape = {
    project: projectArg,
    keys: z.array(z.string()).optional().describe('Lines to voice; default all lines'),
    onlyMissing: z.boolean().optional().describe('Only lines that are draft or failed'),
    override: voicingShape.optional().describe('Voice for this run only'),
    force: z.boolean().optional().describe('Generate even when an identical take exists (costs again)'),
  };

  server.registerTool(
    'estimate',
    {
      description:
        'How many characters a generation would cost, per provider, after skipping lines that already have an identical take. Call this before generate for large batches.',
      inputSchema: selectShape,
    },
    wrap(({ project, ...o }) => {
      const e = core.estimate(shared(project).id, o);
      const s = core.getAppSettings();
      return {
        toGenerate: e.toGenerate,
        cached: e.cached,
        chars: e.chars,
        byProvider: e.byProvider,
        mcpLimitPerCall: s['mcp.maxCharsPerCall'],
        mcpUsedToday: core.usageToday('mcp'),
        mcpLimitPerDay: s['mcp.maxCharsPerDay'],
        sample: e.items
          .slice(0, 5)
          .map((i) => ({ key: i.key, text: i.text, voicing: i.voicing, cached: Boolean(i.cachedTakeId) })),
      };
    }),
  );

  server.registerTool(
    'generate',
    {
      description:
        'Generate speech for lines and save each result as a take. Identical requests reuse the existing take for free. Limited per call and per day; split big jobs.',
      inputSchema: { ...selectShape, autoApprove: z.boolean().optional().describe('Approve each new take') },
    },
    wrap(async ({ project, ...o }) => {
      const { results, estimate } = await core.generate(shared(project).id, { ...o, source: 'mcp' });
      return {
        chars: estimate.chars,
        generated: results.filter((r) => r.takeId && !r.cached).length,
        reused: results.filter((r) => r.cached).length,
        failed: results.filter((r) => r.error).length,
        results,
      };
    }),
  );

  server.registerTool(
    'list_takes',
    {
      description: 'Takes of a line (newest first) with the audio file path, voice, model and word timings.',
      inputSchema: { project: projectArg, key: z.string() },
    },
    wrap(({ project, key }) => {
      const line = core.getLines(shared(project).id, { keys: [key] })[0];
      if (!line) throw new Error(`No line "${key}"`);
      return core.listTakes(line.id).map((t) => ({ ...t, approved: t.id === line.approvedTakeId }));
    }),
  );

  server.registerTool(
    'approve_take',
    { description: 'Mark a take as the one to export for its line.', inputSchema: { take_id: z.string() } },
    wrap(({ take_id }) => {
      const t = core.getTake(take_id);
      shared(core.getLine(t.lineId).projectId);
      return core.approveTake(take_id);
    }),
  );

  server.registerTool(
    'check_takes',
    {
      description:
        'QA for takes (the approved take of each line, else its newest; which=all for every take). Audio checks are free and local: empty, clipping, quiet, leading/trailing silence, long pauses, too fast/slow against the project. With stt, the take is also heard back and compared with the text it was made from (flag "mismatch" under the score set in Settings); engines: elevenlabs (scribe_v2, word timings), openai (gpt-transcribe; whisper-1 has word timings). Word timings from the transcript are kept for takes whose provider gave none. Speech-to-text is paid and limited per MCP call in seconds; a take already heard by the same engine and model is not sent again unless force.',
      inputSchema: {
        project: projectArg,
        keys: z.array(z.string()).optional(),
        which: z.enum(['latest', 'all']).optional(),
        stt: z.enum(['elevenlabs', 'openai']).optional(),
        model: z.string().optional(),
        force: z.boolean().optional(),
      },
    },
    wrap(async ({ project, keys, which, stt, model, force }) =>
      core.checkTakes(shared(project).id, {
        keys,
        which,
        stt: stt ? { engine: stt, model } : undefined,
        force,
        source: 'mcp',
      }),
    ),
  );

  server.registerTool(
    'review_queue',
    {
      description:
        'Lines waiting for a decision: not yet approved, or approved with a flagged take. Flagged first, then unchecked (run check_takes), then clean. Each item has the take, its flags and, if heard back, the transcript and the script words missed. Approve with approve_take; regenerate with generate force=true.',
      inputSchema: { project: projectArg, filter: z.enum(['all', 'flagged', 'unchecked']).optional() },
    },
    wrap(({ project, filter }) =>
      core
        .reviewQueue(shared(project).id, filter)
        .slice(0, 200)
        .map((x) => ({
          key: x.key,
          text: x.tashkeel || x.text,
          status: x.status,
          takeId: x.take.id,
          provider: x.take.provider,
          voice: x.take.voice,
          durationMs: x.take.durationMs,
          flags: x.flags,
          checked: x.checked,
          heard: x.take.qa?.stt
            ? { text: x.take.qa.stt.text, score: x.take.qa.stt.score, missing: x.take.qa.stt.missing }
            : undefined,
        })),
    ),
  );

  server.registerTool(
    'import_audio_folder',
    {
      description:
        'Import existing clips as takes; the file name (without extension) is the line key. New keys get an empty line. Imported takes are approved unless the line already has one.',
      inputSchema: { project: projectArg, dir: z.string(), approve: z.boolean().optional() },
    },
    wrap(({ project, dir, approve }) => core.importAudioFolder(shared(project).id, dir, { approve })),
  );

  server.registerTool(
    'export',
    {
      description:
        "Write the project's audio to a folder (approved take, else the newest when only=latest), processed with ffmpeg (trim, loudness, format), plus an optional manifest. Overrides apply to this run only; use update_project to save them.",
      inputSchema: { project: projectArg, keys: z.array(z.string()).optional(), ...exportShape },
    },
    wrap(async ({ project, ...o }) => {
      const r = await core.exportProject(shared(project).id, o);
      return { dir: r.dir, written: r.written.length, skipped: r.skipped, manifest: r.manifest };
    }),
  );

  server.registerTool(
    'usage',
    {
      description: 'Characters generated (today and last 30 days), MCP limits, and provider quota where available.',
      inputSchema: {},
    },
    wrap(async () => {
      const s = core.getAppSettings();
      const quotas: Record<string, unknown> = {};
      for (const p of core.PROVIDERS) {
        if (p.usage && core.hasKey(p.id))
          quotas[p.id] = await core.keyUsage(p.id).catch((e: Error) => ({ error: e.message }));
      }
      return {
        today: core.usageToday(),
        mcpToday: core.usageToday('mcp'),
        limits: { perCall: s['mcp.maxCharsPerCall'], perDay: s['mcp.maxCharsPerDay'] },
        last30Days: core.usageSummary(30),
        quotas,
      };
    }),
  );

  server.registerTool(
    'crowd',
    {
      description:
        'Crowd validation: volunteers who know the language check a project on a Rawi Crowd page (vote on the text/translation and the audio, suggest better text, record their own take). status: the last results read back (no network). link: set where the project is published (server URL, slug, title, source project whose same-key lines hold the original text, approvals needed, open). publish: send every line with text and its approved (else newest) take; only new audio is uploaded. Publishing makes the text and audio public on that page, so only publish when the user asked. pull: read the votes back; winning volunteer recordings become takes (provider "crowd"); approve=true also approves the take of lines whose audio the crowd verified. apply_text: use the crowd\'s winning text for one line (drops its tashkeel and approval). The publish token is set in the app (Settings) and is never returned.',
      inputSchema: {
        project: projectArg,
        action: z.enum(['status', 'link', 'publish', 'pull', 'apply_text']),
        server: z.string().optional().describe('link: crowd page address, e.g. https://example.com/contribute'),
        slug: z.string().optional(),
        title: z.string().optional(),
        description: z.string().optional(),
        sourceProject: z.string().optional().describe('link: project holding the original-language lines (same keys)'),
        approvals: z.number().int().min(1).max(50).optional(),
        open: z.boolean().optional(),
        keys: z.array(z.string()).optional().describe('publish: only these lines (nothing is removed)'),
        key: z.string().optional().describe('apply_text: the line key'),
        approve: z.boolean().optional(),
      },
    },
    wrap(async (a) => {
      const p = shared(a.project);
      switch (a.action) {
        case 'status':
          return core.crowdStatus(p.id);
        case 'link':
          return core.setCrowdLink(p.id, {
            server: a.server,
            slug: a.slug,
            title: a.title,
            description: a.description,
            sourceProject: a.sourceProject,
            approvals: a.approvals,
            open: a.open,
          });
        case 'publish':
          return core.publishCrowd(p.id, { keys: a.keys });
        case 'pull': {
          const r = await core.pullCrowd(p.id, { approveVerified: a.approve });
          return { url: r.url, totals: r.totals, imported: r.imported, approved: r.approved, lines: r.lines };
        }
        case 'apply_text':
          if (!a.key) throw new Error('Give the line key.');
          return core.applyCrowdText(p.id, a.key);
      }
    }),
  );

  server.registerPrompt(
    'voice_game_dialogue',
    {
      description: 'Cast and voice a game or story dialogue script, then export it for a game engine.',
      argsSchema: {
        project: z.string(),
        file: z.string().describe('Path of the dialogue script ([Character] line, CSV, JSON, YAML…)'),
        engine: z.string().optional().describe('unity, godot, web or mobile (default unity)'),
      },
    },
    ({ project, file, engine }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Using the rawi-studio tools: create the project "${project}" if it does not exist, import ${file} (import_script), list the characters, then propose a voice for each one from list_providers / list_voices (say why, and keep voices distinct and age-appropriate). After I agree, set the cast with update_project, apply the "${engine ?? 'unity'}" export preset, estimate, generate the missing lines and export. Report the cost estimate before generating.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    'voice_app_strings',
    {
      description: "Voice an app's strings file with a project's cast and export it into the app.",
      argsSchema: { project: z.string(), file: z.string().describe('Path of the strings/script file') },
    },
    ({ project, file }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Using the rawi-studio tools: import ${file} into the project "${project}" (import_script), pick voices (voice_library list/apply, or switch_provider to move the project to another provider), mark Quran passages with quran_spans (suggest, then set the ones that are right), diacritize the Arabic lines that lack tashkeel with the tashkeel tool (apply=true) and spot-check a few with get_tashkeel, run estimate, then generate only missing lines, run check_takes and look at review_queue (regenerate or approve the flagged ones), and export. Report what changed.`,
          },
        },
      ],
    }),
  );

  await server.connect(new StdioServerTransport());
}
