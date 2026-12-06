import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Folder that holds the database and every generated take. Override with RAWI_DATA_DIR. */
export function dataDir(): string {
  const fromEnv = process.env.RAWI_DATA_DIR;
  const base =
    fromEnv ||
    (process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'RawiStudio')
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support', 'RawiStudio')
        : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'rawi-studio'));
  fs.mkdirSync(base, { recursive: true });
  return base;
}

export function takesDir(projectId: string): string {
  const dir = path.join(dataDir(), 'takes', projectId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
