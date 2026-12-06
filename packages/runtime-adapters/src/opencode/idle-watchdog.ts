import { OpenCodeAdapterError } from "./errors.js";

export type IdleEffort = "off" | "low" | "medium" | "high" | "max" | undefined;

/** Silence budget by reasoning effort: a high-effort turn can think quietly for much longer. */
export function idleTimeoutForEffort(effort: IdleEffort | string): number {
  if (effort === "max") return 480_000;
  if (effort === "high") return 240_000;
  return 120_000;
}

export const DEFAULT_IDLE_PING_GRACE_MS = 30_000;

export interface IdleWatchdogDeps {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly pollMs: number;
  readonly idleTimeoutMs: number;
  readonly pingGraceMs: number;
  readonly lastActivityAt: () => number;
  /** Progress counts as activity: a successful ping proves the agent process still answers. */
  readonly markActive: (at: number) => void;
  /** Resolves when the agent answers (any JSON-RPC reply, even "method not found"); rejects if it is dead. */
  readonly ping: () => Promise<void>;
  /** True once the turn has finished, was interrupted, or the watch was cancelled. */
  readonly done: () => boolean;
  /** Called with the idle duration right before the idle error is thrown. */
  readonly onIdle?: (idleMs: number) => void;
}

/**
 * Rejects with `turn_idle` after prolonged silence. Before failing it sends exactly one ping and
 * waits `pingGraceMs`; an answer buys one more idle window, silence ends the turn.
 */
export async function watchTurnIdle(deps: IdleWatchdogDeps): Promise<never | void> {
  let pinged = false;
  for (;;) {
    await deps.sleep(deps.pollMs);
    if (deps.done()) return;
    const idleMs = deps.now() - deps.lastActivityAt();
    if (idleMs < deps.idleTimeoutMs) continue;
    if (!pinged) {
      pinged = true;
      const alive = await Promise.race([
        deps.ping().then(
          () => true,
          () => false,
        ),
        deps.sleep(deps.pingGraceMs).then(() => false),
      ]);
      if (deps.done()) return;
      if (alive) {
        deps.markActive(deps.now());
        continue;
      }
    }
    deps.onIdle?.(idleMs);
    throw new OpenCodeAdapterError("turn_idle", `session/prompt idle for ${String(idleMs)} ms`);
  }
}
