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
    provider: z.string().optional().describe('gemini | elevenlabs'),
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
        'Pronunciation lexicon: a word is replaced (whole words only) before it is sent to any provider, e.g. a fixed tashkeel or a phonetic respelling. Omit project for a global entry. With no word, lists the entries.',
      inputSchema: {
        project: z.string().optional(),
        word: z.string().optional(),
        replacement: z.string().optional(),
        note: z.string().optional(),
        remove_id: z.string().optional(),
      },
    },
    wrap(({ project, word, replacement, note, remove_id }) => {
      const pid = project ? shared(project).id : undefined;
      if (remove_id) core.deleteLexiconEntry(remove_id);
      if (word) {
        if (replacement === undefined) throw new Error('Give a replacement for the word.');
        core.addLexiconEntry({ projectId: pid ?? null, word, replacement, note });
      }
      return core.listLexicon(pid);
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
            text: `Using the rawi-studio tools: import ${file} into the project "${project}" (import_script), check the Arabic lines need tashkeel and add it with upsert_lines where missing (never change Quran text; take it from a verified Uthmani source), run estimate, then generate only missing lines, and export. Report what changed.`,
          },
        },
      ],
    }),
  );

  await server.connect(new StdioServerTransport());
}
