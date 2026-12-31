// covers: AREA-EXEC — observation masking runs by prompt pressure, at one deliberate epoch, and is append-only otherwise.
import { describe, expect, it } from "vitest";
import { DEFAULT_HYBRID_MASKING_POLICY, LocalSixZoneContextBuilder } from "../../src/executor/context-builder.js";
import type { ContextBuildInput, HistoryView } from "../../src/executor/ports.js";

const RESULT_CHARS = 320;

function input(step: number, contextWindow: number, overrides: Partial<ContextBuildInput> = {}): ContextBuildInput {
  return {
    attemptId: "A1",
    step,
    briefVersion: 1,
    packet: {
      taskId: "T1",
      kernelRules: "Follow write scope.",
      goal: "Implement feature",
      must: ["Pass tests"],
      should: ["Keep code clean"],
      checks: ["chk-1"],
      writeScope: ["src/a.ts"],
    },
    profile: { contextWindow },
    history: rows(step - 1),
    workingMemory: { planSteps: [], doneByMustId: {}, openProblems: [], learnedFacts: [] },
    contradiction: false,
    restarted: false,
    wipDiff: null,
    wipRef: null,
    steer: null,
    budgetNudge: null,
    contextOverflow: false,
    ...overrides,
  } as unknown as ContextBuildInput;
}

function rows(count: number): HistoryView[] {
  return Array.from({ length: count }, (_, index) => ({
    step: index + 1,
    toolCall: `read_file(src/file-${String(index + 1)}.ts)`,
    resultSummary: `RESULT_${String(index + 1)}_` + "x".repeat(RESULT_CHARS),
    items: [],
  }));
}

/** Builds steps 1..count with one builder, as the loop does, and returns each request's segments. */
function runAttempt(count: number, contextWindow: number): string[][] {
  const builder = new LocalSixZoneContextBuilder();
  const out: string[][] = [];
  for (let step = 1; step <= count; step += 1) {
    const built = builder.buildRequest(input(step, contextWindow));
    if (built.status !== "ok") throw new Error(built.status);
    out.push([...built.segments]);
  }
  return out;
}

/** Steps at which the request no longer starts with the request before it. */
function breaks(requests: readonly string[][]): number[] {
  const found: number[] = [];
  for (let index = 1; index < requests.length; index += 1) {
    const before = requests[index - 1] ?? [];
    const now = requests[index] ?? [];
    if (!before.every((segment, position) => now[position] === segment)) found.push(index + 1);
  }
  return found;
}

describe("observation masking by prompt pressure", () => {
  it("masks nothing and stays append-only at any step count while the prompt is under the pressure limit", () => {
    const requests = runAttempt(60, 128_000);
    expect(requests[59]?.join("\n")).not.toContain("[masked output:");
    expect(requests[59]?.join("\n")).toContain("RESULT_1_");
    expect(breaks(requests)).toEqual([]);
  });

  it("runs one epoch when pressure passes the limit, then stays append-only", () => {
    const window = 8_000;
    const requests = runAttempt(60, window);
    const broken = breaks(requests);
    expect(broken).toHaveLength(1);
    const epochStep = broken[0] ?? 0;
    const before = requests[epochStep - 2]?.join("\n") ?? "";
    const atEpoch = requests[epochStep - 1]?.join("\n") ?? "";
    expect(before).not.toContain("[masked output:");
    expect(atEpoch).toContain("step 1 tool=read_file(src/file-1.ts) result=[masked output: ");
    // The last ten steps stay verbatim at the epoch.
    expect(atEpoch).toContain(`RESULT_${String(epochStep - 1)}_`);
    expect(atEpoch).not.toContain(`step ${String(epochStep - 11)} tool=read_file(src/file-${String(epochStep - 11)}.ts) result=RESULT_`);
    expect(requests[59]?.join("\n")).toContain("[masked output:");
    // The epoch fired after the estimated prompt crossed the limit, not at a step number.
    const limit = Math.min(DEFAULT_HYBRID_MASKING_POLICY.pressureRatio * window, DEFAULT_HYBRID_MASKING_POLICY.pressureCapTokens);
    const estimateBefore = Math.ceil((requests[epochStep - 2]?.join("\n").length ?? 0) / 4);
    expect(estimateBefore).toBeLessThanOrEqual(limit);
  });

  it("a retry of the same step returns the same segments, and an epoch is not made twice", () => {
    const window = 8_000;
    const builder = new LocalSixZoneContextBuilder();
    let last: ReturnType<LocalSixZoneContextBuilder["buildRequest"]> | null = null;
    for (let step = 1; step <= 60; step += 1) {
      last = builder.buildRequest(input(step, window));
    }
    expect(last?.status).toBe("ok");
    const first = builder.buildRequest(input(60, window));
    const again = builder.buildRequest(input(60, window));
    if (first.status !== "ok" || again.status !== "ok") throw new Error("expected ok");
    expect(again.requestDigest).toBe(first.requestDigest);
    expect(again.segments).toEqual(first.segments);
  });

  it("an overflow retry still tightens when its step already had a pressure epoch", () => {
    const builder = new LocalSixZoneContextBuilder();
    const big: HistoryView[] = [{ step: 1, toolCall: "read_file(a.ts)", resultSummary: "z".repeat(3_000), items: [] }];
    const first = builder.buildRequest(input(2, 1_000, { history: big }));
    const retry = builder.buildRequest(input(2, 1_000, { history: big, contextOverflow: true }));
    if (first.status !== "ok" || retry.status !== "ok") throw new Error("expected ok");
    expect(first.tightened).toBe(false);
    expect(retry.tightened).toBe(true);
    expect(retry.body).not.toContain("Keep code clean");
    const again = builder.buildRequest(input(2, 1_000, { history: big, contextOverflow: true }));
    if (again.status !== "ok") throw new Error("expected ok");
    expect(again.requestDigest).toBe(retry.requestDigest);
  });

  it("a context overflow forces one epoch that drops the should text, and then stays append-only", () => {
    const builder = new LocalSixZoneContextBuilder();
    const before = builder.buildRequest(input(3, 128_000, { history: rows(2) }));
    const after = builder.buildRequest(input(3, 128_000, { history: rows(2), contextOverflow: true }));
    const later = builder.buildRequest(input(4, 128_000, { history: rows(3), contextOverflow: true }));
    if (before.status !== "ok" || after.status !== "ok" || later.status !== "ok") throw new Error("expected ok");
    expect(before.body).toContain("Keep code clean");
    expect(after.body).not.toContain("Keep code clean");
    expect(after.tightened).toBe(true);
    expect(later.segments.slice(0, after.segments.length)).toEqual(after.segments);
  });
});
