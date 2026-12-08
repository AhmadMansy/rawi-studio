# Rawi Crowd

A public page where volunteers who know a language check what Rawi Studio made: is the translation right,
does the voice say it correctly? They vote up or down, see and vote on what others said, suggest a better
text, or record the line in their own voice. Rawi publishes projects to the page and reads the results back
(app: project → Crowd tab; CLI: `rawi crowd …`; MCP: `crowd`). The page never changes a project.

- One Cloudflare Worker: React Router 8 (SSR) + a small JSON API. D1 (SQLite) for data, R2 for audio.
- Voting needs no account: a one-time Cloudflare Turnstile check, then an anonymous cookie.
- Suggesting text or recording needs Google sign-in (Better Auth) and accepting the contribution terms.
- Arabic and English UI, RTL. No analytics or tracking.
- A down vote can say why (per kind: wrong meaning, spelling, mispronounced, robotic, …; ids in
  `CROWD_REASONS`). Signed-in volunteers can comment on a line. Rawi gets both with the results.
- Motivation: a language filter on the home page, a progress page (`/me`) with stats, day streak and badges
  (anonymous voters too, kept with their cookie), a 10-line session goal in the review flow, a monthly and
  all-time leaderboard (`/leaders`), and a credits page per project (`/p/<slug>/credits`). Only volunteers who
  chose a credit name are listed by name.
- The look follows sanabelapps.com (paper, ink, crimson; Fraunces, Instrument Sans, El Messiri, IBM Plex Sans
  Arabic). Another deployment can restyle it by overriding the tokens at the top of `app/app.css`.

Cost: Workers free plan ($0; if a daily limit is reached the page stops until the next day, it never bills)
or Workers Paid ($5/month, with D1 and R2 inside its included amounts for typical use). R2 has 10 GB free.

## How it decides

Each line has text candidates and audio candidates: the AI's version from Rawi plus every volunteer's.
A candidate's score is up votes minus down votes. The best one wins (the AI's on ties); it is **verified**
when its score reaches the project's "approvals needed" (default 3). A line is verified when its text and
audio both are, and **needs a fix** when the AI version was voted down that far and nothing better is
verified yet. Publishing a changed text or audio from Rawi replaces the AI version (votes start again);
a volunteer text that Rawi adopted keeps its votes.

Limits: anonymous voters 300 votes a day, signed-in 2,000; 150 suggestions or recordings a day; 50 comments a
day of up to 500 characters; recordings up to 45 s / 3 MB. Admins (ADMIN_EMAILS) can hide contributions and
comments and block accounts at `/admin`, and download CSV files (all projects or one) of the lines with their
results, all comments, and the volunteers with their counts (these two include emails; keep them private). Leaderboard points: a vote 1, a suggestion or recording 3, and 10 more
for each one that reached the approvals.
Volunteers can delete their account and everything they contributed at `/me`.

## Local development

```
cp .dev.vars.example .dev.vars        # PowerShell: Copy-Item .dev.vars.example .dev.vars
pnpm db:migrate:local
pnpm dev                              # http://localhost:5173 (set CROWD_BASE=/contribute/ to test a sub-path)
```

Without `TURNSTILE_SITE_KEY` the human check is a plain button (dev only), and without `GOOGLE_CLIENT_ID`
"Sign in" signs you in to a local test account ("Local tester"), so suggesting, recording and commenting can be
tried. Both shortcuts exist only in `pnpm dev`, never in a build. Point Rawi at it: `rawi crowd link <project> --server http://localhost:5173` and set
`RAWI_CROWD_TOKEN` to the `PUBLISH_TOKEN` in `.dev.vars`.

## Deploy your own

Commands run in `apps/crowd`. Keep your deployment's values in a copy of `wrangler.jsonc` named
`wrangler.<name>.jsonc` (ignored by git), so this repo stays free of any one deployment.

1. `pnpm exec wrangler login`
2. `pnpm exec wrangler d1 create rawi-crowd` and `pnpm exec wrangler r2 bucket create rawi-crowd-audio`.
3. Copy `wrangler.jsonc` to e.g. `wrangler.prod.jsonc`; put in the D1 `database_id` and the `vars`:
   `PUBLIC_URL` (site origin, e.g. `https://example.com`), `SITE_NAME`, `PUBLISHER_NAME` (who receives
   the licence to contributions), `PUBLISHER_URL`, `CONTACT_EMAIL`, `ADMIN_EMAILS`, `TURNSTILE_SITE_KEY`.
   If another Worker serves the page under a path (service binding), add `"workers_dev": false`.
4. Google sign-in: Google Cloud console → APIs & Services → Credentials → OAuth client ID (Web application).
   Authorized JavaScript origin: your `PUBLIC_URL`. Redirect URI: `<PUBLIC_URL><base>api/auth/callback/google`
   (e.g. `https://example.com/contribute/api/auth/callback/google`).
5. Turnstile: Cloudflare dashboard → Turnstile → add a widget for your hostname (Managed).
6. Secrets (each asks for the value): `pnpm exec wrangler secret put <NAME> -c wrangler.prod.jsonc` for
   `PUBLISH_TOKEN` (random, 24+ characters), `BETTER_AUTH_SECRET` (random, 32+), `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`, `TURNSTILE_SECRET`.
7. `pnpm exec wrangler d1 migrations apply DB --remote -c wrangler.prod.jsonc`
8. Build and deploy with your base path, e.g. in PowerShell:
   `$env:CROWD_CONFIG='wrangler.prod.jsonc'; $env:CROWD_BASE='/contribute/'; pnpm run deploy`
   (bash: `CROWD_CONFIG=wrangler.prod.jsonc CROWD_BASE=/contribute/ pnpm run deploy`).
9. In Rawi Studio: Settings → Other services → Rawi Crowd → add the `PUBLISH_TOKEN` (label it with the
   site's host if you use several pages). Then project → Crowd tab → address `<PUBLIC_URL><base>`.

Schema changes: edit `app/db/schema.ts`, run `pnpm db:generate`, then apply the migration (local / remote).

## Publisher API

Defined in `packages/core/src/crowd-protocol.ts` (shared with Rawi): `PUT /api/v1/projects/:slug`,
`PUT /api/v1/projects/:slug/items`, `PUT /api/v1/audio/:sha`, `GET /api/v1/projects/:slug/results`, with
`Authorization: Bearer <PUBLISH_TOKEN>`. Audio is public at `/media/…` (hidden recordings are not served).
