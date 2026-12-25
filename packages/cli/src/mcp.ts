import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as core from '@rawi/core';
import { z } from 'zod';

/*
 * MCP server for Rawi Studio. It works on the same database as the desktop app, so
 * anything an agent does shows up in the app, and the reverse. Two transports:
 *  - stdio: `rawi mcp` (Claude Code, Claude Desktop, Cursor, VS Code, Codex, Gemini CLI, Zed, …)
 *  - Streamable HTTP: http://127.0.0.1:<port>/mcp with a bearer token (server.ts), for clients that
 *    prefer a URL, containers, and tools on the same machine that cannot spawn a process.
 * API keys and the API token are never returned. Generation is capped per call and per day
 * (Settings). Webhooks are not managed over MCP: they send data to other addresses.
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
      // One tool call is one revision in the project's history.
      return ok(await core.withHistory({ source: 'mcp', action: 'agent' }, async () => fn(a)));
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
  text: z.string().describe('What is said; for kind sfx/music, the prompt describing the sound'),
  kind: z
    .enum(['speech', 'sfx', 'music'])
    .optional()
    .describe('speech (default), sfx (sound effect from the text as a prompt) or music'),
  startMs: z.number().int().nullable().optional().describe('Cue start on a timeline (dubbing, subtitles), ms'),
  endMs: z.number().int().nullable().optional(),
  section: z.string().nullable().optional().describe('Chapter, scene or screen'),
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
  watermark: z
    .boolean()
    .optional()
    .describe('Hide an inaudible number in every clip, to recognise copies later (local model "watermark")'),
  manifest: z.enum(['none', 'json', 'js-global']).optional(),
  manifestPath: z.string().optional(),
  manifestGlobal: z.string().optional(),
};

const projectArg = z.string().describe('Project name or id');
const MAX_LINES_RETURNED = 500;

export async function runMcp(): Promise<void> {
  const server = createMcpServer();
  await server.connect(new StdioServerTransport());
  // Deliveries started by tools finish before the process exits.
  process.stdin.on('close', () => {
    core.flushWebhooks(10_000).finally(() => process.exit(0));
  });
}

/** All tools and prompts, on a fresh server (one per stdio process, or per HTTP request). */
export function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'rawi-studio', version: '0.2.0' },
    {
      instructions:
        'Rawi Studio makes voice-over, sound effects and music for apps, games, videos and audiobooks. Typical flow: list_projects or create_project → import_script (or transcribe_media for a video) → voice_library / list_voices to pick voices → estimate → generate → check_takes / review_queue → export (files for an app or engine) or assemble (one file: dub track or audiobook). Arabic: use quran_spans before tashkeel and never diacritize Quran yourself. Always estimate before large generations and report the cost; lines with the same voice share a request where the provider limits or charges for requests. Every edit is versioned: make a history checkpoint before large edits, and use history to undo. publish to crowd or clone voices only when the user asks.',
    },
  );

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
        group: p.settings.group ?? null,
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
        'Rename a project, move it into a group, or change its default voice, the cast (character → voice) or the export profile. Changing the voice does not regenerate anything by itself.',
      inputSchema: {
        project: projectArg,
        name: z.string().optional().describe('New name'),
        group: z.string().optional().describe('Group (folder) shown in the app sidebar; "" removes it from its group'),
        voicing: voicingShape.optional(),
        cast: z.record(z.string(), voicingShape).optional().describe('Replaces the whole cast'),
        export: z.object(exportShape).optional(),
        sfx: voicingShape.optional().describe('Generator for sound-effect lines, e.g. {"provider":"elevenlabs"}'),
        music: voicingShape.optional().describe('Generator for music lines'),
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
        format: z
          .enum(['auto', 'text', 'csv', 'tsv', 'json', 'yaml', 'srt', 'vtt', 'markdown', 'book'])
          .optional()
          .describe(
            'book = long prose split into paragraph lines (audiobooks). A path ending in .epub is read as a book.',
          ),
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
      if (file && /\.epub$/i.test(file)) {
        const book = core.epubLines(fs.readFileSync(file));
        return { title: book.title, parsed: book.lines.length, ...core.upsertLines(p.id, book.lines) };
      }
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
        kind: z.array(z.enum(['speech', 'sfx', 'music'])).optional(),
        section: z.string().optional(),
        search: z.string().optional(),
        limit: z.number().int().optional(),
        offset: z.number().int().optional(),
      },
    },
    wrap(({ project, limit, ...f }) => {
      const p = shared(project);
      return core
        .getLines(p.id, { ...f, limit: Math.min(limit ?? 200, MAX_LINES_RETURNED) })
        .map(
          ({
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
            kind,
            startMs,
            endMs,
            section,
          }) => ({
            id,
            key,
            kind,
            section,
            ...(startMs !== null ? { startMs, endMs } : {}),
            text,
            tashkeel,
            character,
            style,
            notes,
            voice,
            status,
            approvedTakeId,
          }),
        );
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
        'Diacritize Arabic lines with an engine (rawi-local, claude, gemini, mishkal or tashkeel-endpoint; see list_tashkeel_engines). Each result is kept as a candidate per line; with apply=true it also replaces the unlocked words of the line (this drops the approval of changed lines). Words whose letters an engine changed are rejected. Quran spans, and Quran found but not yet marked (reported as quranUnmarked), are never sent to an engine. Costs API tokens; capped by the MCP per-call limit.',
      inputSchema: {
        project: projectArg,
        engine: z.string().describe('rawi-local | claude | gemini | mishkal | tashkeel-endpoint'),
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
        'Tashkeel engines, their models, whether a key (or server address) is set (never the key), whether the text goes to a server (mishkal, tashkeel-endpoint: the address is set in the app) and, for the local engine (rawi-local, free and offline), whether its model is downloaded.',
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
    batch: z
      .enum(['auto', 'on', 'off'])
      .optional()
      .describe(
        'Several lines with the same voice in one request, cut into one take each. auto (default): where the provider limits or charges for requests',
      ),
    economy: z
      .boolean()
      .optional()
      .describe('Cheaper, slower tier where there is one (Gemini 3.8 flex: half price, may take minutes)'),
  };

  server.registerTool(
    'estimate',
    {
      description:
        'How many characters and requests a generation would take and about how much it costs at list price (null: price not known), per provider, after skipping lines that already have an identical take. Call this before generate for large batches.',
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
        requests: e.requests,
        costUsd: e.cost,
        monthlyBudget: core.usageReport(1).month,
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
      inputSchema: {
        ...selectShape,
        variations: z
          .number()
          .int()
          .min(1)
          .max(8)
          .optional()
          .describe('Several different takes of each line at once, to pick from (each one costs)'),
        autoApprove: z.boolean().optional().describe('Approve each new take'),
      },
    },
    wrap(async ({ project, ...o }) => {
      const { results, estimate } = await core.generate(shared(project).id, { ...o, source: 'mcp' });
      return {
        chars: estimate.chars,
        requests: estimate.requests,
        estimatedCostUsd: estimate.cost,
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
    'splice_take',
    {
      description:
        "Fix words in a take with the same words from another take of the line (free, local): the cut falls in the quietest point between words, loudness is matched and the joins crossfade. Both takes need word timings (from the provider, or from check_takes with stt). Word indexes come from the take's timings (list_takes). The donor range defaults to the words aligned with the base range. Makes a new take; the originals stay.",
      inputSchema: {
        take_id: z.string().describe('The take to fix'),
        from: z.number().int().min(0).describe('First word to replace (index in the take timings)'),
        to: z.number().int().min(0).describe('Last word to replace (inclusive)'),
        donor_take_id: z.string().describe('Another take of the same line'),
        donor_from: z.number().int().min(0).optional(),
        donor_to: z.number().int().min(0).optional(),
        crossfade_ms: z.number().min(2).max(100).optional(),
        approve: z.boolean().optional(),
      },
    },
    wrap(({ take_id, from, to, donor_take_id, donor_from, donor_to, crossfade_ms, approve }) => {
      shared(core.getLine(core.getTake(take_id).lineId).projectId);
      return core.spliceTakes({
        baseTakeId: take_id,
        from,
        to,
        donorTakeId: donor_take_id,
        donorFrom: donor_from,
        donorTo: donor_to,
        crossfadeMs: crossfade_ms,
        approve,
        source: 'mcp',
      });
    }),
  );

  server.registerTool(
    'check_takes',
    {
      description:
        'QA for takes (the approved take of each line, else its newest; which=all for every take). Audio checks are free and local: empty, clipping, quiet, leading/trailing silence, long pauses, too fast/slow against the project. With stt, the take is also heard back and compared with the text it was made from (flag "mismatch" under the score set in Settings); engines: local (Whisper on this computer: free, no limit, word timings; needs the model, see local_models), elevenlabs (scribe_v2, word timings), openai (gpt-transcribe; whisper-1 has word timings). With the local models "speaker" and "naturalness" it also flags takes that do not sound like the character (otherVoice) and rates how natural each take is (1–5). Word timings from the transcript are kept for takes whose provider gave none. Speech-to-text is paid and limited per MCP call in seconds; a take already heard by the same engine and model is not sent again unless force.',
      inputSchema: {
        project: projectArg,
        keys: z.array(z.string()).optional(),
        which: z.enum(['latest', 'all']).optional(),
        stt: z.enum(['local', 'elevenlabs', 'openai']).optional(),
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
    'local_models',
    {
      description:
        'Models that run inside Rawi on this computer, free and offline: speech-to-text, voice activity, noise removal, taking voices out of music, telling speakers apart, naturalness, watermark, search by meaning, sound effects and music. action list shows size, licence and what is ready; download fetches one (hundreds of MB: ask the user first). Models with terms (sfx, sfx-lite, music) can only be downloaded after the user accepted the terms in the app or with the CLI; you cannot accept for them.',
      inputSchema: { action: z.enum(['list', 'download']).optional(), id: z.string().optional() },
    },
    wrap(async ({ action, id }) => {
      if (action === 'download') {
        if (!id) throw new Error('Give the id of the model.');
        await core.downloadModel(id);
      }
      return core.audioModels();
    }),
  );

  server.registerTool(
    'best_takes',
    {
      description:
        'Order the takes of lines from best to worst by their checks: words heard right, then flags, then naturalness. Run check_takes with which=all first (free with stt=local). approve=true approves the best take of each line that has none approved and whose best take has no flags.',
      inputSchema: { project: projectArg, keys: z.array(z.string()).optional(), approve: z.boolean().optional() },
    },
    wrap(({ project, ...o }) => core.rankTakes(shared(project).id, o)),
  );

  /** A take of a project shared with agents. */
  const sharedTake = (id: string) => {
    const t = core.getTake(id);
    shared(core.getLine(t.lineId).projectId);
    return t;
  };

  server.registerTool(
    'improve_take',
    {
      description:
        'Make a new take from an existing one on this computer, free; the original stays. action clean: remove background noise. action convert: the same performance in another voice (needs Chatterbox from Settings → Local models): voice is a cloned voice id of the provider "sidecar", or voice_take_id a take whose voice to copy. Copying a voice from a take needs consent=true, and only when the user confirms that the voice\'s owner agreed.',
      inputSchema: {
        take_id: z.string(),
        action: z.enum(['clean', 'convert']),
        strength: z.number().min(0).max(1).optional().describe('clean: 1 removes all it can'),
        voice: z.string().optional(),
        voice_take_id: z.string().optional(),
        consent: z.boolean().optional(),
        approve: z.boolean().optional(),
      },
    },
    wrap(({ take_id, action, strength, voice, voice_take_id, consent, approve }) => {
      const t = sharedTake(take_id);
      if (action === 'clean') return core.denoiseTake(t.id, { strength, approve, source: 'mcp' });
      if (voice_take_id) sharedTake(voice_take_id);
      return core.convertVoice({
        lineId: t.lineId,
        takeId: t.id,
        voice,
        voiceTakeId: voice_take_id,
        consent: consent === true,
        approve,
        source: 'mcp',
      });
    }),
  );

  server.registerTool(
    'listen',
    {
      description:
        'Ask a local model about a take or file, free. what recitation: compare a take of a line with a marked Quran passage with the verified text; it lists words to listen to again and never judges tajweed or proves a recitation right. dialect: which Arabic a take sounds like (a hint). watermark: whether a file carries a Rawi watermark, and of which project.',
      inputSchema: {
        what: z.enum(['recitation', 'dialect', 'watermark']),
        take_id: z.string().optional(),
        path: z.string().optional().describe('watermark: absolute path of an audio file'),
      },
    },
    wrap(({ what, take_id, path: file }) => {
      if (what === 'watermark') {
        if (!file && !take_id) throw new Error('Give a path or take_id.');
        return core.whoseSound(file ?? sharedTake(take_id as string).file, { shared: true });
      }
      if (!take_id) throw new Error('Give the take_id.');
      const t = sharedTake(take_id);
      return what === 'dialect' ? core.guessDialect(t.id) : core.checkRecitation(t.id);
    }),
  );

  server.registerTool(
    'find_lines',
    {
      description:
        'Lines by meaning, in any language (local model "text-search", free). With query: the lines closest to it. Without: pairs of lines that say nearly the same thing.',
      inputSchema: {
        project: projectArg,
        query: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    wrap(({ project, query, limit }) => {
      const id = shared(project).id;
      return query ? core.searchLines(id, query, { limit }) : core.similarLines(id, { limit });
    }),
  );

  server.registerTool(
    'sounds',
    {
      description:
        "Sound effects and music for a project. action suggest: read the script and propose sounds with prompts (paid: a Claude or Gemini key; nothing is added). add: put proposals in the project as sfx/music lines right after the line they belong with (pass the ideas to keep; then generate them, with variations to choose from). search: the user's own sounds that fit a description (takes of shared projects and the user's sound folders; local, free). use: make a found file a take of a line. Free generation: provider local-sounds (models sfx, sfx-lite, music) when downloaded.",
      inputSchema: {
        action: z.enum(['suggest', 'add', 'search', 'use']),
        project: projectArg.optional(),
        keys: z.array(z.string()).optional().describe('suggest: only these lines'),
        music: z.boolean().optional().describe('suggest: false for effects only'),
        ideas: z
          .array(
            z.object({
              key: z.string(),
              after: z.string(),
              kind: z.enum(['sfx', 'music']),
              prompt: z.string(),
              seconds: z.number().min(0.5).max(120),
              loop: z.boolean().default(false),
              why: z.string().default(''),
            }),
          )
          .optional(),
        query: z.string().optional(),
        key: z.string().optional(),
        file: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    wrap((a) => {
      if (a.action === 'search')
        return core.searchSounds(a.query ?? '', { limit: a.limit, shared: true, source: 'mcp' });
      if (!a.project) throw new Error('Give the project.');
      const p = shared(a.project);
      if (a.action === 'suggest') return core.suggestSounds(p.id, { keys: a.keys, music: a.music, source: 'mcp' });
      if (a.action === 'add') return core.addSounds(p.id, a.ideas ?? []);
      const line = a.key ? core.getLines(p.id, { keys: [a.key] })[0] : undefined;
      if (!line || !a.file) throw new Error('Give the key of a line and the file.');
      return core.useSound(line.id, a.file, 'mcp');
    }),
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

  /* ------------------------------------------------------- history, replace */

  server.registerTool(
    'history',
    {
      description:
        'Version history of a project: every edit to lines, settings and pronunciations by the user or an agent. action: list (revisions, newest first; key limits it to one line), show (what revision rev changed, field by field), versions (all versions of the line key), undo (the last revision, or rev: lines edited again since are left and reported), redo, restore_line (key + version from versions), checkpoint (name the present state, e.g. before a large edit), checkpoints (list), compare (what changed since a checkpoint, and the keys to generate or export again), restore (put the whole project back to a checkpoint: only when the user asks). Going back is itself a revision, so it can be undone. Takes are never deleted by it, and a restored line gets its takes back.',
      inputSchema: {
        project: projectArg,
        action: z.enum([
          'list',
          'show',
          'versions',
          'undo',
          'redo',
          'restore_line',
          'checkpoint',
          'checkpoints',
          'compare',
          'restore',
        ]),
        rev: z.string().optional().describe('Revision id from list'),
        key: z.string().optional().describe('Line key'),
        version: z.number().int().optional().describe('Version id from versions'),
        checkpoint: z.string().optional().describe('Checkpoint name or id'),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    wrap(({ project, action, rev, key, version, checkpoint, limit }) => {
      const p = shared(project);
      const need = <T>(v: T | undefined, name: string): T => {
        if (v === undefined || v === '') throw new Error(`${action} needs ${name}.`);
        return v;
      };
      const lineId = () => {
        const l = core.getLines(p.id, { keys: [need(key, 'key')] })[0];
        if (!l) throw new Error(`No line "${key}".`);
        return l.id;
      };
      switch (action) {
        case 'list':
          return core.listRevisions(p.id, { limit: limit ?? 30, key });
        case 'show':
          return core.revisionChanges(p.id, need(rev, 'rev'), limit ?? 100);
        case 'versions':
          return core.lineVersions(lineId());
        case 'undo':
          return (rev ? core.undoRevision(p.id, rev) : core.undoLast(p.id)) ?? 'Nothing to undo.';
        case 'redo':
          return core.redoLast(p.id) ?? 'Nothing to redo.';
        case 'restore_line':
          return core.restoreLine(lineId(), need(version, 'version'));
        case 'checkpoint':
          return core.createCheckpoint(p.id, need(checkpoint, 'checkpoint'));
        case 'checkpoints':
          return core.listCheckpoints(p.id);
        case 'compare': {
          const c = core.getCheckpoint(p.id, need(checkpoint, 'checkpoint'));
          return {
            checkpoint: c,
            keys: core.changedKeysSince(p.id, c.historyId),
            changes: core.changesSince(p.id, c.historyId, limit ?? 100),
          };
        }
        case 'restore':
          return core.restoreCheckpoint(p.id, need(checkpoint, 'checkpoint'));
      }
    }),
  );

  server.registerTool(
    'find_replace',
    {
      description:
        'Find and replace text across the lines of a project. Arabic is matched with or without diacritics. Without apply, shows what would change. Lines containing Quran are never changed (reported in quran). Changed lines lose their approval; the whole replacement can be undone with history.',
      inputSchema: {
        project: projectArg,
        find: z.string().min(1),
        replace: z.string(),
        fields: z.array(z.enum(core.REPLACE_FIELDS)).optional().describe('Default: text and tashkeel'),
        matchCase: z.boolean().optional(),
        wholeWord: z.boolean().optional(),
        ignoreMarks: z.boolean().optional().describe('Match Arabic whatever its diacritics (default true)'),
        keys: z.array(z.string()).optional(),
        apply: z.boolean().optional(),
      },
    },
    wrap(({ project, apply, ...o }) => {
      const p = shared(project);
      const r = apply ? core.replaceInLines(p.id, o) : core.planReplace(p.id, o);
      return { applied: Boolean(apply), ...r, matches: r.matches.slice(0, 200) };
    }),
  );

  server.registerTool(
    'project_file',
    {
      description:
        'Save a project (lines, settings, pronunciations, audio; never API keys) as one .rawi file to back it up or hand it over, or open such a file as a new project.',
      inputSchema: {
        action: z.enum(['save', 'open']),
        path: z.string().describe('Absolute path of the .rawi file'),
        project: projectArg.optional().describe('For save'),
        takes: z
          .enum(['approved', 'all', 'none'])
          .optional()
          .describe('Audio to include: approved (or newest) takes by default'),
        name: z.string().optional().describe('For open: name of the new project'),
      },
    },
    wrap(({ action, path: file, project, takes, name }) => {
      if (action === 'open') {
        const r = core.importBundle(file, { name });
        return { project: { id: r.project.id, name: r.project.name }, lines: r.lines, takes: r.takes };
      }
      if (!project) throw new Error('save needs project.');
      if (!/\.rawi$/i.test(file)) throw new Error('The file name must end in .rawi.');
      if (fs.existsSync(file)) throw new Error('That file exists already. Pick another name.');
      return core.exportBundle(shared(project).id, file, { takes });
    }),
  );

  server.registerTool(
    'usage',
    {
      description:
        'Characters, requests and estimated cost in USD (today and last 30 days, per model and project), requests used today of a daily limit, the monthly budget, MCP limits, and provider quota where available.',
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
        ...(({ total, byModel, byProject, quotas: requestsToday, month }) => ({
          last30Days: { total, byModel, byProject },
          requestsToday,
          month,
        }))(core.usageReport(30, { shared: true })),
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

  /* ------------------------------------------------ studio: dub, translate, books */

  server.registerTool(
    'transcribe_media',
    {
      description:
        'First step of dubbing: turn a recording or video file into timed lines (speech-to-text with word timings; keys seg_001…, text, startMs/endMs). The audio is extracted locally and only speech is uploaded. A video becomes the background of the timeline for assemble. With speakers each voice becomes a character; with removeVoices the background keeps only music and effects (both run on this computer and need local models). Engine local is free and uploads nothing; the others are paid and limited per MCP call in seconds (Settings).',
      inputSchema: {
        project: projectArg,
        path: z.string().describe('Absolute path of an audio or video file'),
        engine: z.enum(['local', 'elevenlabs', 'openai']).optional(),
        model: z.string().optional(),
        language: z.string().optional().describe('Spoken language (ISO 639-1); default the project language'),
        pauseMs: z.number().int().optional().describe('New line after a pause this long (default 700)'),
        speakers: z
          .union([z.boolean(), z.number().int().min(1).max(20)])
          .optional()
          .describe('Tell speakers apart; the number of speakers when known'),
        removeVoices: z.boolean().optional(),
      },
    },
    wrap(({ project, path: file, ...o }) => core.transcribeToLines(shared(project).id, file, { ...o, source: 'mcp' })),
  );

  server.registerTool(
    'translate_project',
    {
      description:
        'Translate a project into another language: a paired project with the same keys, characters, sections and cue times (created as "<name> (<lang>)" unless target is given); sound-effect and music prompts are copied. Voices are copied unless copyVoices=false; check them with switch_provider or voice_library afterwards. Engines: claude (default) or gemini. Costs API tokens; capped by the MCP per-call limit.',
      inputSchema: {
        project: projectArg,
        language: z.string().describe('Target language, ISO 639-1 (en, ar, fr, es, …)'),
        target: z.string().optional(),
        engine: z.enum(['claude', 'gemini']).optional(),
        model: z.string().optional(),
        keys: z.array(z.string()).optional(),
        onlyMissing: z.boolean().optional(),
        context: z.string().optional().describe('Audience and tone, e.g. "a game for 6-year-olds"'),
        copyVoices: z.boolean().optional(),
      },
    },
    wrap(async ({ project, ...o }) => {
      const r = await core.translateProject(shared(project).id, { ...o, source: 'mcp' });
      return {
        project: r.project.name,
        projectId: r.project.id,
        translated: r.translated,
        copied: r.copied,
        failed: r.failed,
      };
    }),
  );

  server.registerTool(
    'assemble',
    {
      description:
        "Render a project into one audio file. mode sequence: clips in order with gaps and chapter markers per section (audiobooks, stories; format m4a gives chapters). mode timeline: each clip at its cue time, sped up (≤ maxTempo) when longer than its cue, optionally mixed over bedFile (the original video's audio) — the dub track. video: also write a copy of this video with the new track. Uses approved takes, else the newest.",
      inputSchema: {
        project: projectArg,
        mode: z.enum(['sequence', 'timeline']).optional(),
        keys: z.array(z.string()).optional(),
        format: z.enum(['mp3', 'ogg', 'ogg-vorbis', 'm4a', 'wav']).optional(),
        out: z.string().optional().describe('Output file; default <export dir>/<project>.<ext>'),
        gapMs: z.number().int().optional(),
        sectionGapMs: z.number().int().optional(),
        fitToCue: z.boolean().optional(),
        maxTempo: z.number().min(1).max(2).optional(),
        bedFile: z
          .string()
          .nullable()
          .optional()
          .describe('timeline: original audio/video to mix under; null for none'),
        bedGainDb: z.number().optional(),
        loudnessLufs: z.number().optional(),
        chapters: z.boolean().optional(),
        video: z
          .string()
          .optional()
          .describe('timeline: video to copy with the new soundtrack (written next to out as .mp4)'),
      },
    },
    wrap(async ({ project, video, bedFile, ...o }) => {
      const r = await core.assembleProject(shared(project).id, {
        ...o,
        ...(bedFile !== undefined ? { bedFile: bedFile ?? undefined } : {}),
        source: 'mcp',
      });
      const videoOut = video
        ? await core.muxVideo(video, r.file, r.file.replace(/\.[^.]+$/, '.dubbed.mp4'))
        : undefined;
      return { ...r, ...(videoOut ? { video: videoOut } : {}) };
    }),
  );

  server.registerTool(
    'voice_lab',
    {
      description:
        'Make new voices. action providers: which providers can design, clone, make sound effects and music. design: candidate voices from a description (returns preview files to listen to; paid). save_design: keep one candidate (previewId) as a voice; it is added to the voice library. clone: a voice from recordings of a real person — ONLY when the user confirms that the speaker consented; set consent=true and consentBy to who confirmed. New voices go into the voice library; apply them with voice_library.',
      inputSchema: {
        action: z.enum(['providers', 'design', 'save_design', 'clone']),
        provider: z.string().optional(),
        description: z.string().optional().describe('design: gender, age, accent, pitch, character, mood'),
        text: z.string().optional().describe('design: what the previews say'),
        language: z.string().optional(),
        previewId: z.string().optional(),
        name: z.string().optional(),
        files: z.array(z.string()).optional().describe('clone: absolute paths of clean recordings'),
        consent: z.boolean().optional(),
        consentBy: z.string().optional(),
        removeNoise: z.boolean().optional(),
        cleanFirst: z.boolean().optional().describe('clone: remove noise on this computer first'),
        transcript: z.string().optional().describe('clone: what is said in the recordings, if known'),
      },
    },
    wrap(async (a) => {
      if (a.action === 'providers') return core.voiceLabProviders();
      if (!a.provider) throw new Error('Give the provider.');
      if (a.action === 'design')
        return core.designVoice(
          a.provider,
          { description: a.description ?? '', text: a.text, language: a.language },
          'mcp',
        );
      if (!a.name) throw new Error('Give the new voice a name.');
      if (a.action === 'save_design') {
        if (!a.previewId) throw new Error('Give the previewId of the candidate to keep.');
        return core.saveDesignedVoice(a.provider, {
          previewId: a.previewId,
          name: a.name,
          description: a.description ?? '',
        });
      }
      return core.cloneVoice(
        a.provider,
        {
          name: a.name,
          description: a.description,
          files: a.files ?? [],
          language: a.language,
          removeNoise: a.removeNoise,
          cleanFirst: a.cleanFirst,
          transcript: a.transcript,
          consent: a.consent === true,
          consentBy: a.consentBy,
        },
        'mcp',
      );
    }),
  );

  server.registerTool(
    'speak',
    {
      description:
        'Say a short text with a voice, outside any project (quick tries, notifications, an agent reading something aloud). Returns the audio file path. voice: a voice library name, or give voicing. Cached by voice and text; counts toward the MCP per-call and per-day limits.',
      inputSchema: {
        text: z.string(),
        voice: z.string().optional().describe('Voice library name'),
        voicing: voicingShape.optional(),
      },
    },
    wrap(async ({ text, voice, voicing }) => {
      const v = resolveVoice(voice, voicing);
      const r = await core.speak(v, text, { source: 'mcp' });
      return { file: r.file, mime: r.mime, cached: r.cached, voicing: v };
    }),
  );

  server.registerTool(
    'add_audio_take',
    {
      description:
        'Keep an audio file (a recording by a person, an edited clip) as a take of a line; approve=true makes it the one exported.',
      inputSchema: { project: projectArg, key: z.string(), path: z.string(), approve: z.boolean().optional() },
    },
    wrap(async ({ project, key, path: file, approve }) => {
      const line = core.getLines(shared(project).id, { keys: [key] })[0];
      if (!line) throw new Error(`No line "${key}"`);
      const ext = path.extname(file).slice(1);
      return core.addAudioTake(line.id, fs.readFileSync(file), { ext, approve, source: 'mcp', provider: 'imported' });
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

  server.registerPrompt(
    'dub_video',
    {
      description: 'Dub a video into another language: transcribe, translate, voice, assemble over the original.',
      argsSchema: {
        video: z.string().describe('Path of the video'),
        language: z.string().describe('Target language, e.g. en or ar'),
        project: z.string().optional(),
      },
    },
    ({ video, language, project }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Using the rawi-studio tools, dub ${video} into ${language}: create the project "${project ?? 'Dub'}" in the video's language if needed, transcribe_media the video, read a few lines with get_lines and fix obvious transcript errors with upsert_lines, then translate_project into ${language}. In the new project, pick one voice per speaker (voice_library / list_voices; set characters with upsert_lines and the cast with update_project), estimate and tell me the cost, generate after I agree, then assemble with mode timeline, bedFile the video, bedGainDb -20 and video=${video}. Report the warnings (lines that did not fit their cue) and suggest shorter wordings for them.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    'narrate_book',
    {
      description: 'Turn a book (EPUB, Markdown or text) into a chaptered audiobook.',
      argsSchema: { file: z.string(), project: z.string().optional(), voice: z.string().optional() },
    },
    ({ file, project, voice }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Using the rawi-studio tools: create the project "${project ?? 'Audiobook'}", import ${file} (import_script; EPUB and format book split it into paragraph lines with chapters as sections). ${voice ? `Use the voice "${voice}" (voice_library apply).` : 'Suggest two narrator voices suited to the book and let me pick (voice_library, list_voices, speak a sample of each).'} Estimate the whole book and tell me the cost, then generate chapter by chapter after I agree (keys ch01_…), check_takes, regenerate flagged lines, and assemble with mode sequence, format m4a, chapters true.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    'sound_design',
    {
      description: 'Add sound effects and music cues to a game, app or story project.',
      argsSchema: { project: z.string() },
    },
    ({ project }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Using the rawi-studio tools, read the lines of "${project}" (get_lines) and propose the sound effects (UI taps, success, failure, ambience, foley) and short music cues it needs, as lines with kind sfx or music, a short precise prompt each, and keys like sfx.door_open. Check which providers can make them (voice_lab providers) and set the project's sfx and music generators (update_project). After I agree, add them with upsert_lines, estimate, generate and export.`,
          },
        },
      ],
    }),
  );

  return server;
}

/** A voice library name, or a voicing; with neither, the most recently used project's default voice. */
function resolveVoice(name?: string, voicing?: Partial<core.Voicing>): core.Voicing {
  if (name) {
    const preset = core.listPresets().find((p) => p.name.toLowerCase() === name.toLowerCase() || p.id === name);
    if (!preset) throw new Error(`No saved voice "${name}". See voice_library action list.`);
    return { ...preset.voicing, ...(voicing ?? {}) } as core.Voicing;
  }
  const base = core.listProjects()[0]?.settings.voicing ?? core.defaultProjectSettings().voicing;
  const v = { ...base, ...(voicing ?? {}) } as core.Voicing;
  if (voicing?.provider && voicing.provider !== base.provider && !voicing.model) {
    const p = core.provider(voicing.provider);
    v.model = p.defaultModel;
    if (!voicing.voice) v.voice = p.defaultVoice;
  }
  return v;
}
