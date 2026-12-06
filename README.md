# Rawi Studio · راوي ستوديو

A desktop studio for the voice-over in apps and games. Paste or import your scripts, pick a
provider and a voice per character, fix Arabic pronunciation, keep every take, and export
the clips straight into a web app, a mobile app, Unity or Godot. Claude (or any MCP client)
can drive all of it.

استوديو على سطح المكتب للتعليق الصوتي في التطبيقات والألعاب. استورد نصوصك، واختر المزوّد
والصوت لكل شخصية، واضبط نطق العربية، واحتفظ بكل تسجيل، ثم صدّر الملفات مباشرة إلى تطبيق ويب
أو جوال أو إلى Unity وGodot. ويستطيع Claude (أو أي عميل MCP) تشغيل كل ذلك.

Plan: [docs/PLAN.md](docs/PLAN.md) · الخطة: [docs/PLAN.ar.md](docs/PLAN.ar.md)

## What it does

- **Any script format**: plain lines (`key: text`, `[Character] text`), CSV/TSV, JSON (arrays,
  key→text maps, nested i18n files), YAML, SRT, Markdown, or a folder of existing clips.
- **10 voice providers** (below), several API keys per provider with automatic failover, and a
  backup-model chain when a model's quota runs out.
- **Cast**: a default voice per project, a voice per character, and per-line overrides.
- **Takes**: every generation is kept; approve the best one. Identical requests reuse the take
  for free. Editing the text drops the approval.
- **Pronunciation lexicon** applied before any provider, per project or global.
- **Export presets**: Web app (MP3 + `window.VOICES` list), Mobile app (M4A), Unity (WAV),
  Godot (Ogg Vorbis), Master (lossless WAV). Silence trim, loudness normalisation and a JSON
  manifest (text, duration, word timings).
- **Arabic first**: RTL interface in Arabic and English, tashkeel field per line, and a caution on
  text that looks like Quran (never auto-diacritized).
- **MCP server, CLI and app** share one engine and one local database. Generation requested over
  MCP has per-call and per-day limits, and any project can be hidden from MCP.

## Providers

| Provider         | Key format                                    | Notes                                                                                                                                            |
| ---------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Google Gemini    | API key                                       | 30 voices, style prompt                                                                                                                          |
| ElevenLabs       | API key                                       | Word timings, voice settings, quota check                                                                                                        |
| Azure Speech     | `region:key`                                  | 16 Arabic accents, styles (cheerful, gentle…)                                                                                                    |
| Google Cloud TTS | API key (enable the Cloud Text-to-Speech API) | Chirp 3 HD, Neural2, WaveNet                                                                                                                     |
| OpenAI           | API key                                       | Style instructions (current models shut down 2027-01-06)                                                                                         |
| Amazon Polly     | `region:accessKeyId:secretAccessKey`          | Hala, Zayd (Gulf), Zeina                                                                                                                         |
| Cartesia         | API key                                       | Sonic 3.x, emotions                                                                                                                              |
| Fish Audio       | API key                                       | Your own and public voice models                                                                                                                 |
| MiniMax          | API key                                       | Speech 2.8, emotions                                                                                                                             |
| Voxarium         | none (local)                                  | The offline [Voxarium](https://github.com/AhmadMansy/voxarium) app. Rawi detects it and offers to start it, or to download it when it is missing |

Adding a provider is one file: see `packages/core/src/providers/` and `CLAUDE.md`.

## Run

Needs Node 24+ and pnpm.

```sh
pnpm install
pnpm dev          # desktop app
pnpm rawi         # CLI help
```

Add keys in the app (Settings → Providers) or with the CLI. Secrets go to the system keychain
(Windows Credential Manager, macOS Keychain, libsecret), never to files. Keys are tried from top
to bottom; a key that hits a quota or stops working rests and the next one is used.

```sh
pnpm rawi key add gemini --label "Team account"
pnpm rawi key add azure            # paste: westeurope:0123abcd…
pnpm rawi key list
pnpm rawi key test gemini
```

Environment variables also work and come first: `GEMINI_API_KEY`, `ELEVENLABS_API_KEY`,
`AZURE_SPEECH_KEY`, `GOOGLE_TTS_API_KEY`, `OPENAI_API_KEY`, `POLLY_KEY`, `CARTESIA_API_KEY`,
`FISH_API_KEY`, `MINIMAX_API_KEY`, and the plural form (`GEMINI_API_KEYS=key1,key2`) for several.

## Use from Claude (MCP)

The app shows the exact command under Settings → Claude (MCP). It looks like:

```sh
claude mcp add --scope user rawi-studio -- node "<repo>/packages/cli/src/cli.ts" mcp
```

Then ask things like "import `src/i18n/ar.json` into a new project called my-app, voice the
missing lines with the narrator voice and export with the mobile preset", or use the prompts
`voice_app_strings` and `voice_game_dialogue`.

## CLI

```
rawi projects | create <name> | import <project> <file> | import-audio <project> <dir>
rawi lines <project> [--status draft,failed]
rawi estimate <project> [--keys a,b] [--missing]
rawi generate <project> [--keys a,b] [--missing] [--force] [--approve]
rawi export <project> [--dir <folder>]
rawi voices <provider> [search] | usage | mcp
rawi local [status|start|download]          Voxarium: check, start, or fetch its installer
rawi key add <provider> [--label x] | key list | key test <provider> [id] | key remove <id>
```

## Develop

```sh
pnpm typecheck && pnpm test && pnpm lint
```

Data (database and takes) lives in `%APPDATA%\RawiStudio` (or the platform's app-data folder);
set `RAWI_DATA_DIR` to use another folder. `RAWI_KEYSTORE=memory` keeps keys in memory for tests.
QA screenshots: `RAWI_SHOT=out.png` (and optionally `RAWI_SHOT_JS=…`) captures the window and quits.
