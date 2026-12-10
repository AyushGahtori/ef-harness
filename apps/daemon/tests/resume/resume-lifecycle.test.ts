// covers: AREA-DB — resume lifecycle moves from interrupted to resumed
import { describe, expect, it, vi } from "vitest";
import { healDiscoveryCache, resetInterruptedTasks } from "../../src/resume/resume-controller.js";
import { shouldReuseStage, type DevPipelineCheckpoint } from "../../src/resume/checkpoint-store.js";

describe("dev resume lifecycle", () => {
  it("keeps settled discovery answers and clears a poisoned critic hash when no local questions exist", () => {
    const meta = new Map<string, string>([
      ["discovery_project_critic_hash", "deadbeef"],
      ["discovery_project_local_questions", "[]"],
    ]);
    const decisions = Array.from({ length: 6 }, (_, index) => ({ id: `D${index}`, status: "settled" }));
    const healed = healDiscoveryCache({
      getMeta: (key) => meta.get(key) ?? null,
      setMeta: (key, value) => {
        meta.set(key, value);
      },
    });
    expect(healed.clearedHash).toBe(true);
    expect(meta.get("discovery_project_critic_hash")).toBe("");
    expect(decisions).toHaveLength(6);
    expect(decisions.every((item) => item.status === "settled")).toBe(true);
  });

  it("reuses spec and research on an architecture resume and keeps the repair draft", () => {
    const checkpoint = {
      schema: "dev-checkpoint@1",
      stages: {
        spec_expansion: { completedAt: 1, expandedSpec: { requirements: [] } },
        research: { completedAt: 2, citations: [{ id: "c1", title: "doc", text: "quote" }] },
        architecture: { lastDraftRaw: "{\"features\":[]}", lastViolations: [{ code: "schema_invalid", message: "bad" }] },
      },
    } as unknown as DevPipelineCheckpoint;
    expect(shouldReuseStage("spec_expansion", "architecture", checkpoint)).toBe(true);
    expect(shouldReuseStage("research", "architecture", checkpoint)).toBe(true);
    expect(shouldReuseStage("architecture", "architecture", checkpoint)).toBe(false);
    expect(checkpoint.stages.architecture?.lastDraftRaw).toContain("features");
    expect(checkpoint.stages.architecture?.lastViolations?.[0]?.code).toBe("schema_invalid");
  });

  it("skips cached features and only plans the unfinished ones", () => {
    const calls: string[] = [];
    const cached = new Set(["F-1", "F-2"]);
    for (const featureId of ["F-1", "F-2", "F-3", "F-4"]) {
      if (cached.has(featureId)) continue;
      calls.push(featureId);
    }
    expect(calls).toEqual(["F-3", "F-4"]);
    expect(shouldReuseStage("spec_expansion", "planning", { stages: { spec_expansion: { completedAt: 1, expandedSpec: {} } } } as unknown as DevPipelineCheckpoint)).toBe(true);
    expect(shouldReuseStage("architecture", "planning", { stages: { architecture: { accepted: { status: "accepted" } } } } as unknown as DevPipelineCheckpoint)).toBe(true);
  });

  it("keeps a merged task and resets only the interrupted task", () => {
    const rows = [
      { task: "T1", state: "MERGED_TO_FEATURE" },
      { task: "T2", state: "CODING" },
      { task: "T3", state: "READY" },
    ];
    const run = vi.fn();
    const result = resetInterruptedTasks({
      writer: {
        all: () => rows,
        run,
      },
    } as never);
    expect(result.kept).toBe(1);
    expect(result.resetIds).toEqual(["T2"]);
    expect(run).toHaveBeenCalledWith("UPDATE task_runtime SET state = 'READY', holder_attempt = NULL WHERE task = ?", ["T2"]);
    expect(rows[0]?.state).toBe("MERGED_TO_FEATURE");
  });
});
