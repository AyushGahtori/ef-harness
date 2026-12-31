// covers: AREA-EXEC — every request extends the one before it: notes are logged once, a restart opens a new conversation.
import { describe, expect, it } from "vitest";
import { LocalSixZoneContextBuilder } from "../../src/executor/context-builder.js";
import type { BuiltContext, ContextBuildInput, HistoryView } from "../../src/executor/ports.js";
import type { WorkingMemory } from "../../src/executor/types.js";

const PACKET = {
  taskId: "T1",
  kernelRules: "Follow write scope.",
  goal: "Implement feature",
  must: ["Pass tests"],
  should: ["Keep code clean"],
  checks: ["chk-1"],
  writeScope: ["src/a.ts"],
  tools: [],
  contractVersions: {},
};

function rows(count: number, from = 1): HistoryView[] {
  return Array.from({ length: count }, (_, index) => ({
    step: from + index,
    toolCall: `read_file(src/file-${String(from + index)}.ts)`,
    resultSummary: `result ${String(from + index)} ${"y".repeat(60)}`,
    items: [],
  }));
}

function ok(result: ReturnType<LocalSixZoneContextBuilder["buildRequest"]>): BuiltContext {
  if (result.status !== "ok") throw new Error(result.status);
  return result;
}

function base(step: number, overrides: Partial<ContextBuildInput> = {}): ContextBuildInput {
  return {
    attemptId: "A1",
    packet: PACKET,
    profile: { contextWindow: 128_000 },
    workingMemory: { planSteps: [], doneByMustId: {}, openProblems: [], learnedFacts: [] },
    history: rows(step - 1),
    step,
    briefVersion: 1,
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

/** Whether `later` starts with every segment of `earlier`, in order. */
function extendsBy(earlier: readonly string[], later: readonly string[]): boolean {
  return earlier.every((segment, index) => later[index] === segment);
}

describe("append-only requests", () => {
  it("a 60-step run with memory changes, a steer, nudges and reminders only ever appends", () => {
    const builder = new LocalSixZoneContextBuilder();
    let memory: WorkingMemory = { planSteps: [], doneByMustId: {}, openProblems: [], learnedFacts: [] };
    const requests: string[][] = [];
    for (let step = 1; step <= 60; step += 1) {
      if (step % 7 === 0) memory = { ...memory, planSteps: [...memory.planSteps, `plan ${String(step)}`] };
      const built = ok(
        builder.buildRequest(
          base(step, {
            workingMemory: memory,
            steer: step >= 12 ? { id: "steer-1", notice: "Steer steer-1: keep the public API. Acknowledge this steer before the next edit." } : null,
            budgetNudge: step >= 20 ? `Budget check: step ${String(step)}/60 with 0 files written yet.` : null,
          }),
        ),
      );
      requests.push([...built.segments]);
    }
    for (let index = 1; index < requests.length; index += 1) {
      expect(extendsBy(requests[index - 1] ?? [], requests[index] ?? []), `step ${String(index + 1)}`).toBe(true);
    }
    const last = (requests[59] ?? []).join("\n");
    expect(last.split("Steer steer-1").length - 1).toBe(1);
    // Logged at steps 20, 25, ..., 60: at most one every five steps.
    expect((requests[59] ?? []).filter((segment) => segment.startsWith("Budget check")).length).toBe(9);
    expect((requests[59] ?? []).filter((segment) => segment.startsWith("reminder: MUST Pass tests")).length).toBe(2);
    expect((requests[59] ?? []).filter((segment) => segment.startsWith("[zone:working_memory]")).length).toBe(8);
    expect(requests[0]?.[0]).toContain("[zone:must]");
    expect(last).toContain("Pass tests");
  });

  it("a retry of the same step gives the same digest and logs nothing twice", () => {
    const builder = new LocalSixZoneContextBuilder();
    const nudge = "Budget check: step 20/40 with 0 files written yet.";
    const first = ok(builder.buildRequest(base(20, { budgetNudge: nudge })));
    const again = ok(builder.buildRequest(base(20, { budgetNudge: nudge })));
    expect(again.requestDigest).toBe(first.requestDigest);
    expect(again.segments).toEqual(first.segments);
    expect(again.body).toBe(again.segments.join("\n"));
  });

  it("the step number in a logged nudge stays as it was when logged", () => {
    const builder = new LocalSixZoneContextBuilder();
    ok(builder.buildRequest(base(20, { budgetNudge: "Budget check: step 20/40 with 0 files written yet." })));
    const later = ok(builder.buildRequest(base(22, { budgetNudge: "Budget check: step 22/40 with 0 files written yet." })));
    expect(later.body).toContain("Budget check: step 20/40");
    expect(later.body).not.toContain("Budget check: step 22/40");
  });

  it("a brief contradiction starts a new conversation: the old steps are not sent, the restart header and WIP diff open it", () => {
    const builder = new LocalSixZoneContextBuilder();
    const memory: WorkingMemory = { planSteps: ["old plan"], doneByMustId: {}, openProblems: [], learnedFacts: [] };
    for (let step = 1; step <= 5; step += 1) {
      ok(builder.buildRequest(base(step, { history: rows(step - 1), workingMemory: memory })));
    }
    const restartPacket = { ...PACKET, goal: "Replacement brief" };
    const restart = ok(
      builder.buildRequest(
        base(6, {
          packet: restartPacket,
          history: [],
          contradiction: true,
          restarted: true,
          wipDiff: "diff A",
          wipRef: "refs/x/5",
          workingMemory: memory,
        }),
      ),
    );
    expect(restart.rebuiltFromContradiction).toBe(true);
    expect(restart.body).toContain("Replacement brief");
    expect(restart.body).toContain("Fresh conversation after a contradictory brief change.");
    expect(restart.body).toContain("WIP diff from refs/x/5:\ndiff A");
    expect(restart.body).not.toContain("step 1 tool=");
    const next = ok(
      builder.buildRequest(
        base(7, {
          packet: restartPacket,
          history: rows(1, 6),
          restarted: true,
          wipDiff: "diff B",
          wipRef: "refs/x/6",
          workingMemory: memory,
        }),
      ),
    );
    expect(extendsBy([...restart.segments], [...next.segments])).toBe(true);
    expect(next.body).toContain("WIP diff from refs/x/6:\ndiff B");
    expect(next.body).toContain("step 6 tool=read_file(src/file-6.ts)");
  });

  it("a steer still reaches the model after the step it was given at", () => {
    const builder = new LocalSixZoneContextBuilder();
    const steer = { id: "steer-9", notice: "Steer steer-9: use the new column. Acknowledge this steer before the next edit." };
    ok(builder.buildRequest(base(3, { history: rows(2) })));
    const withSteer = ok(builder.buildRequest(base(4, { history: rows(3), steer })));
    const later = ok(builder.buildRequest(base(9, { history: rows(8), steer: null })));
    expect(withSteer.body).toContain("steer: Steer steer-9: use the new column.");
    expect(later.body).toContain("steer: Steer steer-9: use the new column.");
    expect(later.segments.slice(0, withSteer.segments.length)).toEqual(withSteer.segments);
  });
});
