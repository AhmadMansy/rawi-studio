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
  `tashkeel.ts` (engines, word-by-word doc, locks, Quran spans), `tashkeel-local.ts` (rawi-ensemble ONNX,
  pinned files + SHA-256, lazy `onnxruntime-node`), `library.ts` (voice library / presets, provider switch),
  `quran.ts` (verified text, detection),
  `arabic.ts` (pure helpers, also used by the renderer via `@rawi/core/arabic`), `importers.ts`, `audio.ts`, `db.ts`
  (migrations array; append, never edit old ones), `secrets.ts`.
- `packages/cli/src` — `cli.ts` (commands) and `mcp.ts` (MCP server). Run directly with Node's type
  stripping: imports use `.ts` extensions and only erasable TS syntax (no enums, no parameter props).
- `apps/desktop` — `src/main` (IPC API object, `rawi-audio://` protocol), `src/preload`,
  `src/renderer/src` (React; strings in `i18n.ts`, both `ar` and `en` required for every key).

## Commands

```
pnpm dev | pnpm build | pnpm typecheck | pnpm test | pnpm lint
pnpm rawi <cmd>                     # CLI
RAWI_DATA_DIR=<tmp> ...             # use a throwaway data folder for tests/QA
RAWI_SHOT=out.png [RAWI_SHOT_JS=…]  # screenshot the app and quit
```

## Rules

- Never return or log API keys; MCP tools must not expose them (labels and usage are fine, not even
  the last 4 characters). Secrets are only in the keychain; `api_keys` holds the list, `key_health`
  which key rests until when. Always get keys through `activeKeys()` / `synthWithFallback` so key
  rotation applies. Adapters must set `ProviderError.auth`, `.quota` and `.retryAfterMs` correctly.
- `RAWI_KEYSTORE=memory` keeps secrets in memory (tests, QA).
- MCP generation goes through `core.generate({ source: 'mcp' })`, which enforces the per-call and
  per-day limits and the per-project MCP switch. Keep it that way for any new generating tool.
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
  (`failure`, `googleFailure`, `splitKey`) so errors map to auth / quota / retry-after. Verify model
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
- Previews (`previewVoice`) are cached in `_previews` by voice + text and recorded in `usage`. They are
  not exposed over MCP (MCP generation must go through `generate` and its limits).
- UI: logical CSS properties only (RTL), every string in both languages.
