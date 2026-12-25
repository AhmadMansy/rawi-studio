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
  | 'phonemes'
  /** A new voice from a text description (Provider.designVoice). */
  | 'voiceDesign'
  /** A new voice from recordings of a real person, with their consent (Provider.cloneVoice). */
  | 'voiceClone'
  /** Sound effects from a text prompt (Provider.soundEffect). */
  | 'soundEffects'
  /** Music from a text prompt (Provider.music). */
  | 'music';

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
  /** Sound effects and music: length of the clip in seconds (provider limits apply). */
  durationSeconds?: number;
  /** Sound effects: make a seamless loop where the provider supports it. */
  loop?: boolean;
  /** Sound effects: how closely to follow the prompt (0–1). */
  promptInfluence?: number;
}

/** A clip of audio given to a provider (cloning samples). */
export interface AudioInput {
  data: Buffer;
  mime: string;
  name: string;
}

export interface VoiceDesignRequest {
  /** What the voice sounds like: gender, age, accent, pitch, character, mood. */
  description: string;
  /** What the previews say. Providers that need a minimum length get a default sentence. */
  text?: string;
  model?: string;
  /** Language of the preview text (ISO 639-1), when the provider takes it. */
  language?: string;
  seed?: number;
}

/** One candidate voice from a description, not saved yet. */
export interface DesignedVoice {
  /** Pass to saveDesignedVoice to keep it. */
  previewId: string;
  audio: Buffer;
  mime: string;
  ext: string;
  durationMs?: number;
  /**
   * What the provider needs to save this candidate later, when the design call is stateless
   * (no secrets). Rawi keeps it next to the preview so saving works from another process too.
   */
  state?: Record<string, unknown>;
}

export interface SaveDesignInput {
  previewId: string;
  name: string;
  description: string;
  /** The candidate's preview audio and state, as kept by Rawi (when it still has them). */
  preview?: { audio: Buffer; mime: string };
  state?: Record<string, unknown>;
}

export interface CloneRequest {
  name: string;
  description?: string;
  /** Clean recordings of the speaker; providers document their own minimum and maximum. */
  files: AudioInput[];
  /** Language of the recordings (ISO 639-1). */
  language?: string;
  /** Ask the provider to remove background noise where it can. */
  removeNoise?: boolean;
  /** What is said in the recordings, when known (some providers clone more faithfully with it). */
  transcript?: string;
}

export interface SoundRequest {
  /** What to hear: "a wooden door creaks open slowly". */
  prompt: string;
  model?: string;
  durationSeconds?: number;
  loop?: boolean;
  promptInfluence?: number;
  /** The same seed and prompt give the same sound, where the provider supports it. */
  seed?: number;
  /** Music: no vocals. */
  instrumental?: boolean;
  /** Aborted when the user stops the job: pass it to the request (`deadline` in http.ts). */
  signal?: AbortSignal;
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
  /** flex: cheaper and slower processing, where the provider sells it (Provider.billing.flex). */
  tier?: ServiceTier;
  /** Aborted when the user stops the job: pass it to the request (`deadline` in http.ts). */
  signal?: AbortSignal;
}

export type ServiceTier = 'standard' | 'flex';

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
  /** What the provider says it counted, for providers that bill by token. */
  tokens?: { input: number; output: number };
  /** The tier that really served the request (it may not be the one asked for). */
  tier?: ServiceTier;
}

/** Prices in USD per million tokens. */
export interface TokenPrice {
  input: number;
  output: number;
}

/** How a provider counts and charges, as far as its docs say. Settings can override the price. */
export interface ProviderBilling {
  /**
   * What the bill counts. characters: splitting a script into more requests costs the same. tokens: the
   * same, apart from the style text sent again each time. requests: every request costs, however short.
   */
  unit: 'characters' | 'tokens' | 'requests' | 'free';
  /** Requests are also limited (per day or minute), so fewer requests go further even at the same price. */
  requestQuota?: boolean;
  /** Time zone in which the daily request quota resets. */
  quotaZone?: string;
  /** List price of a model on a date, when it is known. */
  price?(model: string, tier: ServiceTier, at: Date): TokenPrice | null;
  /** Audio tokens per second of output. */
  audioTokensPerSecond?: number;
  /** Models that can run on the flex tier. */
  flex?(model: string): boolean;
  /**
   * Text to put between lines that share a request so that a clear pause is heard there. `style` is
   * added to the delivery direction. Default: a blank line.
   */
  lineBreak?(model: string): { text: string; style?: string };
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
  /** How it charges; without it, by the character. */
  billing?: ProviderBilling;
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

  /** Where the text and audio go, shown next to the provider (privacy, local or cloud). */
  about?: ProviderAbout;
  /** Voice design (capability 'voiceDesign'): candidate voices from a description. */
  designVoice?(key: string, req: VoiceDesignRequest): Promise<DesignedVoice[]>;
  /** Keep one designed candidate as a voice of the account; returns it as listVoices would. */
  saveDesignedVoice?(key: string, input: SaveDesignInput): Promise<VoiceInfo>;
  /** Voice cloning (capability 'voiceClone'). The caller has checked the speaker's consent. */
  cloneVoice?(key: string, req: CloneRequest): Promise<VoiceInfo>;
  /** Remove a voice this account created (designed or cloned). */
  deleteVoice?(key: string, voiceId: string): Promise<void>;
  /** Sound effect from a prompt (capability 'soundEffects'). `chars` is the prompt length. */
  soundEffect?(key: string, req: SoundRequest): Promise<SynthResult>;
  /** Music from a prompt (capability 'music'). */
  music?(key: string, req: SoundRequest): Promise<SynthResult>;
}

export interface ProviderAbout {
  /** Runs on this computer: text and audio never leave it. */
  local?: boolean;
  /** Short notes: data use, retention, languages, licence of local models. */
  notes?: string;
  /** Default models for sound effects and music, when the provider has them. */
  sfxModel?: string;
  musicModel?: string;
  /** Sound prompts are only understood in English. */
  englishPrompts?: boolean;
  /** Endpoint the adapter talks to, for providers whose address is configurable. */
  configurableEndpoint?: boolean;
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
