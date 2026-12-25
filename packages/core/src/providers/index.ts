import { anthropicKeys, type KeyService } from './anthropic.ts';
import { azure } from './azure.ts';
import { cartesia } from './cartesia.ts';
import { crowdKeys } from './crowd.ts';
import { deepgram } from './deepgram.ts';
import { elevenlabs } from './elevenlabs.ts';
import { fish } from './fish.ts';
import { gemini } from './gemini.ts';
import { googleCloud } from './google-cloud.ts';
import { inworld } from './inworld.ts';
import { localSounds } from './local-sounds.ts';
import { minimax } from './minimax.ts';
import { openai } from './openai.ts';
import { openaiCompatible } from './openai-compatible.ts';
import { polly } from './polly.ts';
import { sidecar } from './sidecar.ts';
import { inferenceKeys, mishkalKeys } from './tashkeel-servers.ts';
import type { Provider } from './types.ts';
import { voicestudio } from './voicestudio.ts';
import { voxarium } from './voxarium.ts';

/* Add a provider: write an adapter that implements Provider and list it here. */
export const PROVIDERS: Provider[] = [
  gemini,
  elevenlabs,
  azure,
  googleCloud,
  openai,
  polly,
  cartesia,
  fish,
  minimax,
  voxarium,
  voicestudio,
  sidecar,
  localSounds,
  openaiCompatible,
  deepgram,
  inworld,
];

/** Services that only hold API keys for other features (Claude tashkeel, tashkeel servers), not voices. */
export const KEY_SERVICES: KeyService[] = [anthropicKeys, mishkalKeys, inferenceKeys, crowdKeys];

/** A TTS provider or a key service: anything that has keys in Settings. */
export function keyOwner(id: string): { id: string; label: string; envVar?: string; needsKey?: boolean } {
  const s = KEY_SERVICES.find((x) => x.id === id);
  return s ?? provider(id);
}

/** Add an adapter at runtime (tests, future plugins). */
export function registerProvider(p: Provider): void {
  const i = PROVIDERS.findIndex((x) => x.id === p.id);
  if (i >= 0) PROVIDERS[i] = p;
  else PROVIDERS.push(p);
}

export function provider(id: string): Provider {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown provider "${id}". Known: ${PROVIDERS.map((x) => x.id).join(', ')}`);
  return p;
}

export { anthropicError, type KeyService } from './anthropic.ts';
export * from './local-app.ts';
export * from './types.ts';
