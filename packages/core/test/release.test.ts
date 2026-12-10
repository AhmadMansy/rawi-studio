import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs script, run by the release job
import { mergeFolder, mergeUpdateInfo } from '../../../scripts/merge-mac-update-info.mjs';

/* The release merges the Apple silicon and Intel latest-mac.yml into one file. */

const info = (arch: string, version = '0.2.0') => `version: ${version}
files:
  - url: rawi-studio-${version}-mac-${arch}.zip
    sha512: zip${arch}==
    size: 100
  - url: rawi-studio-${version}-mac-${arch}.dmg
    sha512: dmg${arch}==
    size: 120
path: rawi-studio-${version}-mac-${arch}.zip
sha512: zip${arch}==
releaseDate: '2026-12-10T10:00:00.000Z'
`;

describe('macOS update info merge', () => {
  it('lists the downloads of both builds once, keeping the first build as the default', () => {
    const out = mergeUpdateInfo([info('arm64'), info('x64'), info('x64')]) as string;
    expect(out.match(/- url: /g)).toHaveLength(4);
    expect(out).toContain('mac-x64.zip');
    expect(out.split('\n')[0]).toBe('version: 0.2.0');
    expect(out).toContain('path: rawi-studio-0.2.0-mac-arm64.zip');
    expect(out.endsWith("releaseDate: '2026-12-10T10:00:00.000Z'\n")).toBe(true);
  });

  it('refuses builds of different versions', () => {
    expect(() => mergeUpdateInfo([info('arm64'), info('x64', '0.2.1')])).toThrow(/different versions/);
  });

  it('merges per channel in a folder and removes the parts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-release-'));
    fs.writeFileSync(path.join(dir, 'latest-mac-x64.yml'), info('x64'));
    fs.writeFileSync(path.join(dir, 'latest-mac-arm64.yml'), info('arm64'));
    fs.writeFileSync(path.join(dir, 'beta-mac-arm64.yml'), info('arm64'));
    fs.writeFileSync(path.join(dir, 'latest.yml'), 'version: 0.2.0\n');
    mergeFolder(dir);
    expect(fs.readdirSync(dir).sort()).toEqual(['beta-mac.yml', 'latest-mac.yml', 'latest.yml']);
    const merged = fs.readFileSync(path.join(dir, 'latest-mac.yml'), 'utf8');
    expect(merged).toContain('path: rawi-studio-0.2.0-mac-arm64.zip');
    expect(merged.match(/- url: /g)).toHaveLength(4);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
