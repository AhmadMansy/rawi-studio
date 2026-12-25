# Rawi Studio — plan

> العربية: [PLAN.ar.md](PLAN.ar.md)

A desktop studio that turns scripts into voice-over with any provider, keeps every take, fixes
Arabic pronunciation, and exports straight into an app or a game. Claude can drive all of it over
MCP. It is general-purpose: any team making Arabic/English apps, games or stories; the first users
are a team's educational apps and kids' games.

## Stack

Category **P1 + A1** → Electron + React + Vite + TypeScript strict, core engine usable without the
window (CLI + MCP). Local SQLite through Node's built-in `node:sqlite` (WAL, shared by app, CLI and
MCP). Keys in the OS keychain (`@napi-rs/keyring`). ffmpeg via `ffmpeg-static`.

Why not Tauri (the default)? The engine needs Node libraries (MCP SDK, ffmpeg, keychain, later
onnxruntime-node for local tashkeel), and running the same TypeScript in the app, CLI and MCP is
simpler in Electron. Why not Postgres + Drizzle? It is a single-user local app; SQLite file in the
app-data folder.

## Architecture

```
packages/core      engine: projects, lines, takes, lexicon, generation, import, export, usage
packages/core/src/providers   one adapter per provider (Provider interface)
packages/cli       `rawi` command line + MCP server (stdio)
apps/desktop       Electron app (Arabic/English, RTL)
```

The MCP server and CLI use `core` directly, so they work while the app is closed. The app polls a
revision counter and refreshes when Claude or the CLI changes a project.

## Concepts

- **Project**: one app or audio set. Default voice, cast, export profile.
- **Line**: key (file name), text, optional tashkeel, character, style, notes, per-line voice.
  Status: draft → generated → approved (or failed). Editing the text or tashkeel drops the approval.
- **Take**: one generated (or imported) audio file with provider, model, voice, settings, word timings.
  Identical requests (same provider, model, voice, style, settings and text) reuse the take: no cost.
- **Voicing**: project default ← character (cast) ← line override ← one-run override.
- **Lexicon**: word → replacement (fixed tashkeel or respelling), per project or global, applied
  before any provider.
- **Keys**: several per provider, tried in order. Quota or rate limit → that key rests for that model
  (as long as the provider asks, an hour for daily or credit limits); invalid key → it rests for all
  models; then the model fallback chain. Rest state is in the database, so the app, CLI and MCP share it.
- **Export profile**: folder, file pattern, format, bitrate, sample rate, mono, trim silence,
  loudness (LUFS), approved-only or newest, manifest (JSON with text, duration and timings, or a JS
  global `window.VOICES = [...]` for plain web apps). Presets: web, mobile, Unity, Godot, master.

## Milestones

| #       | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Status                                                                                                                                                                                                                                                         |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M0**  | Monorepo, core, SQLite, keychain, Gemini + ElevenLabs, import (text, CSV/TSV, JSON/i18n, YAML, SRT, Markdown), takes, approve, cache, quota fallback chain, lexicon, export + manifests, MCP (18 tools at first), CLI, bilingual desktop UI, several keys per provider with automatic failover                                                                                                                                                                         | **Done** (live provider calls not yet run: no keys on the machine)                                                                                                                                                                                             |
| **M1a** | Tashkeel with LLMs (Claude, Gemini), each result kept per line, side-by-side comparison, per-word picker, word locks; Quran spans from the verified Uthmani text (Tanzil) with detection of Quran in ordinary spelling                                                                                                                                                                                                                                                 | **Done** (engine calls checked with mocks only: no keys on the machine)                                                                                                                                                                                        |
| **M1b** | Local tashkeel: rawi-ensemble (Apache-2.0, 5 MB int8 ONNX, pinned and checksum-checked) on onnxruntime-node, free and offline; every engine leaves Quran it detects alone even when unmarked                                                                                                                                                                                                                                                                           | **Done**                                                                                                                                                                                                                                                       |
| **M1c** | Tashkeel servers behind the same engine interface: Mishkal (self-hosted or its public server) and any Hugging Face / custom inference endpoint (no hosted vendor API is alive, documented and commercially usable today)                                                                                                                                                                                                                                               | **Done** (Mishkal checked live against its public server; the endpoint engine with mocks only)                                                                                                                                                                 |
| **M2a** | Providers: Azure Speech, Google Cloud TTS, OpenAI, Amazon Polly, Cartesia, Fish Audio, MiniMax, Voxarium (local); export presets for web, mobile, Unity, Godot                                                                                                                                                                                                                                                                                                         | **Done** (request shapes checked against each provider's docs and their live bad-key replies; real generation not yet run)                                                                                                                                     |
| **M2b** | Voice library across providers (saved voices with model, style and settings, also used as presets; browse, star, compare one sentence in several voices; samples cached); whole-project provider switch with gender/language-matched suggestions; Azure `<phoneme>` from lexicon IPA                                                                                                                                                                                   | **Done** (checked with fake providers; real Azure IPA not yet run)                                                                                                                                                                                             |
| **M3**  | QA: audio checks (empty, clipping, quiet, silences, long pauses, speaking rate against the project); hear takes back with speech-to-text (ElevenLabs Scribe, OpenAI) and flag text mismatches; review queue with waveform, word marks and keyboard; word timings from the transcript for providers without them                                                                                                                                                        | **Done** (speech-to-text checked with mocks only: no keys on the machine)                                                                                                                                                                                      |
| **M3b** | Crowd validation: publish a project to a volunteer page (Rawi Crowd, Cloudflare Worker + D1 + R2) where people who know the language vote on the text/translation and the audio, suggest fixes and record their own takes; pull results back (recordings become takes, text fixes applied on request)                                                                                                                                                                  | **Done** (checked against a local Worker; Google sign-in, Turnstile and a real deployment not yet run)                                                                                                                                                         |
| **M4a** | Studio: line kinds (speech, sound effect, music), cue times and sections; voice lab (design a voice from a description, clone with recorded consent); sound effects and music from prompts; translate-and-voice into a paired project; dubbing (recording/video → timed lines → translate → voice → timeline mix over the original → dubbed video); audiobooks (EPUB/Markdown/prose → paragraphs with chapters → M4B with chapter markers); recording takes in the app | **Done** (engine checked with fake providers and real ffmpeg; provider calls checked with mocks only)                                                                                                                                                          |
| **M4b** | Connect: local HTTP API (REST, OpenAI-compatible `/v1/audio/speech`, OpenAPI, MCP over Streamable HTTP) with a keychain token; one-click MCP setup for 20 clients (Claude Code/Desktop, Cursor, VS Code, Copilot, Windsurf/Devin, Codex, Gemini CLI, Zed, Cline, LM Studio, Goose, Continue, Junie, opencode, Kiro, Warp…); MCP runs on the app's own binary (no Node needed); signed webhooks                                                                         | **Done** (server and MCP-over-HTTP checked end to end in tests; client configs checked against each client's docs, 2026-12-10)                                                                                                                                 |
| **M2c** | Providers: any OpenAI-compatible endpoint (Kokoro-FastAPI, LocalAI, Speaches…), VoiceStudio (local), Deepgram Aura, Inworld TTS; voice design/clone/SFX/music on ElevenLabs, Cartesia, MiniMax, Fish                                                                                                                                                                                                                                                                   | **Done** (request shapes checked against docs on 2026-12-10; LMNT shut down, not included)                                                                                                                                                                     |
| **UI**  | Redesign: launchpad home with getting-started checklist, command palette (⌘K), shortcuts, light/dark/system theme, SVG icon set, grouped project tabs, Voice lab, Connect and Studio pages                                                                                                                                                                                                                                                                             | **Done**                                                                                                                                                                                                                                                       |
| **M4c** | Word splicing between takes; local models in a Python sidecar (Chatterbox Multilingual with Arabic and cloning, Kokoro); signed installers (Developer ID + notarization, Authenticode or Azure Trusted Signing, only when secrets are set) and auto-update from GitHub releases                                                                                                                                                                                        | **Done** (splicing checked with real audio in the app; sidecar checked with its test engine, the real models not run here; signing, notarization and a full update not yet run)                                                                                |
| **M5**  | Intel/universal macOS builds, a first signed and notarized release, an end-to-end update test, SILMA TTS as a second Arabic local engine, cloud tashkeel (M1c)                                                                                                                                                                                                                                                                                                         | **In progress**: Intel build in the release workflow (merged `latest-mac.yml`); update tested locally up to Squirrel.Mac refusing the ad-hoc signature; SILMA engine added but not yet run; M1c done. Waiting on signing accounts for the first signed release |
| **M6**  | Studio link and local audio: `api.json` discovery file; per-client limits (local engines exempt from character caps); sound effects, music, video-to-audio, speech-to-text and alignment from **Voxarium** (its M4) through the Voxarium provider; mouth-shape (viseme) timings and cue export for lip sync and video timelines; the Python sidecar retired in favour of Voxarium. Partner: the Mashhad video studio, which drives Rawi over MCP (see "Studio link")   | **Planned** (2026-12-17)                                                                                                                                                                                                                                       |
| **M7**  | Cost and versions: several lines in one request, cut back into one take per line; Gemini Flex (half price); requests, tokens and cost of every generation, monthly budget, Usage & cost page; version history of every edit with undo/redo, checkpoints and compare; find and replace; projects as one `.rawi` file (see "Cost and versions")                                                                                                                          | **Done** (2026-12-25), not yet tried against live providers                                                                                                                                                                                                    |
| **M8**  | Models on this computer: free speech-to-text for QA and dubbing (Arabic dialects and Quran included), sound effects and music from a prompt, sound suggestions for a script, search in the user's own sounds, noise removal, voice removal from a video, speakers told apart, voice conversion, wrong-voice and naturalness checks, best take, dialect hint, recitation check, search by meaning, watermark, several takes at once (see "Models on this computer")     | **Done** (2026-12-25), see the section for what was tried with real models                                                                                                                                                                                     |

## Quran rule

Quran text is never auto-diacritized. A **Quran span** marks words of a line as Quran: they are
spoken from the verified Uthmani text (Tanzil, through api.alquran.cloud, downloaded once and checked:
114 surahs, 6236 ayat) and are never sent to a tashkeel engine or edited word by word. Rawi finds
Quran written in ordinary spelling and suggests spans; the user confirms each one (a passage that
occurs in several ayat is flagged). Prefer a real reciter's audio (see the `quran-word-audio` skill)
over synthetic recitation.

## Tashkeel

Each line keeps its tashkeel word by word (aligned with the words of its text), the words that are
locked, its Quran spans, and the last result of each engine. An engine gets the words as JSON and
must return the same letters; a word whose letters changed is rejected. Results are kept to compare
and pick from; "apply" puts them into the unlocked words. Editing the tashkeel string elsewhere is
read back word by word; if its letters no longer match the text it stays as typed (free-form).
Changing a line's text drops its word choices and engine results.

Engines: rawi-ensemble runs locally (onnxruntime-node; the model is downloaded once from Hugging
Face, pinned to a revision and checked by SHA-256) and is the default; Claude and Gemini need keys.
The local model gives harakat, shadda, sukun, tanween and the dagger alef; hamza and madda stay as
written. When the verified Quran text is downloaded, Quran found in a line is left alone by every
engine even before it is marked as a span, and the run reports it.

## Tashkeel servers (M1c, checked 2026-12-10)

- No hosted Arabic diacritization API is alive, documented and usable commercially: Farasa's API hosts no
  longer resolve (and it was research-only), Zyla's listing is an anonymous resale with no data terms, Azure,
  Google and AWS have none, and Hugging Face's serverless inference serves no diacritization model.
- So two engines take a server address, kept in the keychain like a key (`url` or `url|token`, rotated the
  same way; Settings → Other services): `mishkal` (Mishkal, GPL, rule-based; `GET /ajaxGet?action=TashkeelText&lastmark=1`;
  self-hosted on `127.0.0.1:8080`, or the author's public server `tahadz.com/mishkal`, which has no
  published terms and logs the text) and `tashkeel-endpoint` (a Hugging Face Inference Endpoint or any
  server taking `{"inputs": [...]}` and returning `[{"generated_text"}]`; one line per request when a list is
  refused). Both cut lines at Quran spans, so those words are never sent, and match the answer back to the
  original words by their letters; a word whose letters changed is rejected, never guessed.

## Voice library and pronunciation

A saved voice is a name plus a full voicing (provider, model, voice, style, settings) with notes and
tags. Applying one copies it into the project default, a character or some lines, so editing the
library never changes a project silently. Samples are cached by voice and text and count as usage.

Switching a project's provider plans every place that names a voice elsewhere (default, characters,
line overrides), suggests a voice of the same gender in the project language when the voice lists can
be read, and drops the settings the new provider can't use (listed before applying). Takes are kept.

A lexicon entry has a replacement, IPA, or both. Providers with the `phonemes` capability (Azure)
say the word from the IPA (`<phoneme alphabet="ipa">`; Microsoft documents IPA for ar-EG and ar-SA,
checked 2026-12-07); the others use the replacement, or the word as written.

## QA (checked 2026-12-07)

Audio checks are local and free (ffmpeg decode, 20 ms frames, a speech threshold that follows the
take's own level). Speaking rate is letters per second against the project's median (needs 5 takes).
Hearing back is paid: ElevenLabs Scribe `scribe_v2` (word timings) or OpenAI `gpt-transcribe` /
`whisper-1` (word timings; shuts down 2027-02-26). The script is never sent as a prompt, so the
transcript is not biased toward it. Words are compared without marks, with alef/hamza/ta marbuta and
digits folded; under the score in Settings (default 85%) the take is flagged. A take already heard by
the same engine and model is not sent again. Over MCP, speech-to-text is limited in seconds per call.
Gemini audio was left out: its docs moved to a new API and the model names could not be confirmed.

## Crowd validation (Rawi Crowd)

Volunteers who know a language check what Rawi made, on a public page (the `sanabel-contribute` repo) that a team hosts on
its own site (e.g. under `/contribute/`). For each line they see the original text (from the source project:
the project it was translated from, same keys), the text in the target language and the audio. They vote up
or down on every version, including other volunteers' suggestions and recordings, and, once signed in with
Google and having accepted the contribution terms, suggest a better text or record the line themselves.
Voting needs no account (Turnstile once, then an anonymous cookie).

Score = up − down; the best version wins (the AI's on ties) and is verified at the project's threshold
(default 3). A line is verified when its text and audio are. Rawi publishes (only new audio is uploaded, as
64 kbps MP3) and pulls: winning recordings become takes (provider `crowd`), text fixes wait for "apply".
The page never edits a project. Contributors give the publisher a perpetual free licence (terms page) and can
delete their account and contributions. Hosting: Cloudflare Workers free plan ($0, stops at daily limits
instead of billing) or Workers Paid ($5/month). Setup: that repo's README.

To keep volunteers coming back: a down vote can say why (wrong meaning, spelling, mispronounced, robotic…),
signed-in volunteers discuss a line in comments, the home page filters projects by language, and everyone
(anonymous too) sees their stats, day streak and badges, plus a 10-line session goal. A monthly and all-time
leaderboard and a credits page per project list volunteers who chose a credit name. Rawi's Crowd tab shows why the
AI version was voted down and the comments for each line.

## MCP tools

`list_providers`, `list_models`, `list_voices`, `list_projects`, `create_project`, `update_project`,
`import_script`, `upsert_lines`, `get_lines`, `delete_lines`, `lexicon`, `estimate`, `generate`,
`list_takes`, `approve_take`, `splice_take`, `add_audio_take`, `import_audio_folder`, `export`, `assemble`, `usage`, `tashkeel`,
`list_tashkeel_engines`, `local_tashkeel_model`, `get_tashkeel`, `edit_tashkeel`, `quran_spans`, `voice_library`,
`voice_lab`, `switch_provider`, `check_takes`, `review_queue`, `translate_project`, `transcribe_media`, `speak`,
`crowd`, `history`, `find_replace`, `project_file`, `local_models`, `best_takes`, `improve_take`, `listen`, `find_lines`,
`sounds`; prompts `voice_app_strings`, `voice_game_dialogue`, `dub_video`, `narrate_book`, `sound_design`.

Guardrails: per-call and per-day character limits for MCP (Settings), projects can be hidden from
agents and the API, keys and the API token are never returned. Webhooks are not managed over MCP
(they send data elsewhere). Cloning needs `consent: true` and is only done when the user asks.

## Studio (M4a, checked 2026-12-10)

- **Line kinds**: `speech` (a voice), `sfx` and `music` (the text is the prompt). Sound lines use the
  project's generator for that kind (default ElevenLabs: `eleven_text_to_sound_v2`, `music_v1`), skip the
  lexicon, and are hashed with their kind so a changed kind is regenerated. Import: `[SFX] …`, `[Music] …`
  in text/Markdown, or a `type`/`kind` column.
- **Cues and sections**: SRT and WebVTT keep start/end times (and `<v Speaker>`); CSV may have
  `start`/`end` (timecode or ms) and `section`/`chapter`/`scene`; Markdown headings name the section.
- **Voice lab**: design (description → candidates → keep one), clone (files or microphone, WebM converted
  to WAV; consent checkbox and "confirmed by" kept in the library notes), try sounds and add them as lines.
  New voices are saved in the voice library.
- **Translate**: Claude (structured output, server-side refusal fallback) or Gemini; batches of 40 lines with
  speaker and notes; placeholders, names and Quran quotes kept; a paired project `<name> (<lang>)` with the
  same keys, cues and sections; `settings.translatedFrom` remembers the pairing.
- **Dub**: `transcribeToLines` extracts 16 kHz mono speech with ffmpeg, transcribes with word timings
  (Scribe / Whisper) and groups words into lines at pauses and sentence ends. Assemble `timeline` places
  each take at its cue, speeds it up to `maxTempo` (atempo, pitch kept) when longer than the cue, warns
  when it still does not fit, mixes it over the original at `bedGainDb`, and can mux the track back onto
  the video.
- **Audiobooks**: EPUB is read with a built-in zip reader (spine order, chapter titles from headings,
  DRM refused); prose is split by paragraph and at sentence ends under 1,200 characters. Assemble
  `sequence` adds gaps, a longer gap and a chapter per section, writes M4A/M4B chapters and a JSON.
- Assembly streams PCM to a scratch file on disk, so long books do not need memory.
- **Word splicing** (M4c, `splice.ts`): fix words of a take with the same words from another take of the
  line (Review → "Fix words from another take", MCP `splice_take`, `rawi splice`, `POST /v1/takes/{id}/splice`).
  Both takes need word timings (provider or speech-to-text). The donor words are found by the same word
  alignment as QA; each cut falls at the quietest 5 ms in the pause between words, aiming 30 ms outside
  the word so the take being fixed keeps its own pauses; the donor is matched in loudness (±6 dB) and
  both joins are equal-power crossfades (20 ms). The result is a new take with shifted word timings (so it
  can be spliced again); the originals stay.
- **Design and clone details**: designed candidates are kept on disk next to their preview with the
  provider's state (no secrets), so a candidate can be saved from another process (CLI) or after a
  restart. A clone can carry the transcript of its recording (Fish `texts` for a single file, VoiceStudio
  `ref_text`).

## Local models (M4c, Python sidecar, checked 2026-12-10)

- Rawi runs open TTS models on the user's computer in its own Python environment, managed from
  Settings → Local models or `rawi sidecar status|install <engine>|start|stop|remove|log`. It uses `uv` if
  present, else Python ≥ 3.10, and keeps everything in `<data>/sidecar` (venv, models as `HF_HOME`, cloned
  voices, log). The server (`packages/sidecar/rawi_sidecar.py`, standard library only) listens on
  127.0.0.1 with a random bearer token and a Host check, starts by itself when a line needs it, and stops
  with the app (or when its parent dies). It is the keyless provider `sidecar` ("Local models").
- Engines: **Chatterbox Multilingual** (Resemble AI, `chatterbox-tts` 0.1.7, MIT code and weights, 23
  languages including Arabic, zero-shot cloning from ~10 s, Perth watermark on all output, upstream
  archived since August 2026) and **Kokoro 82M** (hexgrad, `kokoro` 0.9.4, Apache-2.0; English, Spanish,
  French, Hindi, Italian, Portuguese voices; no Arabic, no cloning). A `dummy` engine (sine tones) serves
  tests. Left out because their weights are non-commercial: XTTS-v2 (CPML), MMS-TTS, F5-TTS, OmniVoice,
  OuteTTS 1B. **SILMA TTS** (M5, `silma-tts` 1.0.5, MIT code, Apache-2.0 weights, an F5-TTS model; Arabic +
  English, cloning from up to 8 s) is added as engine `silma`: installed without its NeMo number normaliser
  (pynini has wheels for Linux x86_64 only, the sidecar stubs the import), default voice SILMA's
  commercial-use reference voice. Installed once in a test folder (model loaded on Apple silicon); generation
  and cloning **not yet run**.
- Checked for real with the dummy engine (venv, start, synthesize, clone, delete); Chatterbox and Kokoro
  follow their documented APIs but have not been run here.

## Releases and updates (M4c, checked 2026-12-10)

- Packaging is `apps/desktop/electron-builder.ts` (not YAML, so signing follows the secrets that are set).
  macOS: Developer ID with hardened runtime, `build/entitlements.mac.plist` (JIT, native modules,
  microphone) and notarization (Apple API key or Apple ID) when `CSC_LINK`/`CSC_NAME` and the Apple
  credentials are set; otherwise ad-hoc. Windows: Authenticode from a `.pfx` (`WIN_CSC_LINK`) or Azure
  Trusted Signing. The Release workflow passes the secrets per OS and attaches `latest*.yml` and
  `*.blockmap` for the updater. Package with `pnpm exec electron-builder` (through `npx` the keyring module
  is left out).
- The app updates itself with electron-updater from the GitHub releases of `RAWI_RELEASE_REPO` (default
  `AhmadMansy/rawi-studio`): a check 20 s after start and at most once a day (can be turned off),
  background download, "Restart to update", prereleases only on the beta channel. Builds that cannot
  replace themselves (ad-hoc signed macOS, Linux tar.gz, an app run from a disk image) only point to the
  release page. See `docs/RELEASING.md`.

## Connect (M4b, checked 2026-12-10)

- **Local API** (`rawi serve`, or the app: Connect → Local API): 127.0.0.1 only, Host header checked (DNS
  rebinding), browsers refused unless their origin is allowed, a token from the keychain
  (`RAWI_API_TOKEN` overrides). REST over projects, lines, takes (upload audio), estimate, generate,
  check, review, export, assemble, translate, usage, webhooks; `/v1/audio/speech` is OpenAI-compatible
  (voice = library name or `provider:voiceId`, model `provider/model`); `/openapi.json`; `/mcp` is MCP
  over Streamable HTTP (stateless). API calls have their own per-call/per-day limits (`api.*`).
- **MCP clients** (`packages/core/src/mcp-clients.ts`): config file, format and docs link per client and
  OS; install edits only Rawi's entry (JSONC comments kept, Codex TOML table, Goose/Continue YAML) after
  a `.bak` copy, and refuses files it cannot parse. stdio runs the app binary with
  `ELECTRON_RUN_AS_NODE=1` and the bundled `out/main/mcp-server.js`; the CLI uses `node cli.ts mcp`.
- **Webhooks**: events `generation.completed`, `take.approved`, `export.completed`, `qa.completed`,
  `translation.completed`, `assemble.completed`, `voice.created`, `crowd.pulled`; JSON POST signed with
  `X-Rawi-Signature: sha256=HMAC(secret, "<timestamp>.<body>")`; retried 3 times on network errors, 5xx
  and 429; the last 200 deliveries are logged per hook.

## Provider notes (checked 2026-12-06)

Hume's TTS API was retired on 2026-11-13 and LMNT has shut down, so neither is included. Each adapter's header comment
records what was checked and when.

- **Gemini**: 3.8 Flash TTS / Flash-Lite TTS use the Interactions API; the 2.5/3.1 preview models use
  `generateContent`. The adapter tries the right shape and falls back to the other. 30 prebuilt
  voices; delivery set by a style prompt. Output 24 kHz mono PCM/WAV.
- **ElevenLabs**: `eleven_v4` (flagship), `eleven_v4_turbo`, `eleven_v3`, `eleven_multilingual_v2`,
  `eleven_flash_v2_5` support Arabic. We call `/with-timestamps` to get character timings and turn
  them into word timings. Models and voices are listed live from the API.

## Studio link (M6, planned 2026-12-17)

Mashhad is a separate desktop app (Tauri + Rust) that turns an idea into a finished animated video. It does images,
video, editing and rendering itself and leaves **all audio to Rawi**: it is Rawi's MCP client, and Rawi reaches
Voxarium for every local model. Mashhad never calls Voxarium directly. Rawi stays a separate process (Electron/Node
next to a Rust app, independent updates); both are AGPL-3.0 with a CLA held by the same maintainer, so code can move
between them if that ever helps.

```
Mashhad ──MCP / REST──► Rawi (cast, tashkeel, takes, QA, mix, cloud providers)
                          └──HTTP──► Voxarium (local voices, sound effects, music, speech-to-text, alignment)
```

1. **Discovery.** Write `<data>/api.json` (`%APPDATA%\RawiStudio\api.json` on Windows) the way Voxarium does:
   `{app, version, enabled, url, port, token, pid, mcp, launch:{command,args}, updatedAt}`, readable by the current
   user only, rewritten with `enabled:false` on exit. Starting the API stays a user choice (`api.enabled`), but
   Connect gets a "Let local apps find Rawi" switch that turns both on.
2. **Per-client limits.** Remote calls carry a client id (MCP `clientInfo.name`, or an `X-Rawi-Client` header).
   Settings keep limits per client (default = today's `mcp.*` / `api.*`). Lines voiced by a **local** provider
   (`needsKey: false`, `Provider.local`) cost nothing and skip the character caps; the project switch and the
   generation lock still apply. `guardRemote` gets the plan's providers to decide this.
3. **Local sound from Voxarium.** `providers/voxarium.ts` reads each model's `task` from `/v1/models` (Voxarium M4)
   and adds the capabilities it finds: `soundEffects` (`/v1/audio/sfx`), `music` (`/v1/audio/music`), and a new
   optional `videoToAudio(key, {video, prompt, durationMs})` for foley from a clip. Sound lines can then be made
   offline. ElevenLabs stays the cloud choice.
4. **Local speech-to-text and alignment.** A `voxarium` `SttEngine` (OpenAI-shaped `/v1/audio/transcriptions` with
   word timestamps) makes QA and dub transcription work offline. A new `align(audio, text, language)` step
   (`/v1/audio/align`, CTC forced alignment) gives exact word timings for takes from providers without them: better
   than a transcript, because the text is known.
5. **Mouth shapes.** `export` gets `visemes: true`: each take's manifest entry carries a mouth-shape track
   (Preston Blair set `A B C D E F G H X`, the set Rhubarb Lip Sync uses) built from word timings and letters
   (Arabic from the tashkeel text, English from a pronouncing dictionary), so a 2D rig can lip-sync without video
   AI. A pure function in core with unit tests.
6. **Cues for video timelines.** `export` also writes `cues.json` (key, section, character, kind, startMs, endMs,
   take duration, file) so Mashhad can place every line, effect and music bed on its own timeline. Studio line ids
   are used as Rawi line keys, so `import_script` stays idempotent across re-imports.
7. **One local engine.** The Python sidecar (`packages/sidecar`, Chatterbox + Kokoro + SILMA) is retired once
   Voxarium ships the same engines (it already has Chatterbox, Kokoro and SILMA): one release with a notice, then
   removal. `RAWI_SIDECAR_URL` keeps working for people who run their own server.
8. **Studio webhooks.** Mashhad registers a webhook (`generation.completed`, `export.completed`, `qa.completed`) on
   its own local API, so long voice jobs need no polling.
9. **Voice lab over REST** (done 2026-12-17). `GET /v1/voicelab/providers`, `POST /v1/voicelab/design` (paid; returns
   preview ids), `GET /v1/voicelab/previews/{id}/audio`, `POST /v1/voicelab/save`, `POST /v1/voicelab/clone` (refused
   without `consent: true`), the same rules as the MCP `voice_lab` tool, so Mashhad can design and clone cast voices.

Checks: unit tests for limits per client, viseme building and cue export; mocked-fetch tests for the new Voxarium
calls; one end-to-end run with a real Voxarium once its M4 lands.

## Cost and versions (M7, checked 2026-12-25)

**What Gemini charges for.** Gemini speech is billed by token (text in, audio out), not by request
([pricing](https://aistudio.google.com/docs/pricing)), so ten lines in one request cost about the same as ten requests.
Requests per day are limited though ([rate limits](https://aistudio.google.com/docs/rate-limits)), so sharing requests
makes the daily quota last longer. The way to pay less is the [Flex tier](https://aistudio.google.com/docs/flex-inference):
half price for the 3.8 speech models, 1–15 minutes, may be refused when full (Rawi then uses the normal tier).

- **Shared requests** (`batch.ts`): lines with the same voicing go in one request with a long pause between them, up to
  `batch.maxLines` / `batch.maxChars`. The audio is cut at the provider's word times, or at the pauses that best fit the
  length of each line. When the cut is not certain the lines are made one by one (that costs the shared request too), and
  after two such failures the voice stops sharing for the run. `batch.mode` `auto` does this only where requests are
  limited or priced; a price per request can be set for any provider. Takes have the same hash as single ones.
- **Cost** (`billing.ts`): each `usage` row keeps requests, lines, tokens, tier and estimated cost at list price.
  `budget.monthlyUsd` stops agents and the API; the app only warns.
- **History** (`history.ts`, SQL triggers in `db.ts`): every change to a line, a project's settings or its lexicon is
  recorded with who made it; one user action or tool call is one revision. Undo, redo, going back to a point and
  restoring one line are new revisions, so nothing is lost. Undoing an older revision leaves what was edited since and
  reports it. The agent switch is never changed by going back. The global lexicon is not versioned.
- **Project files** (`bundle.ts`): `.rawi` is a ZIP with `project.json` and the audio. No keys, no local folders. Opening
  one always makes a new project.

## Models on this computer (M8, checked 2026-12-25)

ONNX models that run inside Rawi on the processor (`models.ts`), free and offline. Each is downloaded when the user asks,
at a pinned revision, checked against its SHA-256, and can be removed. They are separate from the local voices of the
Python sidecar. M6 planned local sound effects and speech-to-text through Voxarium; Rawi now has its own, so that link is
optional.

| Model id                           | Model                                | For                                                   | Licence                       |
| ---------------------------------- | ------------------------------------ | ----------------------------------------------------- | ----------------------------- |
| `whisper-small`, `whisper-turbo`   | OpenAI Whisper                       | Hearing takes back, media → timed lines, word timings | MIT                           |
| `whisper-dialect`, `whisper-quran` | Whisper fine-tunes                   | Arabic dialects; recitation check (Tarteel)           | Apache-2.0                    |
| `vad`                              | Silero VAD                           | Where speech is; cutting shared requests              | MIT                           |
| `denoise`                          | DeepFilterNet3                       | Cleaning takes and clone samples                      | MIT                           |
| `separate`                         | HTDemucs                             | The background of a video without its voices          | MIT                           |
| `speaker`, `diarize`               | WeSpeaker, pyannote segmentation 3.0 | Wrong-voice flag; who speaks when                     | CC-BY-4.0, MIT                |
| `naturalness`                      | UTMOS22 strong                       | Best take                                             | MIT                           |
| `text-search`                      | multilingual-e5-small                | Lines by meaning, near duplicates                     | MIT                           |
| `sound-search`                     | CLAP                                 | The user's sounds by description                      | Apache-2.0                    |
| `watermark`                        | AudioSeal                            | Inaudible mark in exports                             | MIT                           |
| `sfx`, `sfx-lite`, `music`         | Stable Audio 3 Small                 | Sound effects and music                               | Stability AI Community, Gemma |

- **Terms**: Stable Audio is free below 1,000,000 US dollars of yearly revenue, asks commercial users to register, and says
  "Powered by Stability AI". Only a person can accept them (a click in the app or `--accept`), never an agent.
- **Sounds** (`providers/local-sounds.ts`, `sounds.ts`): the model reads English, so other prompts are translated once by the
  user's Claude or Gemini key. Loops are made by folding the end into the start. Suggestions are only proposals.
- **Recitation check**: compares what is heard with the verified text and lists words to listen to again. It cannot judge
  tajweed or vowels and is never a verdict. Naturalness is not measured for Quran: the model knows everyday speech only.
- **Voice conversion** (Chatterbox) and the **dialect hint** (HuBERT classifier) run in the Python sidecar. Copying the voice
  of a take needs `consent: true`.
- **Left out**: classifiers built on Meta MMS and Open-Unmix weights (non-commercial), and ACE-Step and MOSS-SoundEffect
  (they need a larger graphics card than we could test on).

**Tried with the real models** (Windows, 8-core processor, no graphics card used): every model above ran. Two speakers told
apart in a dialogue; a wrong voice flagged (likeness 0.22 against about 0.84 for the right one); four ayat by a known
reciter heard, with one false doubt at a final word; the watermark found after MP3; a voice removed from music; sounds and
music matched their descriptions best (measured with CLAP); a voice converted with the same words and length. A 4-second
sound takes about 25 s and 4 GB of memory. **Not tried**: suggestions and prompt translation with a live Claude or Gemini key
(tested with mocked answers), how often the dialect hint is right, long videos, macOS and Linux.
