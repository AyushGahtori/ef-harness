import { describe, expect, it } from "vitest";
import {
  DEFAULT_HYBRID_MASKING_POLICY,
  LocalSixZoneContextBuilder,
  maskCutoffStep,
} from "../../src/executor/context-builder.js";
import type { ContextBuildInput } from "../../src/executor/ports.js";
import type { TurnLogRow } from "../../src/executor/types.js";

function makeInput(step: number, history: readonly TurnLogRow[]): ContextBuildInput {
  return {
    step,
    briefVersion: 1,
    packet: {
      kernelRules: "Follow write scope.",
      goal: "Implement feature",
      must: ["Pass tests"],
      should: ["Keep code clean"],
      checks: ["chk-1"],
      writeScope: ["src/a.ts"],
    },
    profile: {
      contextWindow: 128_000,
    },
    history,
    workingMemory: { step },
    contradiction: false,
    contextOverflow: false,
    wipRef: null,
    wipDiff: null,
    steerNotice: null,
  } as unknown as ContextBuildInput;
}

function makeLongHistory(count: number): TurnLogRow[] {
  return Array.from({ length: count }, (_, idx) => ({
    step: idx + 1,
    toolCall: `read_file(src/file-${String(idx + 1)}.ts)`,
    resultSummary: `RESULT_${String(idx + 1)}_` + "x".repeat(320),
    items: [],
  })) as unknown as TurnLogRow[];
}

describe("V2 P2.1 epoch-batched observation masking (KV-cache preserving)", () => {
  it("stays 100% append-only below 35 steps and advances cutoff only every K=25 turns", () => {
    expect(maskCutoffStep(1)).toBe(0);
    expect(maskCutoffStep(34)).toBe(0);
    expect(maskCutoffStep(35)).toBe(25);
    expect(maskCutoffStep(45)).toBe(25);
    expect(maskCutoffStep(59)).toBe(25);
    expect(maskCutoffStep(60)).toBe(50);
    expect(maskCutoffStep(80)).toBe(50);
    expect(DEFAULT_HYBRID_MASKING_POLICY.batchIntervalTurns).toBe(25);
  });

  it("keeps identical history prefix across consecutive turns inside an epoch and masks stale large outputs on epoch flush", () => {
    const builder = new LocalSixZoneContextBuilder();
    const h34 = makeLongHistory(34);
    const r34 = builder.buildRequest(makeInput(34, h34));
    expect(r34.status).toBe("ok");
    if (r34.status === "ok") {
      expect(r34.body).toContain("RESULT_1_");
      expect(r34.body).not.toContain("[masked output:");
    }

    const h35 = makeLongHistory(35);
    const r35 = builder.buildRequest(makeInput(35, h35));
    const h36 = makeLongHistory(36);
    const r36 = builder.buildRequest(makeInput(36, h36));
    expect(r35.status).toBe("ok");
    expect(r36.status).toBe("ok");
    if (r35.status === "ok" && r36.status === "ok") {
      expect(r35.body).toContain("step 1 tool=read_file(src/file-1.ts) result=[masked output:");
      expect(r35.body).toContain("step 25 tool=read_file(src/file-25.ts) result=[masked output:");
      expect(r35.body).toContain("RESULT_26_");
      // Prefix up to step 35 must be byte-for-byte identical on step 36 -> zero KV-cache invalidation!
      const prefix35 = r35.body.slice(0, r35.body.indexOf("\n[zone:working_memory]"));
      const prefix36 = r36.body.slice(0, r36.body.indexOf("\nstep 36 "));
      expect(prefix36).toBe(prefix35);
    }
  });
});
