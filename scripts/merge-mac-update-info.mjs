#!/usr/bin/env node
/*
 * Release: macOS is built twice (Apple silicon on macos-latest, Intel on macos-15-intel), and each build
 * writes its own latest-mac.yml (beta-mac.yml for prereleases). Installed apps read one file and pick the
 * right download by architecture (electron-updater's MacUpdater keeps "arm64" files for Apple silicon and
 * drops them on Intel), so the two files are merged into one listing every download.
 *
 * Usage: node scripts/merge-mac-update-info.mjs <dir>
 *   merges <dir>/<channel>-mac-<arch>.yml into <dir>/<channel>-mac.yml and removes the parts.
 * The files are electron-builder's simple YAML (version, files list, path, sha512, releaseDate): they are
 * merged by lines, so no YAML library is needed in the release job.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Split an update-info file into the lines before `files:`, each file entry, and the lines after. */
function parse(text) {
  const lines = text.replace(/\r\n/g, '\n').trimEnd().split('\n');
  const start = lines.indexOf('files:');
  if (start < 0) throw new Error('No "files:" list in update info');
  let end = start + 1;
  const items = [];
  while (end < lines.length && /^\s/.test(lines[end])) {
    if (/^ {2}- /.test(lines[end])) items.push([]);
    items.at(-1)?.push(lines[end]);
    end++;
  }
  return { head: lines.slice(0, start), items, tail: lines.slice(end) };
}

const urlOf = (item) => item[0].replace(/^ {2}- url: /, '').trim();

/** One update-info text listing every file of the given texts; head and tail come from the first. */
export function mergeUpdateInfo(texts) {
  if (!texts.length) throw new Error('Nothing to merge');
  const parts = texts.map(parse);
  const versions = new Set(parts.map((p) => p.head.find((l) => l.startsWith('version:'))));
  if (versions.size > 1) throw new Error(`Builds of different versions: ${[...versions].join(', ')}`);
  const seen = new Set();
  const items = [];
  for (const p of parts)
    for (const it of p.items)
      if (!seen.has(urlOf(it))) {
        seen.add(urlOf(it));
        items.push(it);
      }
  const [first] = parts;
  return `${[...first.head, 'files:', ...items.flat(), ...first.tail].join('\n')}\n`;
}

/** Merge <channel>-mac-<arch>.yml files in a folder; returns the files written. */
export function mergeFolder(dir) {
  const groups = new Map();
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(/^([\w-]+?)-mac-(arm64|x64|universal)\.yml$/);
    if (m) groups.set(m[1], [...(groups.get(m[1]) ?? []), f]);
  }
  const written = [];
  for (const [channel, files] of groups) {
    // Apple silicon first, so the legacy top-level path/sha512 point at the arm64 zip.
    files.sort((a, b) => Number(!a.includes('-arm64')) - Number(!b.includes('-arm64')));
    const out = path.join(dir, `${channel}-mac.yml`);
    fs.writeFileSync(out, mergeUpdateInfo(files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))));
    for (const f of files) fs.rmSync(path.join(dir, f));
    written.push(out);
  }
  return written;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const dir = process.argv[2];
  if (!dir) throw new Error('Usage: merge-mac-update-info.mjs <dir>');
  for (const f of mergeFolder(dir)) console.log(`merged ${f}`);
}
