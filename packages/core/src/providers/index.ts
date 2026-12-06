import { azure } from './azure.ts';
import { cartesia } from './cartesia.ts';
import { elevenlabs } from './elevenlabs.ts';
import { fish } from './fish.ts';
import { gemini } from './gemini.ts';
import { googleCloud } from './google-cloud.ts';
import { minimax } from './minimax.ts';
import { openai } from './openai.ts';
import { polly } from './polly.ts';
import type { Provider } from './types.ts';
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
];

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

export * from './local-app.ts';
export * from './types.ts';
