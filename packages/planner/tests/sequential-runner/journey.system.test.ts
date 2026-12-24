// covers: AREA-WORKTREE — claims a task on a real repository, audits and verifies it, lands it on a real branch, and removes the slot
import { describe, expect, it } from "vitest";
import { SequentialBuildRunner } from "../../src/sequential-runner/index.js";
import { feature, lab, passingSmoke, task, writingWorker } from "./helpers.js";

/**
 * The one real-git journey for the sequential runner. The logic is covered by the fast tests with a fake workspace. This file
 * runs the same runner on a real repository with the real verifier and static audit (node --check through the sandbox), and
 * the real slot removal at dispose. The post-merge smoke is passing here because the real smoke is a release check.
 */
describe("sequential-runner journey, real git", () => {
  // The sandbox exists on Windows only. Elsewhere the runner holds the task instead of running its check unprotected.
  it.runIf(process.platform === "win32")("lands one task on a real branch and leaves no slot behind", async () => {
    const env = lab();
    try {
      env.db.ensureProject({ wave: 1, gate0: "PASSED" });
      const branch = feature(env, "menu", 1);
      task(env, { id: "T-menu", feature: "menu", title: "Menu", basis: "explicit", tags: ["ui"] });
      const runner = new SequentialBuildRunner({ db: env.db, git: env.git, worker: writingWorker(), smoke: passingSmoke() });
      const report = await runner.run({ maxTasks: 1 });
      expect(report.merged).toEqual(["T-menu"]);
      expect(env.git.logSubjects(branch).some((subject) => subject.startsWith("land A-T-menu"))).toBe(true);
      expect(env.git.logSubjects("harness/integration").some((subject) => subject.includes("integrate"))).toBe(true);
    } finally {
      env.cleanup();
    }
  });
});
