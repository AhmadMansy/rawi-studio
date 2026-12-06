import { elevenlabs } from './elevenlabs.ts';
import { gemini } from './gemini.ts';
import type { Provider } from './types.ts';

/* Add a provider: write an adapter that implements Provider and list it here. */
export const PROVIDERS: Provider[] = [gemini, elevenlabs];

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

export * from './types.ts';
