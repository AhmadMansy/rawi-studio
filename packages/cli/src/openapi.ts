/* OpenAPI 3.1 description of the local HTTP API (server.ts), served at /openapi.json. */

type Obj = Record<string, unknown>;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const body = (schema: Obj, description?: string) => ({
  required: true,
  ...(description ? { description } : {}),
  content: { 'application/json': { schema } },
});
const ok = (schema: Obj = { type: 'object' }, description = 'OK') => ({
  200: { description, content: { 'application/json': { schema } } },
  default: { description: 'Error', content: { 'application/json': { schema: ref('Error') } } },
});
const projectParam = {
  name: 'project',
  in: 'path',
  required: true,
  description: 'Project name or id',
  schema: { type: 'string' },
};
const keyParam = { name: 'key', in: 'path', required: true, description: 'Line key', schema: { type: 'string' } };
const checkpointParam = {
  name: 'checkpoint',
  in: 'path',
  required: true,
  description: 'Checkpoint name or id',
  schema: { type: 'string' },
};
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };

export function openApi(server: string): Obj {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Rawi Studio local API',
      version: '0.2.0',
      description:
        'Drive Rawi Studio from any tool on this computer: projects, lines, generation (with key rotation and fallbacks across 10+ providers), takes, QA, export, assembly (dub tracks, audiobooks), translation and webhooks. Also an OpenAI-compatible /v1/audio/speech and MCP over Streamable HTTP at /mcp. All routes except discovery need the token from Settings → Connect. Requests have their own per-call and per-day character limits (Settings).',
    },
    servers: [{ url: server }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: { type: 'object', properties: { message: { type: 'string' }, type: { type: 'string' } } },
          },
        },
        Voicing: {
          type: 'object',
          properties: {
            provider: { type: 'string' },
            model: { type: 'string' },
            voice: { type: 'string' },
            style: { type: 'string' },
            settings: { type: 'object' },
            fallbackModels: { type: 'array', items: { type: 'string' } },
          },
        },
        Line: {
          type: 'object',
          required: ['key', 'text'],
          properties: {
            key: { type: 'string' },
            text: { type: 'string' },
            tashkeel: { type: ['string', 'null'] },
            character: { type: 'string' },
            style: { type: 'string' },
            notes: { type: 'string' },
            kind: { enum: ['speech', 'sfx', 'music'] },
            startMs: { type: ['integer', 'null'] },
            endMs: { type: ['integer', 'null'] },
            section: { type: ['string', 'null'] },
            voiceOverride: ref('Voicing'),
          },
        },
        Select: {
          type: 'object',
          properties: {
            keys: { type: 'array', items: { type: 'string' } },
            onlyMissing: { type: 'boolean' },
            override: ref('Voicing'),
            force: { type: 'boolean' },
          },
        },
      },
    },
    paths: {
      '/.well-known/rawi-studio': { get: { summary: 'Discovery (no token)', security: [], responses: ok() } },
      '/v1/audio/speech': {
        post: {
          summary: 'OpenAI-compatible text-to-speech',
          description:
            'voice: a voice-library name or "provider:voiceId". model: "provider/model" to pick the model, otherwise the voice\'s own model. instructions become the style direction. Cached by voice and text.',
          requestBody: body({
            type: 'object',
            required: ['input', 'voice'],
            properties: {
              model: { type: 'string' },
              input: { type: 'string' },
              voice: { type: 'string' },
              instructions: { type: 'string' },
              speed: { type: 'number' },
              response_format: { enum: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'] },
            },
          }),
          responses: { 200: { description: 'Audio', content: { 'audio/*': {} } }, default: { description: 'Error' } },
        },
      },
      '/v1/models': { get: { summary: 'Models of providers with keys (OpenAI-style list)', responses: ok() } },
      '/v1/audio/voices': { get: { summary: 'Voice-library names usable as voice', responses: ok() } },
      '/v1/library': { get: { summary: 'Saved voices with their full voicing', responses: ok() } },
      '/v1/voicelab/providers': {
        get: { summary: 'Providers that can design or clone voices, or make sound effects and music', responses: ok() },
      },
      '/v1/voicelab/design': {
        post: { summary: 'Candidate voices from a description (paid): previewId, mime, durationMs', responses: ok() },
      },
      '/v1/voicelab/previews/{id}/audio': {
        get: {
          summary: 'Audio of a design candidate',
          parameters: [idParam],
          responses: { 200: { description: 'Audio', content: { 'audio/*': {} } }, default: { description: 'Error' } },
        },
      },
      '/v1/voicelab/save': {
        post: { summary: 'Keep a design candidate as a voice (added to the library)', responses: ok() },
      },
      '/v1/voicelab/clone': {
        post: {
          summary: 'A voice from recordings (file paths on this computer); needs consent: true from the speaker',
          responses: ok(),
        },
      },
      '/v1/providers': { get: { summary: 'Providers, capabilities, whether a key is set', responses: ok() } },
      '/v1/providers/{id}/voices': {
        get: {
          summary: 'Voices of a provider',
          parameters: [idParam, { name: 'search', in: 'query', schema: { type: 'string' } }],
          responses: ok(),
        },
      },
      '/v1/providers/{id}/models': { get: { summary: 'Models of a provider', parameters: [idParam], responses: ok() } },
      '/v1/projects': {
        get: { summary: 'Projects shared with agents and the API', responses: ok() },
        post: {
          summary: 'Create a project',
          requestBody: body({
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string' }, language: { type: 'string' }, settings: { type: 'object' } },
          }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}': {
        get: { summary: 'A project', parameters: [projectParam], responses: ok() },
        patch: {
          summary: 'Change voice, cast, export, sfx/music generators, assembly profile',
          parameters: [projectParam],
          requestBody: body({ type: 'object' }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/lines': {
        get: {
          summary: 'Lines',
          parameters: [
            projectParam,
            ...['keys', 'status', 'kind', 'search', 'limit', 'offset'].map((name) => ({
              name,
              in: 'query',
              schema: { type: 'string' },
            })),
          ],
          responses: ok(),
        },
        post: {
          summary: 'Add or update lines by key',
          parameters: [projectParam],
          requestBody: body({ type: 'object', properties: { lines: { type: 'array', items: ref('Line') } } }),
          responses: ok(),
        },
        delete: {
          summary: 'Delete lines by key',
          parameters: [projectParam],
          requestBody: body({ type: 'object', properties: { keys: { type: 'array', items: { type: 'string' } } } }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/import': {
        post: {
          summary: 'Import a script (text, CSV/TSV, JSON/i18n, YAML, SRT, WebVTT, Markdown, book)',
          parameters: [projectParam],
          requestBody: body({
            type: 'object',
            properties: { content: { type: 'string' }, format: { type: 'string' }, mapping: { type: 'object' } },
          }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/estimate': {
        post: {
          summary: 'Characters, requests and estimated cost before generating',
          parameters: [projectParam],
          requestBody: body(ref('Select')),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/generate': {
        post: {
          summary: 'Generate takes (speech, sound effects, music)',
          parameters: [projectParam],
          requestBody: body({
            allOf: [ref('Select'), { type: 'object', properties: { autoApprove: { type: 'boolean' } } }],
          }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/lines/{key}/takes': {
        get: { summary: 'Takes of a line', parameters: [projectParam, keyParam], responses: ok() },
        post: {
          summary: 'Upload audio as a take (body = the audio; ?approve=true)',
          parameters: [projectParam, keyParam, { name: 'approve', in: 'query', schema: { type: 'boolean' } }],
          requestBody: { required: true, content: { 'audio/*': {} } },
          responses: ok(),
        },
      },
      '/v1/takes/{id}/audio': {
        get: { summary: 'Audio of a take', parameters: [idParam], responses: { 200: { description: 'Audio' } } },
      },
      '/v1/takes/{id}/approve': { post: { summary: 'Approve a take', parameters: [idParam], responses: ok() } },
      '/v1/takes/{id}/splice': {
        post: {
          summary: 'Fix words of a take with the same words from another take of the line (new take)',
          parameters: [idParam],
          requestBody: body({
            type: 'object',
            required: ['from', 'to', 'donorTakeId'],
            properties: {
              from: { type: 'integer', description: 'First word to replace (index in the take timings)' },
              to: { type: 'integer', description: 'Last word to replace (inclusive)' },
              donorTakeId: { type: 'string' },
              donorFrom: { type: 'integer' },
              donorTo: { type: 'integer' },
              crossfadeMs: { type: 'number' },
              matchLoudness: { type: 'boolean' },
              approve: { type: 'boolean' },
            },
          }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/check': {
        post: {
          summary: 'QA: audio checks and optional speech-to-text',
          parameters: [projectParam],
          requestBody: body({ type: 'object' }),
          responses: ok(),
        },
      },
      '/v1/local-models': {
        get: { summary: 'Models that run on this computer: size, licence, ready', responses: ok() },
      },
      '/v1/projects/{project}/best': {
        post: {
          summary: 'Takes of lines from best to worst by their checks; approve picks the best',
          parameters: [projectParam],
          requestBody: body({
            type: 'object',
            properties: { keys: { type: 'array', items: { type: 'string' } }, approve: { type: 'boolean' } },
          }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/search': {
        post: {
          summary: 'Lines by meaning; without a query, pairs of lines that say nearly the same',
          parameters: [projectParam],
          requestBody: body({
            type: 'object',
            properties: { query: { type: 'string' }, limit: { type: 'integer' } },
          }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/sounds/suggest': {
        post: {
          summary: 'Sounds the script calls for, with prompts (uses a Claude or Gemini key; adds nothing)',
          parameters: [projectParam],
          requestBody: body({
            type: 'object',
            properties: { keys: { type: 'array', items: { type: 'string' } }, music: { type: 'boolean' } },
          }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/sounds': {
        post: {
          summary: 'Add suggested sounds as lines',
          parameters: [projectParam],
          requestBody: body({ type: 'object', required: ['ideas'], properties: { ideas: { type: 'array' } } }),
          responses: ok(),
        },
      },
      '/v1/sounds/search': {
        post: {
          summary: "The user's own sounds that fit a description",
          requestBody: body({
            type: 'object',
            required: ['query'],
            properties: { query: { type: 'string' }, limit: { type: 'integer' } },
          }),
          responses: ok(),
        },
      },
      '/v1/takes/{id}/clean': {
        post: {
          summary: 'A new take without background noise',
          parameters: [idParam],
          requestBody: body({
            type: 'object',
            properties: { strength: { type: 'number' }, approve: { type: 'boolean' } },
          }),
          responses: ok(),
        },
      },
      '/v1/takes/{id}/convert': {
        post: {
          summary: "The same performance in another voice (voiceTakeId needs consent: true from the voice's owner)",
          parameters: [idParam],
          requestBody: body({
            type: 'object',
            properties: {
              voice: { type: 'string' },
              voiceTakeId: { type: 'string' },
              consent: { type: 'boolean' },
              approve: { type: 'boolean' },
            },
          }),
          responses: ok(),
        },
      },
      '/v1/takes/{id}/recitation': {
        post: {
          summary: 'Words of a Quran passage to listen to again (does not judge tajweed)',
          parameters: [idParam],
          responses: ok(),
        },
      },
      '/v1/takes/{id}/dialect': {
        post: { summary: 'Which Arabic a take sounds like (a hint)', parameters: [idParam], responses: ok() },
      },
      '/v1/projects/{project}/review': {
        get: { summary: 'Review queue', parameters: [projectParam], responses: ok() },
      },
      '/v1/projects/{project}/export': {
        post: {
          summary: 'Export clips to a folder (presets web, mobile, unity, godot, master)',
          parameters: [projectParam],
          requestBody: body({ type: 'object' }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/assemble': {
        post: {
          summary: 'Render one file: sequence (audiobook, chapters) or timeline (dub track over the original)',
          parameters: [projectParam],
          requestBody: body({
            type: 'object',
            properties: {
              mode: { enum: ['sequence', 'timeline'] },
              format: { type: 'string' },
              out: { type: 'string' },
            },
          }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/translate': {
        post: {
          summary: 'Translate into a paired project with the same keys',
          parameters: [projectParam],
          requestBody: body({
            type: 'object',
            required: ['language'],
            properties: {
              language: { type: 'string' },
              target: { type: 'string' },
              engine: { enum: ['claude', 'gemini'] },
              context: { type: 'string' },
            },
          }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/history': {
        get: {
          summary: 'Revisions, newest first (key: only those that changed a line; before: revision id for paging)',
          parameters: [
            projectParam,
            ...['key', 'limit', 'before'].map((name) => ({ name, in: 'query', schema: { type: 'string' } })),
          ],
          responses: ok(),
        },
      },
      '/v1/projects/{project}/history/{rev}': {
        get: {
          summary: 'What a revision changed, field by field',
          parameters: [projectParam, { name: 'rev', in: 'path', required: true, schema: { type: 'string' } }],
          responses: ok(),
        },
      },
      '/v1/projects/{project}/undo': {
        post: {
          summary: 'Undo the last revision, or the one given (lines edited since are left and reported)',
          parameters: [projectParam],
          requestBody: body({ type: 'object', properties: { rev: { type: 'string' } } }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/redo': {
        post: { summary: 'Apply the last undone revision again', parameters: [projectParam], responses: ok() },
      },
      '/v1/projects/{project}/checkpoints': {
        get: { summary: 'Named points in the history', parameters: [projectParam], responses: ok() },
        post: {
          summary: 'Name the present state',
          parameters: [projectParam],
          requestBody: body({ type: 'object', required: ['name'], properties: { name: { type: 'string' } } }),
          responses: ok(),
        },
      },
      '/v1/projects/{project}/checkpoints/{checkpoint}': {
        get: {
          summary: 'What changed since a checkpoint, and the keys of lines to generate or export again',
          parameters: [projectParam, checkpointParam],
          responses: ok(),
        },
      },
      '/v1/projects/{project}/checkpoints/{checkpoint}/restore': {
        post: {
          summary: 'Put the project back to a checkpoint (a new revision: it can be undone)',
          parameters: [projectParam, checkpointParam],
          responses: ok(),
        },
      },
      '/v1/projects/{project}/replace': {
        post: {
          summary: 'Find and replace across lines; without apply: true, only shows what would change',
          parameters: [projectParam],
          requestBody: body({
            type: 'object',
            required: ['find', 'replace'],
            properties: {
              find: { type: 'string' },
              replace: { type: 'string' },
              fields: {
                type: 'array',
                items: { enum: ['text', 'tashkeel', 'character', 'style', 'notes', 'section'] },
              },
              matchCase: { type: 'boolean' },
              wholeWord: { type: 'boolean' },
              ignoreMarks: { type: 'boolean' },
              keys: { type: 'array', items: { type: 'string' } },
              apply: { type: 'boolean' },
            },
          }),
          responses: ok(),
        },
      },
      '/v1/usage': {
        get: { summary: 'Characters, requests and estimated cost, today and in the last 30 days', responses: ok() },
      },
      '/v1/webhooks': {
        get: { summary: 'Webhooks and the events they can receive', responses: ok() },
        post: {
          summary: 'Add a webhook; the signing secret is returned once',
          requestBody: body({
            type: 'object',
            required: ['url'],
            properties: {
              url: { type: 'string' },
              events: { type: 'array', items: { type: 'string' } },
              secret: { type: ['string', 'null'] },
            },
          }),
          responses: ok(),
        },
      },
      '/v1/webhooks/{id}': {
        patch: {
          summary: 'Change a webhook',
          parameters: [idParam],
          requestBody: body({ type: 'object' }),
          responses: ok(),
        },
        delete: { summary: 'Remove a webhook', parameters: [idParam], responses: ok() },
      },
      '/v1/webhooks/{id}/test': { post: { summary: 'Send a ping now', parameters: [idParam], responses: ok() } },
      '/v1/webhooks/{id}/deliveries': { get: { summary: 'Delivery log', parameters: [idParam], responses: ok() } },
      '/mcp': {
        post: {
          summary: 'MCP over Streamable HTTP (JSON-RPC)',
          requestBody: body({ type: 'object' }),
          responses: ok(),
        },
      },
    },
  };
}
