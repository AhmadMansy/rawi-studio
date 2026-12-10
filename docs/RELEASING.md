# Releasing Rawi Studio

How to cut a release of the desktop app, sign it, and how installed apps find and install updates.
Checked on 2026-12-10 against electron-builder 26.18.0 and electron-updater 6.8.11 (the versions in the lockfile).

## Files involved

| File                                        | What it does                                                                                                                                                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/electron-builder.ts`          | Packaging config (replaces the old `electron-builder.yml`). Turns signing on when its secrets are in the environment, and holds the release repo (`AhmadMansy/rawi-studio`, or `RAWI_RELEASE_REPO=owner/repo`). |
| `apps/desktop/build/entitlements.mac.plist` | Hardened-runtime entitlements for macOS (V8 JIT, native modules, microphone).                                                                                                                                   |
| `.github/workflows/release.yml`             | Tag `v*` → builds on Linux, Windows and macOS → draft GitHub release with the installers, the updater files and `SHA256SUMS.txt`.                                                                               |
| `apps/desktop/src/main/updater.ts`          | Checks, downloads and installs updates (electron-updater). The renderer part is in `renderer/src/Updates.tsx` (Settings → Updates and a notice in the sidebar).                                                 |

## Cut a release

1. Make sure `main` is green (`pnpm typecheck`, `pnpm test`, `pnpm lint`).
2. Tag and push. The version comes from the tag, not from `package.json`:

   ```
   git tag v0.2.0 && git push origin v0.2.0          # stable
   git tag v0.3.0-beta.1 && git push origin v0.3.0-beta.1   # beta (prerelease)
   ```

   A tag with a dash becomes a GitHub _prerelease_. Only apps with **Settings → Updates → Beta versions** on
   are offered it.
3. Wait for the **Release** workflow. It creates a **draft** release with:
   - installers: `rawi-studio-<v>-win-x64.exe`, `rawi-studio-<v>-mac-arm64.dmg` / `.zip` (Apple silicon), `rawi-studio-<v>-mac-x64.dmg` / `.zip` (Intel), `rawi-studio-<v>-linux-<arch>.AppImage` / `.tar.gz`;
   - updater files: `latest.yml` (Windows), `latest-mac.yml`, `latest-linux.yml` (for a beta tag: `beta*.yml`), and the `*.blockmap` files;
   - `SHA256SUMS.txt`.
4. Check the draft (download one installer per OS, open it), write notes, then **Publish**. Installed apps only see
   a release once it is published: drafts are not in the releases feed.

Do not delete or rename the `.yml` / `.blockmap` assets: installed apps read them.

A manual run of the workflow (**Run workflow**) builds everything as workflow artifacts only, with a
`<version>-dev.<run>` version, and creates no release.

## Signing (optional, per OS)

Without any of the secrets below the workflow still works and builds what it built before: ad-hoc signed on
macOS (users open it with right-click → Open), unsigned on Windows (SmartScreen warns). Set them under
**Settings → Secrets and variables → Actions** of the repository.

### macOS: Developer ID + notarization

You need an Apple Developer account and a **Developer ID Application** certificate.

| Secret                 | Value                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `MAC_CSC_LINK`         | The certificate and its private key exported from Keychain Access as `.p12`, base64: `base64 -i DeveloperID.p12 \| pbcopy` |
| `MAC_CSC_KEY_PASSWORD` | The password of that `.p12`                                                                                                |

Notarization, one of the two (an App Store Connect API key is what electron-builder recommends):

| Secret             | Value                                                                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APPLE_API_KEY_P8` | The contents of `AuthKey_XXXXXXXXXX.p8` (App Store Connect → Users and Access → Integrations → Keys, role Developer). The workflow writes it to a file and sets `APPLE_API_KEY` to its path. |
| `APPLE_API_KEY_ID` | The key ID (10 characters)                                                                                                                                                                   |
| `APPLE_API_ISSUER` | The issuer ID (a UUID, top of the Keys page)                                                                                                                                                 |

or

| Secret                        | Value                                           |
| ----------------------------- | ----------------------------------------------- |
| `APPLE_ID`                    | Your Apple ID e-mail                            |
| `APPLE_APP_SPECIFIC_PASSWORD` | An app-specific password from account.apple.com |
| `APPLE_TEAM_ID`               | Your 10-character team ID                       |

When `MAC_CSC_LINK` is set, the workflow lets electron-builder find the identity
(`CSC_IDENTITY_AUTO_DISCOVERY=true`), signs with the hardened runtime and the entitlements file, and notarizes when
one set of notarization secrets is complete (a half-filled set fails the build on purpose). Without it the build is
ad-hoc signed and notarization is skipped.

Locally: `CSC_NAME="Your Name (TEAMID)"` (an identity in your keychain, without the `Developer ID Application:`
prefix) or `CSC_LINK` + `CSC_KEY_PASSWORD`, plus the notarization variables (`APPLE_API_KEY` is the _path_ to the
`.p8` file), then `pnpm --filter @rawi/desktop dist`.

### Windows: Authenticode

Either a certificate file:

| Secret                 | Value                                                                  |
| ---------------------- | ---------------------------------------------------------------------- |
| `WIN_CSC_LINK`         | The code-signing certificate as `.pfx`, base64 (`base64 -w0 cert.pfx`) |
| `WIN_CSC_KEY_PASSWORD` | Its password                                                           |

New OV/EV code-signing certificates are usually issued on a hardware token or cloud HSM and cannot be exported as a
`.pfx`; then use Azure Trusted Signing:

| Kind     | Name                                                        | Value                                                                                            |
| -------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Variable | `AZURE_TRUSTED_SIGNING_ENDPOINT`                            | The account's endpoint, e.g. `https://eus.codesigning.azure.net/`                                |
| Variable | `AZURE_TRUSTED_SIGNING_ACCOUNT`                             | The signing account name                                                                         |
| Variable | `AZURE_TRUSTED_SIGNING_PROFILE`                             | The certificate profile name                                                                     |
| Variable | `AZURE_PUBLISHER_NAME`                                      | The publisher name exactly as in the certificate (its CN); the updater checks updates against it |
| Secret   | `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | An Entra ID app registration that has the signer role on the certificate profile                 |

When the three `AZURE_TRUSTED_SIGNING_*` variables are set, `electron-builder.ts` adds `win.azureSignOptions`
(Azure then wins over `WIN_CSC_LINK`); electron-builder installs the `TrustedSigning` PowerShell module on the runner
and signs with it. A signed Windows build also writes the publisher name into the app, and the updater refuses an
update signed by someone else.

## How auto-update works

- `electron-builder.ts` has a GitHub `publish` entry. Because of it, every build writes `app-update.yml` (owner,
  repo) into the app's resources, and `latest*.yml` + `*.blockmap` next to the installers. The workflow still
  builds with `--publish never` and uploads the files itself.
- At start (after 20 s, then every few hours while the app is open) the app checks **at most once a day**, unless
  **Settings → Updates → Check for updates automatically** is off. **Check now** checks at once.
- electron-updater reads the releases feed of the repo in `app-update.yml`, takes the newest published release
  (prereleases only with **Beta versions** on), downloads `latest*.yml` from it and compares versions.
- With automatic checks on, a new version downloads in the background (progress in Settings). When it is ready, a
  notice appears in the sidebar: **Restart to update** quits, installs and starts the new version. If the user just
  quits, it installs on quit.
- The settings live in the app settings (`updates: { auto, channel, lastCheck }`, `packages/core/src/engine.ts`).

Where an app cannot update itself, it still checks (GitHub releases API) and offers **Open the release page**:

| Case                                                                        | Why                                                                                 |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| macOS build without a Developer ID signature (ad-hoc)                       | Squirrel.Mac only installs updates into a signed app. Detected with `codesign -dv`. |
| macOS app run from the disk image or a translocated folder                  | It cannot replace itself; move it to Applications.                                  |
| Linux `.tar.gz`                                                             | Only the AppImage updates itself.                                                   |
| Development (`pnpm dev`) or a build without `app-update.yml` (e.g. `--dir`) | Updates are off.                                                                    |

Notes:

- macOS is built twice: Apple silicon on `macos-latest`, Intel on `macos-15-intel` (GitHub offers it until fall
  2027). Each build names its update info `latest-mac-<arch>.yml`, and the release job merges them into one
  `latest-mac.yml` (`scripts/merge-mac-update-info.mjs`); the updater picks the arm64 zip on Apple silicon and
  the other on Intel. On Intel Macs the offline tashkeel engine is unavailable (onnxruntime-node 1.31 has no
  macOS Intel build); the other engines work.
- Unsigned Windows builds update fine; SmartScreen may warn on the first install only.
- Releases must be public: the app reads them without a token.

## Test an update locally

### Without GitHub (any OS)

`RAWI_UPDATE_URL` points a packaged app at a folder served over HTTP instead of GitHub releases, and turns on
the automatic mode whatever the signature (testing only):

```
cd apps/desktop && pnpm exec electron-vite build
pnpm exec electron-builder --mac zip --publish never -c.extraMetadata.version=0.0.1 -c.directories.output=/tmp/upd-old
pnpm exec electron-builder --mac zip --publish never -c.extraMetadata.version=0.0.2 -c.directories.output=/tmp/upd-new
python3 -m http.server 18765 --bind 127.0.0.1 --directory /tmp/upd-new &
RAWI_UPDATE_URL=http://127.0.0.1:18765/ RAWI_DATA_DIR=/tmp/upd-data "/tmp/upd-old/mac-arm64/Rawi Studio.app/Contents/MacOS/Rawi Studio"
```

(Windows: `--win nsis`, run the installed old version; Linux: `--linux AppImage`, run the old AppImage.) Then
Settings → Updates → **Check now**. Checked on macOS 2026-12-10 with an ad-hoc build: 0.0.1 found 0.0.2, downloaded
it from the feed and handed it to Squirrel.Mac, which refused it ("code failed to satisfy specified code
requirement(s)"), as expected without a Developer ID. With a signed build the same run ends in **Restart to update**.
Afterwards delete `~/Library/Caches/rawi-studio-updater` (or `%LOCALAPPDATA%\rawi-studio-updater`).

### With a test GitHub repo

You need a **public** GitHub repo to stand in for the real one (e.g. `you/rawi-update-test`), and two versions.

1. Build the "old" version pointing at the test repo, for your OS:

   ```
   cd apps/desktop
   pnpm exec electron-vite build
   RAWI_RELEASE_REPO=you/rawi-update-test pnpm exec electron-builder --publish never -c.extraMetadata.version=0.0.1
   ```

   On macOS add `--mac zip dmg` (the `dir` target writes no `app-update.yml`). Install it (Windows: run the `.exe`;
   macOS: copy the app to Applications; Linux: the AppImage).
2. Build the "new" version the same way with `-c.extraMetadata.version=0.0.2`.
3. In the test repo create release `v0.0.2`, attach the new installer, its `.blockmap` and the `latest*.yml` from
   `apps/desktop/release/`, and publish it.
4. Start the old app → Settings → Updates → **Check now**. Expected:
   - Windows, Linux AppImage, signed macOS: download with progress, then **Restart to update** → the app comes
     back as 0.0.2.
   - Ad-hoc macOS or Linux tar.gz: "Version 0.0.2 is available" and **Open the release page**.
5. For a beta: publish `v0.0.3-beta.1` as a prerelease (with its `beta*.yml`); it is offered only after turning on
   **Beta versions**.

Use `RAWI_DATA_DIR=<tmp>` to keep the test app's settings away from your real ones. Delete the test repo afterwards.
