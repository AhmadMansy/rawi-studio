import type { AudioFormat } from './audio.ts';
import type { VoiceSettings, WordTiming } from './providers/types.ts';

/** Who speaks a line and how. Project default ← character (cast) ← per-line override. */
export interface Voicing {
  provider: string;
  model: string;
  voice: string;
  style?: string;
  settings?: VoiceSettings;
  /** Models to try, in order, when the main one hits its quota. */
  fallbackModels?: string[];
}

export interface ExportProfile {
  /** Target folder, e.g. <your app>/assets/audio/voice */
  dir?: string;
  /** {key} and {ext} are replaced. */
  pattern: string;
  format: AudioFormat;
  bitrateKbps?: number;
  sampleRate?: number;
  mono?: boolean;
  trimSilence?: boolean;
  loudnessLufs?: number;
  /** approved: only lines with an approved take. latest: approved, else newest take. */
  only: 'approved' | 'latest';
  /** Hide an inaudible number in every clip, so a copy can be recognised as yours (AudioSeal). */
  watermark?: boolean;
  manifest: 'none' | 'json' | 'js-global';
  manifestPath?: string;
  /** For js-global: window.<name> = [keys]. */
  manifestGlobal?: string;
}

export type ExportPresetId = 'web' | 'mobile' | 'unity' | 'godot' | 'master';

/** Starting points for common targets. Folder and manifest path stay with the project. */
export const EXPORT_PRESETS: Record<ExportPresetId, Partial<ExportProfile>> = {
  /** Web apps and PWAs: small MP3s plus a JS list of the clips. */
  web: {
    format: 'mp3',
    bitrateKbps: 64,
    sampleRate: 24000,
    mono: true,
    trimSilence: true,
    loudnessLufs: -16,
    manifest: 'js-global',
    manifestGlobal: 'VOICES',
  },
  /** Native and hybrid mobile apps (iOS, Android, Capacitor, Flutter, React Native). */
  mobile: {
    format: 'm4a',
    bitrateKbps: 64,
    sampleRate: 24000,
    mono: true,
    trimSilence: true,
    loudnessLufs: -16,
    manifest: 'json',
  },
  /** Unity re-encodes on import, so give it clean WAV and a JSON manifest. */
  unity: {
    format: 'wav',
    sampleRate: 44100,
    mono: true,
    trimSilence: true,
    loudnessLufs: -16,
    manifest: 'json',
  },
  /** Godot (and most engines) stream Ogg Vorbis. */
  godot: {
    format: 'ogg-vorbis',
    bitrateKbps: 96,
    sampleRate: 44100,
    mono: true,
    trimSilence: true,
    loudnessLufs: -16,
    manifest: 'json',
  },
  /** Lossless masters to archive or hand to an audio editor; untrimmed keeps word timings. */
  master: {
    format: 'wav',
    sampleRate: 48000,
    mono: true,
    trimSilence: false,
    loudnessLufs: -16,
    manifest: 'json',
  },
};

export interface ProjectSettings {
  /** Sidebar group (folder) name; empty or missing = ungrouped. */
  group?: string;
  voicing: Voicing;
  cast: Record<string, Partial<Voicing>>;
  export: ExportProfile;
  /** Default generator for sound-effect lines (kind 'sfx'). Model/voice may be empty. */
  sfx?: Partial<Voicing>;
  /** Default generator for music lines (kind 'music'). */
  music?: Partial<Voicing>;
  /** Where this project came from, when it was made by translating another one (same keys). */
  translatedFrom?: { projectId: string; language: string; engine: string; at: number };
  /** Assembling all clips into one file (dub track, audiobook, scene). */
  assemble?: AssembleProfile;
}

/**
 * sequence: clips one after another with a gap (audiobooks, playlists); a new section starts a chapter.
 * timeline: each clip at its cue time (dubbing over a video or a subtitle track).
 */
export interface AssembleProfile {
  mode: 'sequence' | 'timeline';
  /** sequence: silence between clips, and extra silence before a new section. */
  gapMs?: number;
  sectionGapMs?: number;
  /** timeline: speed a clip up (up to maxTempo) when it is longer than its cue. */
  fitToCue?: boolean;
  maxTempo?: number;
  /** timeline: an original audio/video file to mix under the voice, at this level (dB, e.g. -18). */
  bedFile?: string;
  bedGainDb?: number;
  format: AudioFormat;
  bitrateKbps?: number;
  sampleRate?: number;
  loudnessLufs?: number;
  /** sequence: write chapter markers (m4a/m4b) and a chapters JSON next to the file. */
  chapters?: boolean;
  /** Output file; default <export dir>/<project>.<ext>. */
  out?: string;
}

/** speech: spoken by a voice. sfx: a sound effect from the text as a prompt. music: music from the text. */
export type LineKind = 'speech' | 'sfx' | 'music';
export const LINE_KINDS: LineKind[] = ['speech', 'sfx', 'music'];

export interface Project {
  id: string;
  name: string;
  language: string;
  settings: ProjectSettings;
  mcpEnabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export type LineStatus = 'draft' | 'generated' | 'approved' | 'failed';

export interface Line {
  id: string;
  projectId: string;
  key: string;
  text: string;
  tashkeel: string | null;
  character: string | null;
  style: string | null;
  notes: string | null;
  voice: Partial<Voicing> | null;
  status: LineStatus;
  approvedTakeId: string | null;
  sort: number;
  updatedAt: number;
  kind: LineKind;
  /** Cue on a timeline (subtitles, dubbing), in ms. */
  startMs: number | null;
  endMs: number | null;
  /** Chapter, scene or screen the line belongs to. */
  section: string | null;
}

export interface Take {
  id: string;
  lineId: string;
  provider: string;
  model: string | null;
  voice: string | null;
  settings: Record<string, unknown>;
  textUsed: string;
  hash: string;
  file: string;
  mime: string;
  durationMs: number | null;
  chars: number;
  timings: WordTiming[] | null;
  source: string;
  createdAt: number;
  /** Audio checks, transcript and flags, once the take was checked (qa.ts). */
  qa: TakeQa | null;
}

export type QaFlag =
  | 'empty'
  | 'clipping'
  | 'quiet'
  | 'leadingSilence'
  | 'trailingSilence'
  | 'longPause'
  | 'tooFast'
  | 'tooSlow'
  | 'mismatch'
  /** Does not sound like the character's other takes. */
  | 'otherVoice'
  /** Words of a Quran passage to listen to again. */
  | 'recitation';

export interface TakeQa {
  checkedAt: number;
  audio?: {
    durationMs: number;
    /** Highest sample, dBFS (0 = full scale). */
    peakDb: number;
    /** Loudness of the speech parts, dBFS RMS. */
    speechDb: number;
    clippedSamples: number;
    leadMs: number;
    tailMs: number;
    longestPauseMs: number;
    speechMs: number;
    /** Letters per second of speech (marks and spaces not counted). */
    lettersPerSecond: number;
  };
  stt?: {
    engine: string;
    model: string;
    text: string;
    /** Share of the script's words heard (0–1). */
    score: number;
    /** Indexes of script words not heard, or heard differently. */
    missing: number[];
    /** Heard but not in the script. */
    extra: string[];
    checkedAt: number;
  };
  /** How natural it sounds, 1–5 (a model's guess; compare takes of one line, not projects). */
  natural?: number;
  /** Likeness (0–1) to the same character's takes on other lines. */
  voiceLikeness?: number;
  recitation?: {
    heard: string;
    doubts: { index: number; word: string; heard: string | null; ref: string }[];
    words: number;
    checkedAt: number;
  };
  /** Where take.timings came from when the provider gave none. */
  timingsFrom?: string;
  flags: QaFlag[];
}

/** Who asked: the app, Claude/agents over MCP, the command line, or the local HTTP API. */
export type Source = 'ui' | 'mcp' | 'cli' | 'api';
