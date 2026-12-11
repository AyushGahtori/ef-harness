// covers: B9.2 — the resume reply says what was running and what comes next; it reads the plan and checkpoint only.
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveAtomic, loadCheckpoint, checkpointFile } from "../../src/resume/checkpoint-store.js";
import { emptyPlanSnapshot } from "../../src/pipeline/pipeline-plan-snapshot.js";
import { featureNameList, readResumeFacts, resumeLead, resumeReplyText } from "../../src/resume/resume-reply.js";

const WORK_ITEM = "wi-resume-1";

const features = ["Product catalog", "Onboarding profile", "Checkout", "Search", "Admin", "Reports", "Billing"].map(
  (title, index) => ({ id: `f${index + 1}`, title, dependsOn: [] as string[] }),
);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ef-resume-reply-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fake runtime: the plan snapshot is in meta, and the task count query returns no rows. */
function runtimeWith(planJson: string | null) {
  return {
    projectId: "proj-1",
    workItemId: WORK_ITEM,
    stateDbPath: join(dir, "state.db"),
    phase: "planning",
    stateDb: {
      getMeta: (key: string) => (key === "pipeline_plan_snapshot" ? planJson : null),
      writer: { all: () => [] },
    },
  };
}

function planJson(): string {
  return JSON.stringify({ ...emptyPlanSnapshot(), status: "planning", stage: "planning", features });
}

function saveDoneFeatures(ids: readonly string[]): void {
  const completed: Record<string, unknown> = {};
  for (const id of ids) completed[id] = { featureId: id, planned: true };
  saveAtomic(dir, {
    schema: "dev-checkpoint@1",
    projectId: "proj-1",
    workItemId: WORK_ITEM,
    decisionsHash: "hash-1",
    updatedAt: 1,
    lastFailedStage: null,
    lastError: null,
    stages: { planning: { completedFeatures: completed } },
  } as never);
}

describe("resume reply text", () => {
  it("says how many features are done and which are re-planned", () => {
    const text = resumeReplyText({
      nextStage: "planning",
      label: "Planning (5/7 features cached)",
      cachedFeatureCount: 5,
      totalFeatureCount: 7,
      remainingFeatureTitles: ["Product catalog", "Onboarding profile"],
    });
    expect(text).toBe("Resuming planning: 5 of 7 features done, re-planning Product catalog and Onboarding profile.");
  });

  it("counts the extra features when more than two are re-planned", () => {
    expect(featureNameList(["A", "B", "C"])).toBe("A, B and 1 more");
    expect(featureNameList(["A", "B", "C", "D"])).toBe("A, B and 2 more");
  });

  it("names no features when none is left to plan", () => {
    const text = resumeReplyText({
      nextStage: "planning",
      label: "Planning",
      cachedFeatureCount: 7,
      totalFeatureCount: 7,
      remainingFeatureTitles: [],
    });
    expect(text).toBe("Resuming planning: 7 of 7 features done.");
  });

  it("says where a planning run with no plan yet resumes", () => {
    const text = resumeReplyText({
      nextStage: "planning",
      label: "Planning",
      cachedFeatureCount: 0,
      totalFeatureCount: 0,
      remainingFeatureTitles: [],
    });
    expect(text).toBe("Resuming planning from where it stopped.");
  });

  it("names the stage for any other resume", () => {
    const text = resumeReplyText({
      nextStage: "research",
      label: "Research",
      cachedFeatureCount: 0,
      totalFeatureCount: 0,
      remainingFeatureTitles: [],
    });
    expect(text).toBe("Resuming from research.");
  });
});

describe("resume facts read the plan and checkpoint without writing", () => {
  it("reads 5 of 7 features done and the two left, and writes nothing", () => {
    saveDoneFeatures(["f1", "f2", "f3", "f4", "f5"]);
    const file = checkpointFile(dir, WORK_ITEM);
    const before = readFileSync(file, "utf8");

    const facts = readResumeFacts(runtimeWith(planJson()) as never, false);

    expect(facts.cachedFeatureCount).toBe(5);
    expect(facts.totalFeatureCount).toBe(7);
    expect(facts.remainingFeatureTitles).toEqual(["Reports", "Billing"]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(loadCheckpoint(dir, WORK_ITEM).ok).toBe(true);
  });

  it("the lead sentence is the one the reply uses", () => {
    saveDoneFeatures(["f1", "f2", "f3", "f4", "f5"]);
    expect(resumeLead(runtimeWith(planJson()) as never, false)).toBe(
      "Resuming planning: 5 of 7 features done, re-planning Reports and Billing.",
    );
  });

  it("falls back to the plain sentence when the read fails, so the restart is never held up", () => {
    const broken = {
      ...runtimeWith(null),
      stateDb: {
        getMeta: () => {
          throw new Error("state db closed");
        },
        writer: { all: () => [] },
      },
    };
    expect(resumeLead(broken as never, false)).toBe("Resuming planning from where it stopped.");
    expect(existsSync(join(dir, "state.db"))).toBe(false);
  });
});
