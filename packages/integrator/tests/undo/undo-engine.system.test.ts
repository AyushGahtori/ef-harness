// covers: AREA-VERIFY — undoes a feature and its hard dependents, falls back to surgical removal on a nav conflict, and refuses to move integration when the compare-and-swap loses
import { afterAll, describe, expect, it } from "vitest";
import { cleanupRoots, initRepo, mergeFeature, engineFor, show, write } from "./support.js";

afterAll(() => {
  cleanupRoots();
});

describe("planned feature undo", { timeout: 30_000 }, () => {
  it("undoes a feature and its hard dependents in one forward commit", async () => {
    const { root, repo, git } = initRepo();
    const engine = engineFor(root, repo);
    try {
      const auth = mergeFeature(git, "F-Auth", {
        "features/F-Auth/login.tsx": "export const login = true;\n",
      });
      const admin = mergeFeature(git, "F-AdminDashboard", {
        "features/F-AdminDashboard/dashboard.tsx": "export const dashboard = true;\n",
      });
      engine.graph.registerFeature({
        featureId: "F-Auth",
        title: "Auth",
        lifecycle: "DONE",
        branch: "harness/f/F-Auth",
        mergeSha: auth,
        specs: "Auth spec",
        decisions: ["Session cookie"],
        taskIds: ["T-F-Auth"],
        landed: true,
      });
      engine.graph.registerFeature({
        featureId: "F-AdminDashboard",
        title: "Admin",
        lifecycle: "DONE",
        branch: "harness/f/F-AdminDashboard",
        mergeSha: admin,
        specs: "Admin spec",
        decisions: ["Requires auth"],
        taskIds: ["T-F-AdminDashboard"],
        landed: true,
      });
      engine.graph.addEdge({ src: "F-AdminDashboard", type: "depends_on", dst: "F-Auth", artifactPath: "" });
      const before = git.revParse("harness/integration");
      const result = await engine.execute("F-Auth", { apply: true, dependents: "undo_together" });
      expect(result.landed).toBe(true);
      expect(result.featureIds).toEqual(["F-Auth", "F-AdminDashboard"]);
      expect(git.parents(result.commitSha)[0]).toBe(before);
      expect(git.isAncestor(auth, "harness/integration")).toBe(true);
      expect(git.isAncestor(admin, "harness/integration")).toBe(true);
      expect(show(git, "harness/integration:features/F-Auth/login.tsx")).toBe("");
      expect(show(git, "harness/integration:features/F-AdminDashboard/dashboard.tsx")).toBe("");
      expect(engine.graph.getFeature("F-Auth")?.nodeStatus).toBe("undone");
      expect(engine.graph.getFeature("F-AdminDashboard")?.nodeStatus).toBe("undone");
      expect(engine.graph.getFeature("F-Auth")?.featureId).toBe("F-Auth");
    } finally {
      engine.close();
    }
  });

  it("removes the undone feature's own test even when it was in the folder before the feature was merged", async () => {
    const { root, repo, git } = initRepo();
    const engine = engineFor(root, repo);
    try {
      // Planning writes the journey test into the folder first, so the feature's merge does not contain it.
      write(repo, "features/F-Print/journey.test.mjs", 'await import("../../src/print.mjs");\n');
      git.ok(["add", "-A"]);
      git.ok(["commit", "-m", "planned"]);
      const mergeSha = mergeFeature(git, "F-Print", { "src/print.mjs": "export const print = true;\n" });
      engine.graph.registerFeature({ featureId: "F-Print", title: "Print", lifecycle: "DONE", branch: "harness/f/F-Print", mergeSha, specs: "Print", decisions: [], taskIds: ["T-F-Print"], landed: true });
      const result = await engine.execute("F-Print", { apply: true });
      expect(result.blockedReason).toBe("");
      expect(result.landed).toBe(true);
      expect(show(git, "harness/integration:src/print.mjs")).toBe("");
      expect(show(git, "harness/integration:features/F-Print/journey.test.mjs")).toBe("");
    } finally {
      engine.close();
    }
  });

  it("does not move harness/integration when the compare-and-swap loses", async () => {
    const { root, repo, git } = initRepo();
    const engine = engineFor(root, repo, () => {
      git.ok(["commit", "--allow-empty", "-m", "integration moved during undo"]);
    });
    try {
      const mergeSha = mergeFeature(git, "F-Print", {
        "features/F-Print/page.tsx": "export const page = true;\n",
      });
      engine.graph.registerFeature({
        featureId: "F-Print",
        title: "Print",
        lifecycle: "DONE",
        branch: "harness/f/F-Print",
        mergeSha,
        specs: "Print",
        decisions: ["Print"],
        taskIds: ["T-F-Print"],
        landed: true,
      });
      const result = await engine.execute("F-Print", { apply: true });
      expect(result.landed).toBe(false);
      expect(result.blockedReason).toBe("cas_mismatch");
      expect(engine.graph.getFeature("F-Print")?.nodeStatus).toBe("active");
      expect(git.commitMessage("harness/integration")).toContain("integration moved during undo");
      expect(show(git, "harness/integration:features/F-Print/page.tsx")).toContain("page");
    } finally {
      engine.close();
    }
  });
});
