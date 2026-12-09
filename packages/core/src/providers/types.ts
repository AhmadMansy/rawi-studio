import type { LocalApp } from './local-app.ts';

export type Capability =
  | 'tts'
  | 'voices'
  | 'styleInstructions'
  | 'voiceSettings'
  | 'wordTimestamps'
  | 'seed'
  | 'usage'
  | 'multiSpeaker'
  /** Speaking-rate multiplier (settings.speed). */
  | 'speed'
  /** Language hint (settings.languageCode). */
  | 'languageCode'
  /** A named emotion or speaking style from Provider.emotions (settings.emotion). */
  | 'emotion'
  /** Exact pronunciations (IPA) for lexicon words (SynthRequest.phonemes). */
  | 'phonemes';

export interface ModelInfo {
  id: string;
  label: string;
  languages?: string[];
  maxChars?: number;
  note?: string;
}

export interface VoiceInfo {
  id: string;
  name: string;
  description?: string;
  gender?: string;
  accent?: string;
  language?: string;
  previewUrl?: string;
  category?: string;
}

/** Provider-independent delivery settings. Each adapter maps what it supports. */
export interface VoiceSettings {
  speed?: number;
  stability?: number;
  similarity?: number;
  styleExaggeration?: number;
  speakerBoost?: boolean;
  seed?: number;
  languageCode?: string;
  emotion?: string;
}

export interface SynthRequest {
  text: string;
  model: string;
  voice: string;
  /** Natural-language delivery direction ("warmly, for young children"). */
  style?: string;
  settings?: VoiceSettings;
  /** Words to say exactly as written in IPA. Only for providers with the 'phonemes' capability. */
  phonemes?: Phoneme[];
}

export interface Phoneme {
  word: string;
  /** IPA, e.g. "raːwiː". */
  ipa: string;
}

export interface WordTiming {
  word: string;
  start: number;
  end: number;
}

export interface SynthResult {
  audio: Buffer;
  mime: string;
  ext: string;
  model: string;
  timings?: WordTiming[];
  chars: number;
}

export interface UsageInfo {
  used: number;
  limit: number;
  unit: 'characters' | 'credits';
  resetsAt?: number;
  tier?: string;
}

export interface Provider {
  id: string;
  label: string;
  capabilities: Capability[];
  defaultModel: string;
  defaultVoice: string;
  /** False for local engines that need no API key. */
  needsKey?: boolean;
  /** How the key is written when it has several parts, e.g. "region:key". */
  keyFormat?: string;
  /** Environment variable for the key (a plural …S variable may hold several). */
  envVar?: string;
  /** Where to create a key. */
  keyUrl?: string;
  /** Names accepted by settings.emotion. */
  emotions?: string[];
  /** For engines that are a separate app on this computer: detect, start, install. */
  local?: LocalApp;
  listModels(key: string): Promise<ModelInfo[]>;
  listVoices(key: string, search?: string): Promise<VoiceInfo[]>;
  synthesize(key: string, req: SynthRequest): Promise<SynthResult>;
  usage?(key: string): Promise<UsageInfo>;
  /** Cheap call that fails when the key is invalid. */
  verifyKey?(key: string): Promise<void>;
}

export class ProviderError extends Error {
  status: number;
  /** True when the failure is a quota or rate limit (try later or another model). */
  quota: boolean;
  /** True when the key itself is unusable (invalid, no permission, billing, region). */
  auth: boolean;
  /** True when the key works but lacks the permission for this one feature or model
   *  (a restricted key): rest it for this model only, not for everything. */
  scope: boolean;
  /** How long the provider asked us to wait, when it said. */
  retryAfterMs?: number;
  constructor(
    message: string,
    status = 0,
    quota = false,
    opts: { auth?: boolean; scope?: boolean; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.status = status;
    this.quota = quota;
    this.scope = opts.scope ?? false;
    this.auth = !this.scope && (opts.auth ?? false);
    this.retryAfterMs = opts.retryAfterMs;
  }
}
