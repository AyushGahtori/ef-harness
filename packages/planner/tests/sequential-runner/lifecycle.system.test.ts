// covers: AREA-WORKTREE — runs phase 0, an explicit-first wave, leaves-merged, then wave 2; completes a UI feature with journeys
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SequentialBuildRunner } from "../../src/sequential-runner/runner.js";
import { PostMergeSmokeChecker } from "../../src/sequential-runner/smoke.js";
import type { WaveAdvancementPort, WaveCompileResult } from "../../src/sequential-runner/types.js";
import { discardPlannerStateTemplate, warmPlannerStateTemplate } from "../support/planner-state-template.js";
import { fakeLab, feature, task, writingWorker, type Lab } from "./helpers.js";
import type { FakeWorkspace } from "./fake-workspace.js";

// The real post-merge smoke runs project commands in a checkout (30 s budget). These tests pass a passing smoke so the
// lifecycle logic is what runs; the real smoke is a release check.
// The default verifier and static audit run `node --check` through the sandbox engine (real processes). Fast tests pass
// them through as fakes; the real checks run in the planner journey.
function passingChecks() {
  return {
    verifier: { verify: async () => ({ verdict: "pass", errors: [] }) } as never,
    audit: { audit: async () => ({ pass: true, fingerprint: "", findings: [] }) } as never,
  };
}

function passingSmoke(): PostMergeSmokeChecker {
  return new PostMergeSmokeChecker([{ run: () => ({ ok: true, error: "" }) }]);
}

describe("sequential-runner lifecycle (system core)", () => {
  const envs: Lab[] = [];

  beforeAll(() => {
    warmPlannerStateTemplate();
  });

  afterAll(() => {
    discardPlannerStateTemplate();
  });

  afterEach(() => {
    for (const env of envs.splice(0)) env.cleanup();
  });

  it(
    "runs phase 0, an explicit-first wave, leaves-merged, then wave 2",
    async () => {
      const env = open();
      env.db.ensureProject({ wave: 0, gate0: "PENDING" });
      feature(env, "phase0", 0);
      feature(env, "menu", 1);
      feature(env, "order", 1);
      task(env, { id: "P0", feature: "phase0", title: "Scaffold", basis: "explicit", phase: "phase0" });
      task(env, { id: "T-menu", feature: "menu", title: "Menu list", basis: "explicit", criticalPath: true, tags: ["ui"] });
      task(env, { id: "T-print", feature: "menu", title: "Menu print", basis: "defaulted", dependsOn: ["T-menu"], tags: ["ui"] });
      task(env, { id: "T-order", feature: "order", title: "Place order", basis: "explicit", tags: ["api"] });

      const wave: WaveAdvancementPort = {
        compile({ completedWave }): WaveCompileResult {
          if (completedWave === 1) {
            return {
              status: "compiled",
              features: [{ id: "pay", title: "Pay", wave: 2, branch: "harness/f/pay" }],
              tasks: [
                { id: "T-pay", feature: "pay", title: "Charge", basis: "explicit", criticalPath: true, snapshotId: "snap-T-pay", tags: ["api"] },
                {
                  id: "T-receipt",
                  feature: "pay",
                  title: "Receipt",
                  basis: "defaulted",
                  dependsOn: ["T-pay"],
                  snapshotId: "snap-T-receipt",
                  tags: ["api"],
                },
              ],
            };
          }
          return { status: "final_wave" };
        },
      };
      const runner = new SequentialBuildRunner({ db: env.db, git: env.git, worker: writingWorker(), wave, smoke: passingSmoke(), ...passingChecks() });
      const report = await runner.run();

      expect(report.claimed).toEqual(["P0", "T-menu", "T-order", "T-print", "T-pay", "T-receipt"]);
      expect(report.merged).toEqual(["P0", "T-menu", "T-order", "T-print", "T-pay", "T-receipt"]);
      expect(report.leavesMerged).toEqual(["phase0", "order", "menu", "pay"]);
      expect(report.featureDone).toEqual(["phase0", "order", "menu", "pay"]);
      expect(report.jitWaves).toContain(1);
      expect(report.completionLaunched).toBe(true);
      expect(report.status).toBe("completion_wave_launched");
      expect(env.db.gate0()).toBe("PASSED");
      for (const id of ["phase0", "menu", "order", "pay"]) {
        const row = env.db.raw.prepare("SELECT state FROM feature_runtime WHERE feature = ?").get(id) as { state: string };
        expect(row.state).toBe("DONE");
      }
      const checkpoints = env.db.raw.prepare("SELECT contract_versions, handoff_artifact FROM attempt_checkpoints").all() as Array<{
        contract_versions: string;
        handoff_artifact: string;
      }>;
      expect(checkpoints.length).toBe(6);
      for (const checkpoint of checkpoints) {
        const manifest = JSON.parse(checkpoint.contract_versions) as { sliceSha256: string; tools: string[] };
        expect(manifest.sliceSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(manifest.tools).toEqual(["kb.get_fact", "kb.contract", "kb.code", "harness.run"]);
        expect(checkpoint.handoff_artifact).toContain("harness.run");
      }
      for (const id of report.merged) {
        const receipt = env.db.receiptsFor(id).at(-1);
        expect(receipt?.claimedAt).toBeGreaterThan(0);
        expect(receipt?.briefTokens).toBeGreaterThan(0);
        expect(receipt?.workerTurns).toBe(2);
        expect(receipt?.costMicroUsd).toBe(1_500);
        expect(receipt?.verifierVerdict).toBe("pass");
        expect(receipt?.mergedCommitSha).toMatch(/^[0-9a-f]{40}$/);
        expect(receipt?.smokeMs).toBeGreaterThanOrEqual(0);
        expect(receipt?.staticAudit).toBe("pass");
      }
      expect((env.git as FakeWorkspace).logSubjects("harness/f/menu")).toContain("land A-T-menu-1");
      expect((env.git as FakeWorkspace).logSubjects("harness/integration").some((line) => line.includes("integrate harness/f/menu"))).toBe(true);
      expect((env.git as FakeWorkspace).porcelain()).toBe("");
    }
  );

  it("completes a UI feature with journeys and a CLI feature with none", async () => {
    const env = open();
    env.db.ensureProject({ wave: 1, gate0: "PASSED" });
    feature(env, "menu", 1);
    feature(env, "cli", 1);
    task(env, { id: "T-menu", feature: "menu", title: "Menu", basis: "explicit", tags: ["ui"] });
    task(env, { id: "T-cli", feature: "cli", title: "Cli", basis: "explicit", tags: ["api"] });
    env.db.addJourney("menu", "J-menu");
    const runner = new SequentialBuildRunner({ db: env.db, git: env.git, worker: writingWorker(), smoke: passingSmoke(), ...passingChecks() });
    const report = await runner.run();
    expect(report.merged).toEqual(expect.arrayContaining(["T-menu", "T-cli"]));
    expect(report.featureDone).toEqual(expect.arrayContaining(["menu", "cli"]));
    expect(env.db.journeyCount("menu")).toBeGreaterThan(0);
    expect(env.db.journeyCount("cli")).toBe(0);
  });

  function open(): Lab {
    const env = fakeLab();
    envs.push(env);
    return env;
  }
});

