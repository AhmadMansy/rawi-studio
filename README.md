# Rawi Studio · راوي ستوديو

Turn scripts into voice-over with any provider, keep every take, fix Arabic pronunciation, and
export straight into your app. Claude can drive it over MCP.

حوّل النصوص إلى تعليق صوتي بأي مزوّد، واحتفظ بكل تسجيل، واضبط نطق العربية، وصدّر الملفات مباشرة
إلى تطبيقك. ويستطيع Claude تشغيله عبر MCP.

Plan: [docs/PLAN.md](docs/PLAN.md) · الخطة: [docs/PLAN.ar.md](docs/PLAN.ar.md)

## Run

Needs Node 24+ and pnpm.

```powershell
pnpm install
pnpm dev                      # desktop app
pnpm rawi                     # CLI help
```

Add your keys in the app (Settings → Providers) or with the CLI (the key is read from stdin and saved
in the Windows Credential Manager). You can add several keys per provider: they are tried from top to
bottom, and when one runs out of quota, hits a rate limit or stops working, the next one is used
automatically. A key that hit a limit rests until the provider says it can be used again.

```powershell
pnpm rawi key add gemini --label "Personal"
pnpm rawi key add gemini --label "Family"
pnpm rawi key list
pnpm rawi key test gemini
```

Environment variables also work and come first: `GEMINI_API_KEY`, and `GEMINI_API_KEYS` with several
keys separated by commas (same for `ELEVENLABS_API_KEY[S]`).

يمكنك إضافة أكثر من مفتاح لكل مزوّد؛ إذا نفدت حصة مفتاح أو توقف عن العمل يُستخدم التالي تلقائيًا.

## Use from Claude (MCP)

```powershell
claude mcp add --scope user rawi-studio -- node "C:\Users\Ahmed\Documents\Projects\rawi-studio\packages\cli\src\cli.ts" mcp
```

Then ask Claude things like "import web/js/content.js strings into quran-train, generate the
missing ones and export". Generation over MCP is capped per call and per day (Settings).

## CLI

```
rawi projects | create <name> | import <project> <file> | import-audio <project> <dir>
rawi lines <project> [--status draft,failed]
rawi estimate <project> [--keys a,b] [--missing]
rawi generate <project> [--keys a,b] [--missing] [--force] [--approve]
rawi export <project> [--dir <folder>]
rawi voices <provider> [search] | usage | mcp
rawi key add <provider> [--label x] | key list | key test <provider> [id] | key remove <id>
```

## Develop

```powershell
pnpm typecheck; pnpm test; pnpm lint
```

Data (database + takes) lives in `%APPDATA%\RawiStudio`; set `RAWI_DATA_DIR` to use another folder.
QA screenshots: `RAWI_SHOT=out.png` (and optionally `RAWI_SHOT_JS=…`) captures the window and quits.
