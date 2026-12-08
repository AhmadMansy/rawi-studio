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

| #       | Scope                                                                                                                                                                                                                                                                                                           | Status                                                                                                                     |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **M0**  | Monorepo, core, SQLite, keychain, Gemini + ElevenLabs, import (text, CSV/TSV, JSON/i18n, YAML, SRT, Markdown), takes, approve, cache, quota fallback chain, lexicon, export + manifests, MCP (18 tools, now 28), CLI, bilingual desktop UI, several keys per provider with automatic failover                   | **Done** (live provider calls not yet run: no keys on the machine)                                                         |
| **M1a** | Tashkeel with LLMs (Claude, Gemini), each result kept per line, side-by-side comparison, per-word picker, word locks; Quran spans from the verified Uthmani text (Tanzil) with detection of Quran in ordinary spelling                                                                                          | **Done** (engine calls checked with mocks only: no keys on the machine)                                                    |
| **M1b** | Local tashkeel: rawi-ensemble (Apache-2.0, 5 MB int8 ONNX, pinned and checksum-checked) on onnxruntime-node, free and offline; every engine leaves Quran it detects alone even when unmarked                                                                                                                    | **Done**                                                                                                                   |
| **M1c** | Cloud tashkeel APIs, behind the same engine interface                                                                                                                                                                                                                                                           | Later                                                                                                                      |
| **M2a** | Providers: Azure Speech, Google Cloud TTS, OpenAI, Amazon Polly, Cartesia, Fish Audio, MiniMax, Voxarium (local); export presets for web, mobile, Unity, Godot                                                                                                                                                  | **Done** (request shapes checked against each provider's docs and their live bad-key replies; real generation not yet run) |
| **M2b** | Voice library across providers (saved voices with model, style and settings, also used as presets; browse, star, compare one sentence in several voices; samples cached); whole-project provider switch with gender/language-matched suggestions; Azure `<phoneme>` from lexicon IPA                            | **Done** (checked with fake providers; real Azure IPA not yet run)                                                         |
| **M3**  | QA: audio checks (empty, clipping, quiet, silences, long pauses, speaking rate against the project); hear takes back with speech-to-text (ElevenLabs Scribe, OpenAI) and flag text mismatches; review queue with waveform, word marks and keyboard; word timings from the transcript for providers without them | **Done** (speech-to-text checked with mocks only: no keys on the machine)                                                  |
| **M3b** | Crowd validation: publish a project to a volunteer page (Rawi Crowd, Cloudflare Worker + D1 + R2) where people who know the language vote on the text/translation and the audio, suggest fixes and record their own takes; pull results back (recordings become takes, text fixes applied on request)           | **Done** (checked against a local Worker; Google sign-in, Turnstile and a real deployment not yet run)                     |
| **M4**  | Sound effects, music, voice design and cloning, translate-and-voice (AR↔EN), word splicing between takes, Python sidecar models, packaging (installer, auto-update)                                                                                                                                             |                                                                                                                            |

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

Volunteers who know a language check what Rawi made, on a public page (`apps/crowd`) that a team hosts on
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
instead of billing) or Workers Paid ($5/month). Setup: `apps/crowd/README.md`.

To keep volunteers coming back: a down vote can say why (wrong meaning, spelling, mispronounced, robotic…),
signed-in volunteers discuss a line in comments, the home page filters projects by language, and everyone
(anonymous too) sees their stats, day streak and badges, plus a 10-line session goal. A monthly and all-time
leaderboard and a credits page per project list volunteers who chose a credit name. Rawi's Crowd tab shows why the
AI version was voted down and the comments for each line.

## MCP tools

`list_providers`, `list_models`, `list_voices`, `list_projects`, `create_project`, `update_project`,
`import_script`, `upsert_lines`, `get_lines`, `delete_lines`, `lexicon`, `estimate`, `generate`,
`list_takes`, `approve_take`, `import_audio_folder`, `export`, `usage`, `tashkeel`,
`list_tashkeel_engines`, `local_tashkeel_model`, `get_tashkeel`, `edit_tashkeel`, `quran_spans`, `voice_library`,
`switch_provider`, `check_takes`, `review_queue`, `crowd`; prompt `voice_app_strings`.

Guardrails: per-call and per-day character limits for MCP (Settings), projects can be hidden from
MCP, keys are never returned.

## Provider notes (checked 2026-12-06)

Hume's TTS API was retired on 2026-11-13, so it is not included. Each adapter's header comment
records what was checked and when.

- **Gemini**: 3.8 Flash TTS / Flash-Lite TTS use the Interactions API; the 2.5/3.1 preview models use
  `generateContent`. The adapter tries the right shape and falls back to the other. 30 prebuilt
  voices; delivery set by a style prompt. Output 24 kHz mono PCM/WAV.
- **ElevenLabs**: `eleven_v4` (flagship), `eleven_v4_turbo`, `eleven_v3`, `eleven_multilingual_v2`,
  `eleven_flash_v2_5` support Arabic. We call `/with-timestamps` to get character timings and turn
  them into word timings. Models and voices are listed live from the API.
