# Rawi Studio · راوي ستوديو

A desktop studio for the voice-over in apps and games. Paste or import your scripts, pick a
provider and a voice per character, fix Arabic pronunciation, keep every take, and export
the clips straight into a web app, a mobile app, Unity or Godot. Claude (or any MCP client)
can drive all of it.

استوديو على سطح المكتب للتعليق الصوتي في التطبيقات والألعاب. استورد نصوصك، واختر المزوّد
والصوت لكل شخصية، واضبط نطق العربية، واحتفظ بكل تسجيل، ثم صدّر الملفات مباشرة إلى تطبيق ويب
أو جوال أو إلى Unity وGodot. ويستطيع Claude (أو أي عميل MCP) تشغيل كل ذلك.

Plan: [docs/PLAN.md](docs/PLAN.md) · الخطة: [docs/PLAN.ar.md](docs/PLAN.ar.md) · Recipes (web, Unity, Godot, OpenAI clients, CI, webhooks, agents): [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md)

## What it does

- **Any script format**: plain lines (`key: text`, `[Character] text`), CSV/TSV, JSON (arrays,
  key→text maps, nested i18n files), YAML, SRT, Markdown, or a folder of existing clips.
- **15 voice providers** (below, local ones included), several API keys per provider with automatic failover, and a
  backup-model chain when a model's quota runs out.
- **Cast**: a default voice per project, a voice per character, and per-line overrides.
- **Takes**: every generation is kept; approve the best one. Identical requests reuse the take
  for free. Editing the text drops the approval.
- **Fix single words**: when a take is right except for a word or two, take those words from another
  take of the line. Rawi cuts in the pauses, matches the loudness and blends the joins (a new take; the
  originals stay).
- **Pronunciation lexicon** applied before any provider, per project or global.
- **Export presets**: Web app (MP3 + `window.VOICES` list), Mobile app (M4A), Unity (WAV),
  Godot (Ogg Vorbis), Master (lossless WAV). Silence trim, loudness normalisation and a JSON
  manifest (text, duration, word timings).
- **Arabic first**: RTL interface in Arabic and English, tashkeel field per line, and a caution on
  text that looks like Quran (never auto-diacritized).
- **Sound effects and music** as lines of a project (the text is the prompt), generated, reviewed and
  exported with the voice-over.
- **Voice lab**: design a voice from a description, clone one from recordings (with the speaker's
  consent), and try sound effects and music. New voices go to the voice library.
- **Translate and voice**: a paired project in another language with the same keys, so the same app
  code plays either language.
- **Dubbing**: a video or recording becomes timed lines (speech-to-text), you translate and voice them,
  and Rawi mixes the new track at the right times over the original, and back onto the video.
- **Audiobooks**: EPUB, Markdown or long text → paragraph lines with chapters → one M4B/MP3 with
  chapter markers.
- **Record in the app**: keep your own reading (or a voice actor's) as a take, with a level meter.
- **Connect anything**: one-click MCP setup for 20 AI tools (Claude Code and Desktop, Cursor, VS Code,
  Copilot, Windsurf, Codex, Gemini CLI, Zed, Cline, LM Studio, Goose, Continue, Junie, opencode, Kiro,
  Warp…), a local HTTP API (REST + OpenAI-compatible speech + MCP over HTTP, OpenAPI), and signed
  webhooks for n8n, Zapier, Make or your own server.
- **MCP server, CLI, API and app** share one engine and one local database. Generation requested by
  agents or the API has per-call and per-day limits, and any project can be hidden from them.

## Providers

| Provider          | Key format                                    | Notes                                                                                                                                                                                                                                     |
| ----------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Gemini     | API key                                       | 30 voices, style prompt                                                                                                                                                                                                                   |
| ElevenLabs        | API key                                       | Word timings, voice settings, quota check                                                                                                                                                                                                 |
| Azure Speech      | `region:key`                                  | 16 Arabic accents, styles (cheerful, gentle…)                                                                                                                                                                                             |
| Google Cloud TTS  | API key (enable the Cloud Text-to-Speech API) | Chirp 3 HD, Neural2, WaveNet                                                                                                                                                                                                              |
| OpenAI            | API key                                       | Style instructions (current models shut down 2027-01-06)                                                                                                                                                                                  |
| Amazon Polly      | `region:accessKeyId:secretAccessKey`          | Hala, Zayd (Gulf), Zeina                                                                                                                                                                                                                  |
| Cartesia          | API key                                       | Sonic 3.x, emotions                                                                                                                                                                                                                       |
| Fish Audio        | API key                                       | Your own and public voice models                                                                                                                                                                                                          |
| MiniMax           | API key                                       | Speech 2.8, emotions                                                                                                                                                                                                                      |
| Voxarium          | none (local)                                  | The offline [Voxarium](https://github.com/AhmadMansy/voxarium) app. Rawi detects it and offers to start it, or to download it when it is missing                                                                                          |
| Local models      | none (local)                                  | Open models run by Rawi in its own Python environment (Settings → Local models): Chatterbox Multilingual (Arabic + 22 languages, voice cloning, MIT) and Kokoro (English and more, Apache-2.0). Free and offline after the first download |
| VoiceStudio       | none (local)                                  | The local [VoiceStudio](https://voicestudio.sh) app on port 3900 (`RAWI_VOICESTUDIO_URL` to change): speech, cloning, design                                                                                                              |
| OpenAI-compatible | `https://host:port/v1` or `…/v1\|apiKey`      | Any server with `/audio/speech`: Kokoro-FastAPI, LocalAI, Speaches, a proxy…                                                                                                                                                              |
| Deepgram          | API key                                       | Aura-2 and Flux voices (no Arabic)                                                                                                                                                                                                        |
| Inworld           | API key (Basic)                               | TTS-2, word timings, Arabic                                                                                                                                                                                                               |

Voice design, cloning, sound effects and music: ElevenLabs (all four), MiniMax and Fish (design,
clone), Cartesia (clone), VoiceStudio (design, clone).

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

## Connect AI tools (MCP), the API and webhooks

In the app: **Connect**. It finds the AI tools on this computer and adds Rawi to them in one click
(a `.bak` copy of the tool's config is kept), or shows the config to paste. Two ways for a tool to
reach Rawi:

- **Start Rawi for the tool** (stdio, recommended): the tool runs Rawi's own binary in the background;
  works with the app closed, no Node.js needed.
- **Through the local API**: `http://127.0.0.1:3917/mcp` with the API token.

From a terminal:

```sh
pnpm rawi connect                      # which tools are installed, and where Rawi is already added
pnpm rawi connect cursor --install     # add Rawi to Cursor (also: claude-desktop, vscode, codex, gemini, zed…)
pnpm rawi connect claude-code          # print the `claude mcp add …` command
```

Then ask things like "import `src/i18n/ar.json` into a new project called my-app, voice the
missing lines with the narrator voice and export with the mobile preset", or use the prompts
`voice_app_strings`, `voice_game_dialogue`, `dub_video`, `narrate_book` and `sound_design`.

**Local API** (Connect → Local API, or `pnpm rawi serve`): REST under `/v1`, an OpenAI-compatible
`/v1/audio/speech` (point any OpenAI client at it: voice = a voice-library name), MCP at `/mcp`, and the
OpenAPI description at `/openapi.json`. Only this computer can reach it; every call needs the token
(`pnpm rawi api token`).

```sh
curl http://127.0.0.1:3917/v1/audio/speech -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"voice":"Narrator","input":"مرحبا"}' -o hello.mp3
```

**Webhooks** (Connect → Webhooks, `pnpm rawi webhook add <url>`): a signed JSON POST when generation,
approval, export, QA, translation or assembly finishes.

## CLI

```
rawi projects | create <name> | import <project> <file> | import-audio <project> <dir>
rawi lines <project> [--status draft,failed]
rawi estimate <project> [--keys a,b] [--missing]
rawi generate <project> [--keys a,b] [--missing] [--force] [--approve]
rawi export <project> [--dir <folder>]
rawi takes <project> <key> | splice <project> <key> <from> <to> [--donor take]   fix words from another take
rawi voices <provider> [search] | usage | mcp | serve [--port 3917] | api token [--rotate]
rawi connect [client] [--http] [--install|--uninstall]
rawi translate <project> --to en [--engine claude|gemini] [--missing]
rawi transcribe <project> <video-or-audio>        timed lines (first step of dubbing)
rawi assemble <project> [--mode sequence|timeline] [--format m4a] [--bed video.mp4] [--video video.mp4]
rawi import-book <project> <book.epub|.md|.txt>
rawi speak "text" [--voice "Narrator"] | design <provider> "description" | clone <provider> <name> <files…> --consent
rawi webhook list | add <url> [--events a,b] | test <id> | remove <id>
rawi local [status|start|download]          Voxarium: check, start, or fetch its installer
rawi sidecar status | install chatterbox|kokoro | start | stop   local models (Python, offline)
rawi key add <provider> [--label x] | key list | key test <provider> [id] | key remove <id>
```

## Develop

```sh
pnpm typecheck && pnpm test && pnpm lint
```

Data (database and takes) lives in `%APPDATA%\RawiStudio` (or the platform's app-data folder);
set `RAWI_DATA_DIR` to use another folder. `RAWI_KEYSTORE=memory` keeps keys in memory for tests.
QA screenshots: `RAWI_SHOT=out.png` (and optionally `RAWI_SHOT_JS=…`) captures the window and quits.

Releases: push a `v*` tag; CI builds installers for Windows, macOS and Linux, signs them when the signing
secrets are set, and attaches them to a draft GitHub release. The app updates itself from those releases
(Settings → Updates). See [docs/RELEASING.md](docs/RELEASING.md).
