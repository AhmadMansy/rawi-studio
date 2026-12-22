import type { Api } from '../../main/index.ts';
import type { UpdateStatus } from '../../main/updater.ts';

type Fn = (...a: never[]) => unknown;
type Client = {
  [K in keyof Api]: Api[K] extends Fn ? (...a: Parameters<Api[K]>) => Promise<Awaited<ReturnType<Api[K]>>> : never;
};

declare global {
  interface Window {
    rawi: {
      call: (method: string, ...args: unknown[]) => Promise<unknown>;
      onProgress: (cb: (p: Progress) => void) => () => void;
      onUpdate: (cb: (s: UpdateStatus) => void) => () => void;
    };
  }
}

export type { UpdateStatus };

export interface Progress {
  jobId: string;
  done: number;
  total: number;
  last: { key: string; error?: string; cached?: boolean };
  /** The job was stopped before it finished: no more progress will come. */
  ended?: boolean;
}

/** Typed proxy over the main-process API: api.listProjects() → ipc 'rawi' 'listProjects'. */
export const api = new Proxy({} as Client, {
  get:
    (_t, method: string) =>
    (...args: unknown[]) =>
      window.rawi.call(method, ...args),
});

export type {
  AppSettings,
  ExportPresetId,
  ExportProfile,
  Line,
  LineStatus,
  ModelInfo,
  Project,
  ProjectSummary,
  QaFlag,
  Take,
  VoiceInfo,
  VoicePreset,
  Voicing,
  WordTiming,
} from '@rawi/core';
export { EXPORT_PRESETS } from '@rawi/core/types';

export const takeUrl = (id: string) => `rawi-audio://take/${encodeURIComponent(id)}`;
