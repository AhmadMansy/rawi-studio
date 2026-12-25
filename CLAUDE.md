# Rawi Studio — notes for Claude

Multi-provider voice-over studio for apps and games (desktop + CLI + MCP). General-purpose: keep
app-specific names, paths and presets out of the code (projects hold those). Plan and milestones: `docs/PLAN.md`
(Arabic: `docs/PLAN.ar.md`). Keep both plan files in sync when scope changes.

## Stack (category P1 + A1)

- Electron 45 + React 19 + Vite 8 (electron-vite 6), TypeScript 7 strict, pnpm 12, Biome, Vitest.
- **Deviations from the stack guide, on purpose:**
  - Electron instead of Tauri: the engine needs Node libraries (MCP SDK, ffmpeg, OS keychain, later
    onnxruntime-node) and the same TS must run in the app, CLI and MCP server.
  - SQLite via built-in `node:sqlite` instead of Postgres + Drizzle: single-user local app. Works in
    both Node 24 and Electron 45 without native rebuilds.
- `@napi-rs/keyring` (N-API, no rebuild) for keys; `ffmpeg-static` for audio.

## Layout

- `packages/core/src` — engine. `engine.ts` (projects, lines, takes, lexicon, generate, export),
  `providers/` (one adapter per provider + `types.ts`; `anthropic.ts` is a key service, not a voice),
  `tashkeel.ts` (engines, word-by-word doc, locks, Quran spans), `tashkeel-cloud.ts` (Mishkal and inference-endpoint servers; their keys are `url|token` in
  `providers/tashkeel-servers.ts`), `tashkeel-local.ts` (rawi-ensemble ONNX,
  pinned files + SHA-256, lazy `onnxruntime-node`), `library.ts` (voice library / presets, provider switch), `qa.ts` (audio checks,
  transcript comparison, review queue, waveform), `stt.ts` (speech-to-text engines),
  `quran.ts` (verified text, detection),
  `arabic.ts` (pure helpers, also used by the renderer via `@rawi/core/arabic`), `importers.ts`, `audio.ts`, `db.ts`
  (migrations array; append, never edit old ones), `secrets.ts`, `voicelab.ts` (design, clone),
  `translate.ts` (translation engines, paired projects), `splice.ts` (fix words of a take from another take), `assemble.ts` (sequence/timeline render, media →
  timed lines, mux), `books.ts` (EPUB), `webhooks.ts`, `api-token.ts`, `mcp-clients.ts` (config of every MCP client),
  `history.ts` + `history-context.ts` (versions of every edit; triggers in `db.ts`), `billing.ts` (cost, quotas, usage report),
  `batch.ts` (several lines in one request, cutting the audio), `replace.ts`, `bundle.ts` + `zip.ts` (`.rawi` files),
  `sidecar.ts` (local models: Python env, server process; script in `packages/sidecar`),
  `models.ts` (ONNX models inside the app: list, terms, downloads, sessions), `dsp.ts` (FFT, mels, seeded noise),
  `local-audio.ts` (speech detection, noise, separation, speakers, naturalness, watermark), `local-stt.ts` (Whisper),
  `embeddings.ts` (cached vectors), `sounds.ts` (prompt translation, suggestions, sound search), `voice-tools.ts` (clean,
  convert, dialect, wrong voice, best take, recitation, search by meaning), `text-ai.ts` (small JSON jobs for Claude/Gemini).
- `packages/cli/src` — `cli.ts` (commands), `mcp.ts` (`createMcpServer()`, used by stdio and HTTP),
  `server.ts` (local HTTP API: REST, OpenAI-compatible speech, MCP over HTTP) and `openapi.ts`. Run directly
  with Node's type stripping: imports use `.ts` extensions and only erasable TS syntax (no enums, no
  parameter props). The desktop app bundles `@rawi/cli/server` and `@rawi/cli/mcp` (`src/main/mcp-server.ts`
  is the stdio entry MCP clients start with `ELECTRON_RUN_AS_NODE=1`).
- `apps/desktop` — `src/main` (IPC API object, `rawi-audio://` protocol, `updater.ts`), `src/preload`,
  `src/renderer/src` (React; strings in `i18n.ts`, `i18n-shell.ts`, `i18n-studio.ts`, `i18n-versions.ts` and `i18n-models.ts`, both `ar` and `en`
  required for every key).
- Crowd validation: `packages/core/src/crowd-protocol.ts` (the contract; the page keeps a copy, so change both together; no Node
  imports), `crowd.ts` (link, publish, pull, apply; `crowd_links` table), `providers/crowd.ts` (publish
  token as a key service). The volunteer page itself is a separate repo, `sanabel-contribute` (served at
  https://sanabelapps.com/contribute/); Rawi only talks to it over this API.

## Commands

```
pnpm dev | pnpm build | pnpm typecheck | pnpm test | pnpm lint
pnpm rawi <cmd>                     # CLI
pnpm --filter @rawi/desktop dist    # installer for this OS in apps/desktop/release (CI: push a v* tag; docs/RELEASING.md)
RAWI_DATA_DIR=<tmp> ...             # use a throwaway data folder for tests/QA
RAWI_SHOT=out.png [RAWI_SHOT_JS=…]  # screenshot the app and quit
pnpm rawi serve | connect | translate | transcribe | assemble | webhook   # see `pnpm rawi`
RAWI_APPS_ROOT=<dir>                # tests: where local apps (Voxarium, VoiceStudio) are looked for on macOS
```

## Rules

- Never return or log API keys; MCP tools must not expose them (labels and usage are fine, not even
  the last 4 characters). Secrets are only in the keychain; `api_keys` holds the list, `key_health`
  which key rests until when. Always get keys through `activeKeys()` / `synthWithFallback` so key
  rotation applies. Adapters must set `ProviderError.auth`, `.quota` and `.retryAfterMs` correctly.
- `RAWI_KEYSTORE=memory` keeps secrets in memory (tests, QA).
- MCP and API generation goes through `core.generate({ source: 'mcp' | 'api' })` (or `core.speak` for text
  outside a project, `translateProject`, `transcribeToLines`), which enforce the per-call and per-day limits
  (`mcp.*` / `api.*`) and the per-project switch (`guardRemote`). Keep it that way for any new paid tool.
- The local API listens on 127.0.0.1 only, checks the Host header, refuses browser origins not in
  `api.allowedOrigins`, and needs the token from `api-token.ts` on every route except discovery/OpenAPI.
  Projects with the agent switch off are invisible to it; only the app may change that switch.
- Edits are versioned by SQL triggers on `lines`, `projects` and `lexicon`. A new column there must be added to
  `HISTORY_COLUMNS` (`db.ts`) or undo will not bring it back. Entry points run work inside
  `withHistory({ source, action }, fn)` so one user action or tool call is one revision. Going back is always a new
  revision and never touches the agent switch (`mcp_enabled`).
- Every paid call records its usage through `logUsage` (requests, tokens, tier, cost). A provider's `billing` says how it
  charges (`unit`, `requestQuota`, `price`, `flex`, `lineBreak`), with the date and page the prices came from. Gemini bills
  by token and limits requests: do not describe shared requests as cheaper there. Audio of a shared request is only cut
  when the cut is certain (`splitBatch` returns null otherwise).
- Usage shown to agents or the API uses `usageReport(days, { shared: true })`, which leaves out hidden projects.
- Webhooks are not exposed over MCP. Payloads carry ids, keys, counts and paths, never keys or audio.
- Voice cloning requires `consent: true` (UI checkbox, MCP/CLI flag); never clone without the user asking.
- Sound lines (`kind` `sfx`/`music`) use `Provider.soundEffect` / `music`; the text is the prompt and
  skips the lexicon. A provider can add `designVoice`, `saveDesignedVoice`, `cloneVoice`, `deleteVoice`
  and `about` (local, notes, default sfx/music models).
- Do not auto-diacritize Quran text. Quran spans must come from verified Uthmani text (`quran.ts`), and
  words inside a span are never sent to a tashkeel engine.
- Adding a tashkeel engine: implement `TashkeelEngine` in `tashkeel.ts` (or its own file) and add it to
  `TASHKEEL_ENGINES`. It gets lines as word arrays and must return the same shape; the caller rejects
  any word whose letters changed. Keys go through the same rotation (`keyProvider` names whose keys).
  A service that only holds keys (like Anthropic) goes in `KEY_SERVICES` so Settings shows it.
- Claude calls use the official `@anthropic-ai/sdk`, not raw fetch.
- `onnxruntime-node` is a dependency of both core and the desktop app (so electron-vite keeps it
  external) and is imported lazily. Its install script only fetches optional CUDA files and is not
  allowed to run (`pnpm-workspace.yaml`). Model files are downloaded at runtime, never committed.
- `RAWI_TEST_MODEL_DIR=<folder with rawi_ensemble.int8.onnx + vocab.json>` runs the real-model test.
- Adding a provider: implement `Provider` in `packages/core/src/providers/<id>.ts` (set `envVar`,
  `keyUrl`, `keyFormat` for multi-part keys, `needsKey: false` for local engines, `emotions` if it
  has named styles) and register it in `providers/index.ts`. Use the helpers in `providers/http.ts`
  (`failure`, `googleFailure`, `splitKey`) so errors map to auth / quota / retry-after, and `deadline(ms, req.signal)`
  as the fetch signal so Stop ends the request. Verify model
  IDs and request shapes against the provider's current docs and note the date in the file header;
  do not pin from memory. Add a mocked-fetch test in `packages/core/test/providers.test.ts`.
- Local engines (separate apps such as Voxarium) set `Provider.local` (`providers/local-app.ts`):
  `status()` returns ready / starting / apiOff / stopped / missing, `launch()`, and
  `latestInstaller()` from GitHub releases. Downloads are checked against `SHA256SUMS.txt`, and the
  app only opens installers it downloaded itself.
- Export presets live in `EXPORT_PRESETS` (`packages/core/src/types.ts`); the renderer imports them
  from `@rawi/core/types`, which must stay free of Node imports.
- Lexicon IPA goes only to providers with the `phonemes` capability (`SynthRequest.phonemes`); it is
  part of the take hash only when used, so older takes stay cached. Others get the replacement.
- Previews (`previewVoice`, `previewSound`) are cached in `_previews` by voice + text and recorded in
  `usage`. They are not exposed over MCP; MCP `speak` uses `core.speak`, which applies the MCP limits.
- MCP clients: add or fix a client in `MCP_CLIENTS` (`mcp-clients.ts`) only from its current docs, with the
  date in the header; installs must keep the rest of the user's config byte-identical and write a `.bak`.
- Local models (`sidecar.ts`, `providers/sidecar.ts`, `packages/sidecar/rawi_sidecar.py`): add an engine only
  if its code and weights allow commercial use; note licence and date in the engine list. The server stays on
  127.0.0.1 with its token; everything it installs lives in `<data>/sidecar`. `RAWI_SIDECAR_URL` +
  `RAWI_SIDECAR_TOKEN` point at a server started by hand; the `dummy` engine is for tests.
- Models inside the app (`AUDIO_MODELS` in `models.ts`): pin repo, revision, size and SHA-256; code, weights **and the base
  weights** must allow commercial use. A licence with conditions goes in `terms`; only a person may accept it (app click or
  CLI `--accept`), never MCP or the API. Sessions run through `withSession` (one at a time, freed when idle). A feature
  without its model says which one is missing (`requireModel`), and the app offers it with `NeedsModels`.
  Texts per model in the app: `model_<id>`, `modelAbout_<id>`, `terms_<termsId>_<n>`.
- The recitation check only lists words to listen to again. Never word it as a verdict, and never score Quran lines with
  `naturalness` (it rates a master reciter as unnatural).
- `convertVoice` with `voiceTakeId` copies a voice: it needs `consent: true` like cloning. `useSound` only takes files of
  takes and of `sounds.folders`.
- Packaging: `apps/desktop/electron-builder.ts` (a `.yml` next to it would win: do not add one). Signing turns on
  only when its secrets are set; package with `pnpm exec electron-builder`, never `npx` (it drops native
  modules). Auto-update (`src/main/updater.ts`) is off in dev and falls back to "open the release page" when the
  build cannot replace itself.
- Adding a speech-to-text engine: implement `SttEngine` in `stt.ts` and add it to `STT_ENGINES`; keys go
  through `withKeys` (tashkeel.ts). Never send the script as a prompt (it biases the transcript). STT
  usage is recorded in `usage.seconds` (chars 0); over MCP it is capped by `mcp.maxSttSecondsPerCall`.
- Crowd: the page never changes a Rawi project. Pulling only adds takes (provider/source `crowd`, with
  `settings.crowdCandidateId`) and lists text fixes; `applyCrowdText` is an explicit step. Publishing makes
  text and audio public, so over MCP it is only done when the user asks. Change the protocol in
  `crowd-protocol.ts` only together with both sides, and bump `CROWD_PROTOCOL` when it breaks. Additions that
  older pages lack (`reasons`, `comments`) stay optional and Rawi treats them as empty.
  Volunteer progress (stats, streaks, badges, points) is in `app/lib/progress.ts`, client-safe and shared by
  server and UI; badge names are i18n keys `badge_<id>` / `badgeHint_<id>`.
  The crowd page stays deployment-free: ids and vars go in an ignored `wrangler.<name>.jsonc`
  (`CROWD_CONFIG`), the path in `CROWD_BASE`. D1 schema changes: edit `app/db/schema.ts`, `pnpm db:generate`.
  Server-only code in the page lives in `*.server.ts`; route components may only import client-safe modules
  (`lib/base.ts` for the base path).
- UI: logical CSS properties only (RTL), every string in both languages. Exception: the waveform
  timeline in ReviewTab uses physical left/width, because time runs left to right in every language.
- License: AGPL-3.0-or-later (`LICENSE`), with a CLA (`CLA.md`, `CCLA.md`, bot in `.github/workflows/cla.yml`) so the
  maintainer can also license the code commercially. Keep `license` in every package.json; do not add code under a
  licence that cannot go into an AGPL project.
- Branding: the app icon is `apps/desktop/build/icon.png` (1024 px, electron-builder makes every platform's format
  from it), the sidebar logo `src/renderer/src/assets/logo.png`, README art in `docs/assets` and `docs/screenshots`.
