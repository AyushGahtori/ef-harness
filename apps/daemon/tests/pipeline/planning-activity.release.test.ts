// covers: AREA-PLAN — planning reports each feature, check and plan file, and each task start with its position
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import type { TaskAuthorNode, TaskAuthorPort } from "@ef-harness/planner";
import { activityText, humanizeSlug, type PipelineActivity } from "../../src/pipeline/pipeline-activity.js";
import { observeTaskStarts } from "../../src/pipeline/planning-feature-model.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("planning-activity");
const FAST_PLANNING = {
  skipTaskAuthor: true as const,
  parallelism: { hardwareSlots: 1, providerSlots: 1 },
};

const dirs: string[] = [];
afterEach(() => {
  closeOpenProjectStateDbs();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** Two features, two requirements each: four leaf requirements, the shape of a small real plan. */
function twoFeatureSpecs() {
  const feature = (id: string, title: string) => ({
    id,
    slug: id.toLowerCase().replace(/^f-/, ""),
    title,
    dependsOn: [] as const,
    verticalSlice: true,
    surface: "web" as const,
    writePaths: [`src/${id.toLowerCase()}/store.ts`],
  });
  const requirement = (featureId: string, ordinal: number) => {
    const n = String(ordinal).padStart(3, "0");
    return {
      id: `REQ-${featureId}-${n}`,
      featureId,
      title: `${featureId} behavior ${n}`,
      ears: `When ${featureId} behavior ${n} runs, the store shall persist outcome ${n}.`,
      oracleSketch: `Outcome ${n} is observable.`,
      touches: ["interactive_ui"],
      kind: "ui" as const,
      entryPoint: `role=main[name=${featureId}]`,
      files: [`src/${featureId.toLowerCase()}/behavior-${n}.ts`],
    };
  };
  return {
    features: [feature("F-Profiles", "Horse Profiles"), feature("F-Matches", "Match Inbox")],
    requirements: [requirement("F-Profiles", 1), requirement("F-Profiles", 2), requirement("F-Matches", 1), requirement("F-Matches", 2)],
  };
}

describe("planning reports its progress in plain English", () => {
  it("emits feature lines with the planning order and the check and file steps", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-activity-"));
    dirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const { stateDb, projectId } = stateDbPool.open();
    const lines: PipelineActivity[] = [];

    const planning = new PlanningStage({
      stateDb,
      workspaceDir,
      now: () => 1_700_000_000_000,
      onPipelineActivity: (activity) => lines.push(activity),
    });
    const specs = twoFeatureSpecs();
    const result = await planning.run({
      projectId,
      projectKind: "mobile_web",
      ...specs,
      ...FAST_PLANNING,
    });
    // The fast path (no task author) leaves stand-in leaf tasks, which the completeness gate now blocks (G3). The plan does not
    // pass, so the success-only lines (the passed check and the written files) are not expected here.
    expect(result.ok).toBe(false);

    const features = lines.filter((line) => line.kind === "feature");
    const started = features.filter((line) => line.status === "started");
    const done = features.filter((line) => line.status === "done");
    // Two features, each announced when it starts and again when it is planned, numbered out of two.
    expect(started.map((line) => [line.index, line.total, line.text])).toHaveLength(2);
    expect(started.every((line) => line.total === 2)).toBe(true);
    expect(new Set(started.map((line) => line.index))).toEqual(new Set([1, 2]));
    for (const line of started) {
      expect(line.text).toMatch(/^Planning feature [12] of 2: (Horse Profiles|Match Inbox)$/);
    }
    expect(done).toHaveLength(2);
    for (const line of done) expect(line.text).toMatch(/^Planned feature [12] of 2: (Horse Profiles|Match Inbox)$/);

    const checks = lines.filter((line) => line.kind === "check").map((line) => line.text);
    expect(checks).toContain("Checking the plan: every requirement has a task");
    expect(checks.some((text) => text.startsWith("The plan checks"))).toBe(true);

    // File lines only follow a passing plan; this fixture does not reach one.
    expect(lines.filter((line) => line.kind === "file")).toHaveLength(0);
  }, 120_000);

  it("announces each task at its first model call, with its position out of the total", async () => {
    const started: Array<{ taskId: string; featureId: string }> = [];
    const calls: string[] = [];
    const node = (label: string): TaskAuthorNode => ({
      fork: (key) => node(`${label}/${key}`),
      prime: () => undefined,
      ask: async (_instruction, meta) => {
        calls.push(`${label}:${meta.taskId}`);
        return null;
      },
      repair: async (_violations, meta) => {
        calls.push(`${label}:repair:${meta.taskId}`);
        return null;
      },
    });
    const port: TaskAuthorPort = { open: () => node("root") };
    const observed = observeTaskStarts(port, (taskId, featureId) => started.push({ taskId, featureId }));

    const parent = observed.open({} as never);
    const feature = parent.fork("feature:F-A");
    const meta = (taskId: string) => ({ taskId, featureId: "F-A" });
    await feature.fork("task:t1").ask("write", meta("t1"));
    await feature.fork("task:t1").repair([], meta("t1"));
    await feature.fork("task:t2").ask("write", meta("t2"));
    await feature.fork("task:t2").ask("write", meta("t2"));

    // Each task starts once, at its first call, in call order; the calls themselves pass through unchanged.
    expect(started).toEqual([
      { taskId: "t1", featureId: "F-A" },
      { taskId: "t2", featureId: "F-A" },
    ]);
    expect(calls).toEqual(["root/feature:F-A/task:t1:t1", "root/feature:F-A/task:t1:repair:t1", "root/feature:F-A/task:t2:t2", "root/feature:F-A/task:t2:t2"]);
  });

  it("keeps activity text to one short plain line and turns a slug into words", () => {
    expect(activityText("  Writing   the\noverview\tsection  ")).toBe("Writing the overview section");
    const long = activityText("word ".repeat(80));
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("...")).toBe(true);
    expect(humanizeSlug("auth-security")).toBe("auth security");
    expect(humanizeSlug("flow-browse-deck")).toBe("flow browse deck");
    expect(humanizeSlug("data_flow")).toBe("data flow");
  });
});
