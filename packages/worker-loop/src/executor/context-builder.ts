import { createHash } from "node:crypto";
import { canonicalJson } from "./normalize.js";
import type { BuiltContext, ContextBuildInput, ContextBuilderPort, ContextBuildResult } from "./ports.js";

// Everything that only grows comes before everything that changes each step: a provider's prompt cache
// reuses a request up to its first changed character.
const ZONES = ["kernel", "must", "should", "history", "working_memory", "tail"] as const;

/**
 * A worker body as the part that only grows, cut at each step, and the part that changes every turn, for
 * providers whose cache is marked on content blocks. Null for any other text. Joined, they are the body.
 */
export function cacheSegments(body: string): { readonly stable: readonly string[]; readonly volatile: string } | null {
  const end = body.lastIndexOf("\n[zone:working_memory]\n");
  if (!body.startsWith("[zone:kernel]\n") || end < 0) return null;
  return { stable: body.slice(0, end).split(/(?=\nstep \d+ tool=)/), volatile: body.slice(end) };
}

export interface HybridMaskingPolicy {
  /** Number of most recent turns kept verbatim (`M = 10`). */
  readonly keepRecentObs: number;
  /** Epoch interval between prefix-mutating mask flushes (`K = 25`, preserves ~94.6% KV-cache hit on 80-step runs). */
  readonly batchIntervalTurns: number;
  /** Keep trajectories 100% append-only below this step count (`35`). */
  readonly minTurnBeforeMask: number;
  /** Only mask stale tool outputs longer than this threshold so short results stay verbatim. */
  readonly minSummaryCharsToMask: number;
}

export const DEFAULT_HYBRID_MASKING_POLICY: HybridMaskingPolicy = {
  keepRecentObs: 10,
  batchIntervalTurns: 25,
  minTurnBeforeMask: 35,
  minSummaryCharsToMask: 240,
};

/**
 * Computes the highest step number whose stale tool output should be masked at `currentStep`.
 * Stays `0` below `minTurnBeforeMask`, then steps forward only on `batchIntervalTurns` epoch boundaries
 * so consecutive turns share an identical KV-cache prefix instead of invalidating cache every turn.
 */
export function maskCutoffStep(
  currentStep: number,
  policy: HybridMaskingPolicy = DEFAULT_HYBRID_MASKING_POLICY,
): number {
  if (currentStep < policy.minTurnBeforeMask) return 0;
  const eligible = Math.max(0, currentStep - policy.keepRecentObs);
  if (policy.batchIntervalTurns <= 0) return eligible;
  return Math.floor(eligible / policy.batchIntervalTurns) * policy.batchIntervalTurns;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function renderHistory(input: ContextBuildInput, policy: HybridMaskingPolicy): string {
  if (input.contradiction) {
    const ref = input.wipRef ?? "(none)";
    return [
      "[zone:history]",
      "Fresh conversation after a contradictory brief change.",
      `WIP diff from ${ref}:`,
      input.wipDiff ?? "(empty)",
    ].join("\n");
  }
  const cutoff = maskCutoffStep(input.step, policy);
  const lines = ["[zone:history]"];
  for (const step of input.history) {
    const raw = step.resultSummary ?? "";
    const summary =
      step.step <= cutoff && raw.length > policy.minSummaryCharsToMask
        ? `[masked output: ${String(raw.length)} chars]`
        : raw;
    lines.push(
      `step ${step.step} tool=${step.toolCall ?? "(none)"} result=${summary}`,
    );
  }
  return lines.join("\n");
}

/**
 * Local stand-in for Task 054 `WorkerContextBuilder`.
 * Zones stay in pinned order. Zones 1 and 2 do not include the step counter.
 */
export class LocalSixZoneContextBuilder implements ContextBuilderPort {
  constructor(private readonly masking: HybridMaskingPolicy = DEFAULT_HYBRID_MASKING_POLICY) {}

  buildRequest(input: ContextBuildInput): ContextBuildResult {
    const kernel = `[zone:kernel]\n${input.packet.kernelRules}\nrole: leaf-worker`;
    const must = `[zone:must]\nbrief ${input.briefVersion}\n${input.packet.goal}\n${input.packet.must.join("\n")}`;
    const should = input.contextOverflow
      ? "[zone:should]\n"
      : `[zone:should]\n${input.packet.should.join("\n")}`;
    const memory = `[zone:working_memory]\n${canonicalJson(input.workingMemory)}`;
    const steer = input.steerNotice ? `\nsteer: ${input.steerNotice}` : "";
    const tail = [
      "[zone:tail]",
      `MUST ${input.packet.must.join(" | ")}`,
      `checks ${input.packet.checks.join(",")}`,
      `write scope ${input.packet.writeScope.join(",")}`,
      `step ${input.step}${steer}`,
    ].join("\n");
    const pinnedTokens = estimateTokens(`${kernel}\n${must}\n${tail}`);
    if (pinnedTokens > input.profile.contextWindow) {
      return {
        status: "task_too_large_for_model",
        mustTokens: pinnedTokens,
        windowTokens: input.profile.contextWindow,
      };
    }
    const history = renderHistory(input, this.masking);
    // The diff changes every step, so it sits after the steps and not among them.
    const wip = input.wipDiff && !input.contradiction ? `\nWIP diff from ${input.wipRef ?? "(none)"}:\n${input.wipDiff}` : "";
    const body = `${kernel}\n${must}\n${should}\n${history}\n${memory}${wip}\n${tail}`;
    if (
      input.contextOverflow &&
      estimateTokens(body) > input.profile.contextWindow
    ) {
      return {
        status: "park_after_context_overflow",
        mustTokens: pinnedTokens,
        windowTokens: input.profile.contextWindow,
      };
    }
    const built: BuiltContext = {
      status: "ok",
      requestDigest: createHash("sha256").update(body).digest("hex"),
      body,
      zones: ZONES,
      rebuiltFromContradiction: input.contradiction,
      briefVersion: input.briefVersion,
      replayItems: input.contradiction ? [] : input.history.flatMap((step) => [...step.items]),
      store: false,
      tightened: input.contextOverflow,
    };
    return built;
  }
}
