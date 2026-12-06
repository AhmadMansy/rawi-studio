export type Capability =
  | 'tts'
  | 'voices'
  | 'styleInstructions'
  | 'voiceSettings'
  | 'wordTimestamps'
  | 'seed'
  | 'usage'
  | 'multiSpeaker';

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
}

export interface SynthRequest {
  text: string;
  model: string;
  voice: string;
  /** Natural-language delivery direction ("warmly, for young children"). */
  style?: string;
  settings?: VoiceSettings;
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
  /** How long the provider asked us to wait, when it said. */
  retryAfterMs?: number;
  constructor(message: string, status = 0, quota = false, opts: { auth?: boolean; retryAfterMs?: number } = {}) {
    super(message);
    this.status = status;
    this.quota = quota;
    this.auth = opts.auth ?? false;
    this.retryAfterMs = opts.retryAfterMs;
  }
}
