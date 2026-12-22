/**
 * S3: the stop signal of the planning run the current async path belongs to. Every model call a run makes, in any stage,
 * reads it, so a stopped run makes no further call. Code outside a run has none.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage<AbortSignal>();

export function runStoppable<T>(signal: AbortSignal, fn: () => T): T {
  return scope.run(signal, fn);
}

export function runStopSignal(): AbortSignal | undefined {
  return scope.getStore();
}
