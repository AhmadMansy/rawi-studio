import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import type { Source } from './types.ts';

/*
 * Who is editing, and which edits belong together. The triggers in db.ts ask for the current revision
 * each time a row changes, so every write path is recorded without knowing about history. One call from
 * the app, an agent or the API is one revision per project, even when it awaits (a tashkeel run over
 * 300 lines undoes in one step). Edits outside any context are grouped by turn of the event loop.
 */

export interface HistoryContext {
  source: Source;
  /** What was done, e.g. "upsertLines", "undo", "restore". */
  action: string;
  label?: string;
}

interface Active extends HistoryContext {
  revs: Map<string, string>;
}

const store = new AsyncLocalStorage<Active>();
let defaultSource: Source = 'cli';
let loose: Active | null = null;

/** Source of edits made outside withHistory (the CLI process, scripts). */
export function setHistorySource(source: Source): void {
  defaultSource = source;
}

/** Run fn as one revision. Inside another call the outer one wins, so a whole request is one step. */
export function withHistory<T>(ctx: HistoryContext, fn: () => T): T {
  if (store.getStore()) return fn();
  return store.run({ ...ctx, revs: new Map() }, fn);
}

/** Run fn as its own revision even inside another one (undo, restore), keeping the caller's source. */
export function asRevision<T>(ctx: { action: string; label?: string }, fn: () => T): T {
  return store.run({ ...ctx, source: active().source, revs: new Map() }, fn);
}

function active(): Active {
  const cur = store.getStore();
  if (cur) return cur;
  if (!loose) {
    loose = { source: defaultSource, action: 'edit', revs: new Map() };
    setImmediate(() => {
      loose = null;
    });
  }
  return loose;
}

export const currentHistory = {
  rev(projectId: string): string {
    const c = active();
    let r = c.revs.get(projectId);
    if (!r) {
      r = crypto.randomUUID();
      c.revs.set(projectId, r);
    }
    return r;
  },
  source: () => active().source as string,
  action: () => active().action,
  label: () => active().label ?? null,
};
