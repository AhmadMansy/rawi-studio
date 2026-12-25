<div align="center">

<img src="docs/assets/banner.jpg" alt="Rawi Studio: AI voices for apps, games and audiobooks" width="100%" />

<br /><br />

<img src="docs/assets/icon.png" alt="" width="88" height="88" />

# Rawi Studio · راوي ستوديو

**AI voices for apps, games and audiobooks.** · **أصوات بالذكاء الاصطناعي للتطبيقات والألعاب والكتب.**

![License](https://img.shields.io/badge/license-AGPL--3.0-blue)
![Platform](https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-555)
![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)
![Providers](https://img.shields.io/badge/voice%20providers-15-8B5CF6)
![MCP](https://img.shields.io/badge/MCP-ready-F59E0B)

[What it does](#what-it-does) · [Screenshots](#screenshots) · [Providers](#providers) · [Run](#run) ·
[Connect AI tools](#connect-ai-tools-mcp-the-api-and-webhooks) · [License](#license-and-contributing)

<br />

<img src="docs/screenshots/script.png" alt="A game script in Rawi Studio: keys, characters and the status of every line" width="900" />

</div>

A desktop studio for the voice-over in apps and games. Paste or import your scripts, pick a
provider and a voice per character, fix Arabic pronunciation, keep every take, and export
the clips straight into a web app, a mobile app, Unity or Godot. Claude (or any MCP client)
can drive all of it.

<div dir="rtl">

استوديو على سطح المكتب للتعليق الصوتي في التطبيقات والألعاب. استورد نصوصك، واختر المزوّد
والصوت لكل شخصية، واضبط نطق العربية، واحتفظ بكل تسجيل، ثم صدّر الملفات مباشرة إلى تطبيق ويب
أو جوال أو إلى Unity وGodot. ويستطيع Claude (أو أي عميل MCP) تشغيل كل ذلك.

</div>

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
- **Version history**: every edit by you or an agent is recorded, with undo and redo, word-by-word
  differences, versions of each line, and named checkpoints to compare with or go back to.
- **Know and lower the cost**: requests and estimated cost before generating, a usage page and a monthly
  budget. Several lines can share one request (cut back into one take per line) where requests are
  limited or charged, and Gemini 3.8 voices can use the half-price Flex tier.
- **Find and replace** across the script, with or without Arabic diacritics, and **project files**
  (`.rawi`) to back up a project with its audio or move it to another computer.
- **Pronunciation lexicon** applied before any provider, per project or global.
- **Export presets**: Web app (MP3 + `window.VOICES` list), Mobile app (M4A), Unity (WAV),
  Godot (Ogg Vorbis), Master (lossless WAV). Silence trim, loudness normalisation and a JSON
  manifest (text, duration, word timings).
- **Arabic first**: RTL interface in Arabic and English, tashkeel field per line, and a caution on
  text that looks like Quran (never auto-diacritized).
- **Sound effects and music** as lines of a project (the text is the prompt), generated, reviewed and
  exported with the voice-over. Free on your computer with Stable Audio 3 Small, or with ElevenLabs. Rawi can read
  the script and suggest the sounds it needs, make several versions to choose from, make loops without a seam, and
  find sounds in your own folders when you describe them.
- **Free helpers on your computer** (Settings → Models on this computer; nothing is uploaded): Whisper to hear takes
  back and to turn videos into timed lines, noise removal, removing the voices from a video and keeping its music, telling
  speakers apart, a warning when a take is in the wrong voice, the best take of each line, search by meaning, a hidden
  watermark, and a check that points at Quran words to listen to again (never a verdict on the recitation).
- **Act it yourself**: record a line your way and give the performance to a cloned voice (Chatterbox, local).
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

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/home.png" alt="Home screen with quick starts, getting-started steps and recent projects" /><br /><sub><b>Home</b>: start a project, import a script, dub a video or narrate a book.</sub></td>
    <td width="50%"><img src="docs/screenshots/tashkeel.png" alt="Tashkeel tab with engine choice, Quran spans and lines word by word" /><br /><sub><b>Tashkeel</b>: diacritize Arabic word by word; Quran is never auto-diacritized.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/library.png" alt="Voice library with saved voices and a provider's voices" /><br /><sub><b>Voice library</b>: audition, star and save voices from any provider.</sub></td>
    <td><img src="docs/screenshots/voicelab.png" alt="Voice lab: design a voice, clone a voice, sound effects and music" /><br /><sub><b>Voice lab</b>: design or clone a voice, make sound effects and music.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/export.png" alt="Export tab with presets for web, mobile, Unity and Godot" /><br /><sub><b>Export</b>: presets for web, mobile, Unity and Godot, with loudness and a manifest.</sub></td>
    <td><img src="docs/screenshots/connect.png" alt="Connect page with one-click MCP setup and the local API" /><br /><sub><b>Connect</b>: one-click MCP for 20 AI tools, a local API and webhooks.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/settings.png" alt="Settings with theme, language and provider keys" /><br /><sub><b>Settings</b>: several keys per provider with automatic failover.</sub></td>
    <td><img src="docs/screenshots/home-ar-light.png" alt="The home screen in Arabic with the light theme" /><br /><sub>Arabic first: a right-to-left interface, in light and dark.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/models.png" alt="Settings section with free models to download: transcription, checks, cleaning and sounds" /><br /><sub><b>Models on this computer</b>: free transcription, checks, cleaning and sound effects.</sub></td>
    <td><img src="docs/screenshots/generate.png" alt="Dialog before generating: requests, estimated cost, shared requests and number of takes" /><br /><sub><b>Before generating</b>: requests, cost, shared requests and several takes at once.</sub></td>
  </tr>
</table>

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
| Local sounds      | none (local)                                  | Sound effects and music by Stable Audio 3 Small, inside Rawi. Powered by Stability AI: free under 1M US dollars of yearly revenue, with terms you accept before the download                                                              |
| OpenAI-compatible | `https://host:port/v1` or `…/v1\|apiKey`      | Any server with `/audio/speech`: Kokoro-FastAPI, LocalAI, Speaches, a proxy…                                                                                                                                                              |
| Deepgram          | API key                                       | Aura-2 and Flux voices (no Arabic)                                                                                                                                                                                                        |
| Inworld           | API key (Basic)                               | TTS-2, word timings, Arabic                                                                                                                                                                                                               |

Voice design, cloning, sound effects and music: ElevenLabs (all four), Local sounds (sound effects, music), MiniMax and Fish (design,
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
rawi generate <project> [--keys a,b] [--missing] [--force] [--approve] [--batch auto|on|off] [--economy]
rawi history <project> [--key k] | undo <project> [rev] | redo <project>
rawi checkpoint <project> [add|compare|restore|delete <name>]
rawi replace <project> <find> <with> [--whole] [--apply] | bundle save <project> <file> | bundle open <file>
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
rawi models [download <id> [--accept] | remove <id>]     free models inside Rawi (Whisper, noise removal, sounds…)
rawi sounds suggest <project> | search "description" | use <project> <key> <file> | folder add <dir>
rawi best <project> [--approve] | clean <take> | recite <project> | dialect <take>
rawi convert <project> <key> --voice <clone-id> [--file me.wav]     your performance in a cloned voice
rawi find <project> "meaning" | similar <project> | watermark <file> | background <project> <video>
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

## License and contributing

Rawi Studio is free software under the **GNU Affero General Public License v3.0 or later**
(see [`LICENSE`](LICENSE)). Copyright © Ahmed A. Mansy and Rawi Studio contributors.

Voice providers, models and voices keep their own terms: you accept each provider's terms when you add
its key, and each local model's license is shown before it is downloaded.

Contributions are welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) first: you will be asked to sign a
[CLA](CLA.md) once, which keeps the project open source and lets the maintainer license it in additional
ways later (for example a commercial license). You keep the copyright in what you contribute. Please
follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security problems privately (see
[`SECURITY.md`](SECURITY.md)).
