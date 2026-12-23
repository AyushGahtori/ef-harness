import path from "node:path";
import { attemptSiblingPaths } from "../attempt-folder/layout.js";
import { readAttemptMarker } from "../attempt-folder/checkout.js";
import type { ResolveDecision, RunDecision, SandboxTierSelector } from "../tier-c-d-selector/selector.js";
import type { SandboxTierProvider } from "../tier-c-d-selector/types.js";

/** What the engine asks for a command. Only the resolve call is needed, so a worktree selector can stand in. */
export interface IsolationResolver {
  resolve(input: Parameters<SandboxTierSelector["resolve"]>[0]): Promise<ResolveDecision>;
}

export interface WorktreeIsolationOptions {
  /** An A, B, or D selector when a hardening tier is present. Tier C decisions from it are ignored here. */
  readonly hardening?: IsolationResolver | null;
  /** The Tier C provider (warm broker, shared) when the low-integrity guard is available on this host. */
  readonly guard?: SandboxTierProvider | null;
}

/**
 * Picks how a command runs in its worktree. It never holds a task:
 *   1. a hardening tier (A, B, or D) when one can run the command,
 *   2. otherwise the low-integrity guard, but only for a worktree sealed with enforced ACLs (the marker proves it),
 *   3. otherwise a direct run in the worktree with no OS guard, reported as such in the receipt.
 * The guard costs nothing extra: it reuses the shared warm broker, and it is skipped entirely when unavailable.
 */
export class WorktreeIsolationSelector implements IsolationResolver {
  constructor(private readonly options: WorktreeIsolationOptions = {}) {}

  async resolve(input: Parameters<SandboxTierSelector["resolve"]>[0]): Promise<ResolveDecision> {
    if (this.options.hardening) {
      const decision = await this.options.hardening.resolve(input);
      if (decision.kind === "run" && decision.tier !== "C") return decision;
    }
    const guard = this.options.guard ?? null;
    if (guard !== null && isSealedWithGuard(input.task.worktreePath, input.task.tempPath)) {
      const decision: RunDecision = {
        kind: "run",
        tier: "worktree",
        mode: "stripped",
        redBannerWarning: false,
        badge: "weaker_sandbox_yellow",
        executed: false,
        explanation: "Low-integrity guard: the worktree was sealed with enforced ACLs, so writes outside it are blocked.",
        guard: "C",
        provider: guard,
      };
      return decision;
    }
    return {
      kind: "run",
      tier: "worktree",
      mode: "own_loop",
      redBannerWarning: false,
      executed: false,
      guard: "none",
      direct: true,
      explanation: "Worktree isolation with no OS guard: the command runs in its worktree, and writes outside it are not blocked.",
    };
  }
}

/**
 * The sealed attempt folder's own temp folder, or null when the worktree was not sealed with enforced ACLs. The engine
 * uses it whatever the request says, so no caller can leave the guard off by omitting or misnaming the temp folder.
 */
export function sealedTempPathOf(worktreePath: string): string | null {
  const { tempPath } = attemptSiblingPaths(path.resolve(worktreePath));
  return isSealedWithGuard(worktreePath, tempPath) ? tempPath : null;
}

/** True only for an attempt worktree whose sealed record says the ACLs were enforced and whose temp folder matches. */
export function isSealedWithGuard(worktreePath: string, tempPath: string): boolean {
  const worktree = path.resolve(worktreePath);
  const siblings = attemptSiblingPaths(worktree);
  if (path.resolve(tempPath) !== path.resolve(siblings.tempPath)) return false;
  const marker = readAttemptMarker(siblings.markerPath, path.basename(worktree));
  return marker?.state === "sealed" && marker.enforced === true;
}
