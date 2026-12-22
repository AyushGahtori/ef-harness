import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { answerMarks, applyLookChange, lookOnlyChange, replanNotice, type SettledAnswer } from "../../src/resume/answer-change.js";
import { loadCheckpoint, saveAtomic, flushCheckpointWrites, type DevPipelineCheckpoint } from "../../src/resume/checkpoint-store.js";

const answers = (theme: string, purpose = "riders book lessons"): SettledAnswer[] => [
  { id: "D-purpose", criterion: "product.purpose", value: purpose },
  { id: "D-theme", criterion: "ui.theme", value: theme },
];

const names = ["F-Auth", "F-Bookings", "F-Calendar", "F-Notes", "F-Pay", "F-Search", "F-Settings", "F-Stats"];

function checkpoint(): DevPipelineCheckpoint {
  const completed = Object.fromEntries(
    names.map((id) => [id, { completedAt: 1, featurePlan: { featureId: id, tasks: [{ title: id === "F-Settings" ? "Pick the colour theme" : "Save a record" }] }, sealReceipt: {}, workerBriefs: [] }]),
  );
  return {
    schema: "dev-checkpoint@1", projectId: "p", workItemId: "w", decisionsHash: "old", updatedAt: 1, lastFailedStage: null, lastError: null,
    answers: answerMarks(answers("blue")),
    stages: {
      spec_expansion: { completedAt: 1, expandedSpec: { decisions: [{ criterionId: "ui.theme", value: "blue" }], rules: [] } },
      architecture: { accepted: { revisionId: "r1" } },
      planning: { completedAt: 2, completedFeatures: completed },
    },
  } as unknown as DevPipelineCheckpoint;
}

describe("a changed answer (P1)", () => {
  it("keeps the design and seven of eight feature plans when only the colour theme changes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-answer-change-"));
    try {
      const old = checkpoint();
      const change = lookOnlyChange(old, answers("green"))!;
      expect(change).toMatchObject({ redo: ["F-Settings"], kept: 7 });
      saveAtomic(dir, applyLookChange(old, change, "new", answers("green")));
      flushCheckpointWrites();
      const loaded = loadCheckpoint(dir, "w");
      if (!loaded.ok) throw new Error(loaded.reason);
      expect(loaded.checkpoint.decisionsHash).toBe("new");
      expect(loaded.checkpoint.stages.architecture?.accepted).toEqual({ revisionId: "r1" });
      expect(Object.keys(loaded.checkpoint.stages.planning!.completedFeatures!)).toHaveLength(7);
      expect(loaded.checkpoint.stages.spec_expansion?.expandedSpec.decisions[0]).toMatchObject({ value: "green" });
      expect(lookOnlyChange(loaded.checkpoint, answers("green"))).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("plans everything again when the change is about what the app does", () => {
    expect(lookOnlyChange(checkpoint(), answers("blue", "owners book stables"))).toBeNull();
    expect(lookOnlyChange(checkpoint(), answers("green", "owners book stables"))).toBeNull();
  });

  it("says what will be redone and the rough cost", () => {
    const change = lookOnlyChange(checkpoint(), answers("green"))!;
    expect(replanNotice({ change, features: 8, spentMicroUsd: 4_000_000 })).toContain("1 of 8 features");
    expect(replanNotice({ change, features: 8, spentMicroUsd: 4_000_000 })).toContain("up to $0.50");
    expect(replanNotice({ change: null, features: 8, spentMicroUsd: 0 })).not.toContain("$");
  });
});
