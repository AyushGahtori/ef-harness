// covers: AREA-WORKTREE — rolls a broken barrel back to the pre-merge sha and opens hint 1
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SequentialBuildRunner } from "../../src/sequential-runner/index.js";
import { feature, lab, task, writingWorker, type Lab } from "./helpers.js";

/**
 * Release check: the post-merge smoke runs a real TypeScript barrel typecheck (TS2307) and rolls the merge back. It needs a
 * real tsc run, so it is not in the system budget. It runs with the release gate.
 */
// Runs commands in the Windows sandbox. Other systems have none, so there EF holds the task instead of running it.
const onWindows = it.runIf(process.platform === "win32");

describe("sequential-runner barrel rollback, release", () => {
  const envs: Lab[] = [];

  afterEach(() => {
    for (const env of envs.splice(0)) env.cleanup();
  });

  function open(): Lab {
    const env = lab();
    envs.push(env);
    return env;
  }

  onWindows("rolls a broken barrel back to the pre-merge sha and opens hint 1", async () => {
    const env = open();
    env.db.ensureProject({ wave: 0, gate0: "PASSED" });
    const branch = feature(env, "barrel", 1);
    task(env, { id: "T-barrel", feature: "barrel", title: "Barrel", basis: "explicit", tags: ["ui"] });
    const original = env.git.head(branch);
    const runner = new SequentialBuildRunner({
      db: env.db,
      git: env.git,
      worker: writingWorker((context) => {
        const file = path.join(context.worktree, "src", "index.ts");
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const body = context.hintStep < 1 ? 'export { missing } from "./missing.js";\n' : "export const ready = 1;\n";
        fs.writeFileSync(file, body, "utf8");
        return null;
      }),
    });
    const report = await runner.run();
    const rollback = report.events.find((event) => event.phase === "SMOKE_ROLLBACK");
    expect(rollback?.detail).toContain("TS2307: Cannot find module './missing.js'");
    expect(rollback?.featureSha).toBe(original);
    expect(env.git.head(`${branch}^`)).toBe(original);
    expect(env.git.logSubjects(branch)).not.toContain("land A-T-barrel-1");
    expect(env.git.logSubjects(branch)).toContain("land A-T-barrel-2");
    const second = env.db.checkpointJson("A-T-barrel-2");
    expect(second).toContain("Hint 1:");
    expect(second).toContain("TS2307");
    expect(report.merged).toEqual(["T-barrel"]);
    expect(env.db.ladderStep("T-barrel")).toBe(1);
  });
});
