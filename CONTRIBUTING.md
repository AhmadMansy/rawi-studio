# Contributing to Rawi Studio

Thanks for helping. Rawi Studio is a voice-over studio for apps, games, videos and audiobooks, and it
stays open source under the **AGPL-3.0-or-later**.

## Before your first pull request

1. **Sign the CLA.** The CLA bot comments on your first pull request. See [`CLA.md`](CLA.md)
   for what it says and why: it keeps the code open source and lets the maintainer license it
   in other ways later (for example a commercial license). You keep your copyright. You sign once
   per version of the CLA. If your employer may own what you write, your employer must sign the
   [corporate CLA](CCLA.md) first. Do not contribute voice recordings, datasets or model weights
   without the written consent described in section 3.5 of the CLA.
2. **Read the [Code of Conduct](CODE_OF_CONDUCT.md).**
3. For anything bigger than a small fix, open an issue first so we can agree on the approach.

## Setting up

You need Node.js 24 or newer and pnpm.

```sh
git clone https://github.com/AhmadMansy/rawi-studio.git
cd rawi-studio
pnpm install
pnpm dev            # desktop app
pnpm rawi           # CLI help
```

Before you open a pull request:

```sh
pnpm typecheck && pnpm test && pnpm lint
```

Use a throwaway data folder and in-memory keys while testing: `RAWI_DATA_DIR=<tmp> RAWI_KEYSTORE=memory`.
[`CLAUDE.md`](CLAUDE.md) describes the layout and the rules for adding a provider, a tashkeel engine, a
speech-to-text engine, an MCP client or a local model.

## Rules that matter most

- Never log or return API keys. Keys live only in the system keychain.
- Generation requested over MCP or the local API goes through the engine's limits; keep it that way for
  any new paid tool.
- Never auto-diacritize Quran text. Quran spans come only from the verified Uthmani text.
- Voice cloning always requires the speaker's consent.
- Every UI string in both Arabic and English; logical CSS properties only (RTL).
- Verify provider model IDs and request shapes against the provider's current docs, and note the date.

## Commit and PR conventions

- Commit messages: `type: short summary` (`feat`, `fix`, `docs`, `chore`, `ci`, `refactor`, `test`).
- One logical change per pull request. Include screenshots for UI changes.

## Licensing of contributions

By contributing you agree your work is licensed under the AGPL-3.0-or-later and, through the CLA,
that the maintainer may also license it under other terms. Third-party code you add must be
compatible with the AGPL-3.0; name it and its license in the pull request.
