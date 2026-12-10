import { decideBeforeShell, decidePreToolUse } from "./policy.js";
import type { BeforeShellInput, HookDecision, HookScope, PreToolUseInput } from "./types.js";
import { parseAgentUsage, parseRunUsage, shouldPauseForOnDemand, usedPpm } from "./usage.js";

export class CursorUsageAndHookController {
  /** `now` reads a monotonic clock in milliseconds; tests inject one. Default: `performance.now`. */
  constructor(
    private readonly scope: HookScope,
    private readonly now: () => number = () => performance.now(),
  ) {}

  preToolUse(input: PreToolUseInput): HookDecision {
    return withElapsed(() => decidePreToolUse(this.scope, input), this.now);
  }

  beforeShellExecution(input: BeforeShellInput): HookDecision {
    return withElapsed(() => decideBeforeShell(this.scope, input), this.now);
  }

  parseRunUsage(raw: unknown, partialInterrupted = false) {
    return parseRunUsage(raw, partialInterrupted);
  }

  parseAgentUsage(raw: unknown) {
    return parseAgentUsage(raw);
  }

  shouldPauseForOnDemand(quota: Parameters<typeof shouldPauseForOnDemand>[0]): boolean {
    return shouldPauseForOnDemand(quota);
  }

  toPacingSample(quota: Parameters<typeof usedPpm>[0]) {
    return {
      windowKind: "cursor_included" as const,
      usedPpm: usedPpm(quota),
      source: "Agent.getUsage" as const,
      onDemandEnabled: quota.onDemandEnabled,
      chargedCents: quota.chargedCents,
    };
  }
}

function withElapsed(decide: () => Omit<HookDecision, "elapsedMs">, now: () => number): HookDecision {
  const started = now();
  const decision = decide();
  return { ...decision, elapsedMs: now() - started };
}
