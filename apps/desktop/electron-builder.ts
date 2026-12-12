/*
 * Packaging for the desktop app: `pnpm --filter @rawi/desktop dist` (after a build) or the Release workflow.
 * Each OS builds on its own machine, for that machine's architecture (native modules + ffmpeg-static).
 *
 * Signing is opt-in: it turns on when its secrets are in the environment (see docs/RELEASING.md). Without
 * them the build works as before: ad-hoc signed on macOS, unsigned on Windows.
 *   macOS    CSC_LINK + CSC_KEY_PASSWORD (Developer ID Application .p12) or CSC_NAME (a keychain identity);
 *            notarization with APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER, or APPLE_ID +
 *            APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID (read by electron-builder itself).
 *   Windows  WIN_CSC_LINK + WIN_CSC_KEY_PASSWORD (Authenticode .pfx, read by electron-builder itself), or
 *            Azure Trusted Signing: AZURE_TRUSTED_SIGNING_ENDPOINT / _ACCOUNT / _PROFILE + AZURE_PUBLISHER_NAME,
 *            with AZURE_TENANT_ID + AZURE_CLIENT_ID + AZURE_CLIENT_SECRET for the signing module.
 *
 * Auto-update: the GitHub publish config below makes electron-builder write latest*.yml + *.blockmap next to
 * the installers and app-update.yml into the app, which main/updater.ts reads. Uploading stays with the
 * Release workflow (`--publish never`).
 *
 * Options checked 2026-12-10 against electron-builder 26.18.0 as installed: its option docs (out/options/*.d.ts:
 * mac.notarize, win.azureSignOptions, publish) and the code that reads them (macPackager, MacTargetHelper,
 * windowsSignAzureManager, PublishManager). electron.build itself did not answer that day.
 */
import type { Configuration } from 'electron-builder';

/** The GitHub repo releases are published to and the app looks for updates in. Forks: RAWI_RELEASE_REPO=owner/repo. */
const RELEASE_REPO = process.env.RAWI_RELEASE_REPO?.trim() || 'AhmadMansy/rawi-studio';
const [owner = '', repo = ''] = RELEASE_REPO.split('/');

const has = (k: string) => Boolean(process.env[k]?.trim());
/** A Developer ID Application certificate: a .p12 (path, URL or base64) or an identity already in the keychain. */
const macCert = has('CSC_LINK') || has('CSC_NAME');
const macNotarize =
  (has('APPLE_API_KEY') && has('APPLE_API_KEY_ID') && has('APPLE_API_ISSUER')) ||
  (has('APPLE_ID') && has('APPLE_APP_SPECIFIC_PASSWORD') && has('APPLE_TEAM_ID')) ||
  has('APPLE_KEYCHAIN_PROFILE');
const azure = [
  'AZURE_TRUSTED_SIGNING_ENDPOINT',
  'AZURE_TRUSTED_SIGNING_ACCOUNT',
  'AZURE_TRUSTED_SIGNING_PROFILE',
].every(has);

const entitlements = 'build/entitlements.mac.plist';

/** What goes in the app: the build output and package.json (dependencies are added by electron-builder). */
const APP_FILES = ['out/**', 'package.json'];

const config: Configuration = {
  appId: 'io.github.ahmadmansy.rawistudio',
  productName: 'Rawi Studio',
  copyright: 'Copyright © Ahmed A. Mansy and Rawi Studio contributors. Licensed under AGPL-3.0-or-later.',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder macros, not a JS template
  artifactName: 'rawi-studio-${version}-${os}-${arch}.${ext}',
  directories: { output: 'release', buildResources: 'build' },
  // Platform `files` below repeat these: a platform list of only exclusions would mean "everything except".
  files: APP_FILES,
  // Native modules and the ffmpeg binary must live outside the asar archive to be loaded / executed.
  asarUnpack: ['**/*.node', '**/node_modules/ffmpeg-static/**', '**/node_modules/onnxruntime-node/bin/**'],
  // Local models: the Python sidecar script and its requirements, run by an outside Python (core/sidecar.ts).
  // The AGPL text ships with every build. The app icon is build/icon.png (buildResources).
  extraResources: [
    { from: '../../packages/sidecar', to: 'sidecar', filter: ['*.py', '*.txt'] },
    { from: '../../LICENSE', to: 'LICENSE.txt' },
  ],
  // updaterCacheDirName: where downloads wait (~/Library/Caches/<name>); the default comes from @rawi/desktop.
  publish: { provider: 'github', owner, repo, releaseType: 'draft', updaterCacheDirName: 'rawi-studio-updater' },

  win: {
    target: 'nsis',
    // onnxruntime-node ships binaries for every OS: keep only this one.
    files: [...APP_FILES, '!**/node_modules/onnxruntime-node/bin/napi-v*/{darwin,linux}/**'],
    ...(azure && {
      azureSignOptions: {
        endpoint: process.env.AZURE_TRUSTED_SIGNING_ENDPOINT ?? '',
        codeSigningAccountName: process.env.AZURE_TRUSTED_SIGNING_ACCOUNT ?? '',
        certificateProfileName: process.env.AZURE_TRUSTED_SIGNING_PROFILE ?? '',
        publisherName: process.env.AZURE_PUBLISHER_NAME ?? '',
      },
    }),
  },
  nsis: { oneClick: false, allowToChangeInstallationDirectory: true },

  mac: {
    target: ['dmg', 'zip'], // the zip is what the updater downloads
    category: 'public.app-category.productivity',
    files: [...APP_FILES, '!**/node_modules/onnxruntime-node/bin/napi-v*/{win32,linux}/**'],
    // No certificate: ad-hoc signature (required on Apple silicon); users open it with right-click > Open and
    // the app cannot update itself. With one: Developer ID from CSC_LINK / CSC_NAME, hardened runtime.
    ...(macCert ? {} : { identity: '-' }),
    hardenedRuntime: true,
    entitlements,
    entitlementsInherit: entitlements,
    notarize: macCert && macNotarize,
    extendInfo: {
      NSMicrophoneUsageDescription: 'Rawi Studio records voice takes and voice samples from your microphone.',
    },
  },

  linux: {
    target: ['AppImage', 'tar.gz'], // only the AppImage updates itself
    category: 'AudioVideo',
    // The default comes from the package name (@rawi/desktop), which is not a valid file name.
    executableName: 'rawi-studio',
    files: [...APP_FILES, '!**/node_modules/onnxruntime-node/bin/napi-v*/{darwin,win32}/**'],
  },
};

export default config;
