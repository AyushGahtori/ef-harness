// covers: AREA-PLAN — fast planning guards (in-process, ≤2s file budget)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db/state-db/project-state-db.js";
import { buildArchitectureRequirements, buildPlanningInputs } from "../../src/pipeline/pipeline-planning-inputs.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("arch-plan-fast");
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

function bulkProfilePlanningSpecs(count: number) {
  const features = [
    {
      id: "F-Profiles",
      slug: "profiles",
      title: "Horse Profiles",
      dependsOn: [] as const,
      verticalSlice: true,
      surface: "web" as const,
      writePaths: ["src/profiles/store.ts"],
    },
  ];
  const requirements = Array.from({ length: count }, (_, index) => {
    const ordinal = String(index + 1).padStart(3, "0");
    return {
      id: `REQ-BULK-${ordinal}`,
      featureId: "F-Profiles",
      title: `Bulk profile behavior ${ordinal}`,
      ears: `When bulk profile behavior ${ordinal} runs, the profile store shall persist outcome ${ordinal}.`,
      oracleSketch: `Outcome ${ordinal} is observable.`,
      touches: ["interactive_ui"],
      kind: "ui" as const,
      entryPoint: `role=main[name=Profiles]`,
      files: [`src/profiles/bulk-${ordinal}.ts`],
    };
  });
  return { features, requirements };
}

describe("Phases 7 & 8: fast planning guards", () => {
  it("enforces the paperwork budget cap on PlanningStage", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-budget-reject-"));
    dirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const { stateDb, projectId } = stateDbPool.open();

    const planning = new PlanningStage({
      stateDb,
      workspaceDir,
      now: () => 1_700_000_000_000,
    });
    const ht = bulkProfilePlanningSpecs(3);
    const result = await planning.run({
      projectId,
      projectKind: "mobile_web",
      ...ht,
      ...FAST_PLANNING,
      totalBudgetUnits: 1_000n,
      plannedPaperworkUnits: 500_000n,
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe("rejected");
    if (result.ok) return;
    expect(result.reason).toBe("paperwork_budget_exceeded");
  });

  it("refuses instead of emitting an untraceable plan when the planning deadline is blown", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-deadline-"));
    dirs.push(rootDir);
    const workspaceDir = path.join(rootDir, "workspace");
    const { stateDb, projectId } = stateDbPool.open();

    const bulk = bulkProfilePlanningSpecs(12);
    const planning = new PlanningStage({
      stateDb,
      workspaceDir,
      now: () => 1_700_000_000_000,
      planningDeadlineMs: 0,
    });
    const result = await planning.run({
      projectId,
      projectKind: "mobile_web",
      features: bulk.features,
      requirements: bulk.requirements,
      ...FAST_PLANNING,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("planning_deadline_exceeded");
    expect(result.traceability).toBeNull();
    expect(result.compilation).toBeNull();
    expect(result.message).toContain("deadline");
    expect(fs.existsSync(path.join(workspaceDir, ".ef-harness", "plans"))).toBe(false);
  });

  it("marks root features with dependsOn=[] as verticalSlice when F-Auth alphabetically precedes F-Core and compacts matrix cells", () => {
    const expandedSpec = {
      workItemId: "wi-alpha",
      projectId: "horse-tinder",
      title: "Horse Tinder",
      profile: "web_saas" as const,
      decisions: [],
      requirements: [
        { id: "REQ-CORE", text: "Show horse swipe deck", earsText: "When user opens deck, show horses.", basis: "explicit" as const },
        { id: "REQ-SUB", text: "Pay via Stripe", earsText: "When user pays subscription billing.", basis: "proposed" as const },
      ],
      cells: Array.from({ length: 120 }, (_, i) => ({
        cellId: `C-${i}`,
        matrixId: `M0${(i % 4) + 1}`,
        title: `M0${(i % 4) + 1} Subject${i % 6}: action${i}`,
        disposition: "filled" as const,
        earsText: `Rule for Subject${i % 6} action ${i}`,
        basis: "derived" as const,
      })),
      touches: ["interactive_ui" as const],
    };

    const compacted = buildArchitectureRequirements(expandedSpec as never, ["no_payments"]);
    expect(compacted.length).toBeLessThanOrEqual(40);
    expect(compacted.some((r) => /Stripe|subscription/i.test(r.text))).toBe(false);

    const arch = {
      status: "accepted" as const,
      accepted: true as const,
      projectId: "horse-tinder",
      revisionId: "rev-1",
      nodes: [
        { id: "F-Auth", kind: "feature" as const, title: "Authentication", text: "OTP login", status: "active" as const, fields: {} },
        { id: "F-Core", kind: "feature" as const, title: "Swipe Deck", text: "Core swipe deck", status: "active" as const, fields: {} },
      ],
      edges: [{ src: "F-Auth", type: "depends_on" as const, dst: "F-Core" }],
      owners: {},
      wordCount: 100,
      synthesis: {} as never,
      gateReport: {} as never,
      lockedSkeleton: {} as never,
      canvasRevision: null,
    };

    const inputs = buildPlanningInputs(expandedSpec as never, arch);
    const fAuth = inputs.features.find((f) => f.id === "F-Auth");
    const fCore = inputs.features.find((f) => f.id === "F-Core");
    expect(fAuth?.dependsOn).toEqual(["F-Core"]);
    expect(fAuth?.verticalSlice).toBe(false);
    expect(fCore?.verticalSlice).toBe(true);
  });
});