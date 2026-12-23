import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CombinedRegressionGate } from "../../src/merge-queue/gate.js";
import { gitOk, revParse } from "../../src/merge-queue/git.js";
import { write } from "./support.js";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the merge check runs a feature script with the same imports as the task checks", () => {
  it("loads a .js name for a .ts file, an extensionless import and a path alias", async () => {
    root = mkdtempSync(path.join(tmpdir(), "ef-gate-imports-"));
    const repo = path.join(root, "work");
    write(repo, "tsconfig.base.json", "{}\n");
    write(repo, "jsconfig.json", '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }\n');
    write(repo, "src/sum.ts", "export const sum = (a: number, b: number): number => a + b;\n");
    write(repo, "src/two.ts", "export const two = 2;\n");
    write(repo, "src/styles.css", "body {}\n");
    write(
      repo,
      "features/F-sum/journey.test.mjs",
      'import { sum } from "../../src/sum.js";\nimport { two } from "@/two";\nimport "../../src/styles.css";\nif (sum(two, two) !== 4) process.exit(1);\n',
    );
    write(repo, "features/F-bad/journey.test.mjs", 'import "../../src/missing.js";\n');
    gitOk(repo, ["init", "--initial-branch=main"]);
    gitOk(repo, ["add", "-A"]);
    gitOk(repo, ["commit", "-m", "base"]);
    const sha = revParse(repo, "HEAD");
    const gate = new CombinedRegressionGate({ evidenceRoot: path.join(root, "evidence") });
    try {
      const result = await gate.run({ repo, worktree: repo, baseSha: sha, headSha: sha });
      const failed = result.failingChecks.filter((check) => check.step === "journey");
      // Only the script that really is broken fails.
      expect(failed.map((check) => check.owners[0])).toEqual(["F-bad"]);
      expect(failed[0]?.trace).toContain("missing");
    } finally {
      gate.close();
    }
  }, 120_000);
});

describe("the merge check runs the planned journeys of the features it has", () => {
  it("leaves a feature that is not merged yet alone, and one whose journey needs the started app", async () => {
    root = mkdtempSync(path.join(tmpdir(), "ef-gate-journeys-"));
    const repo = path.join(root, "work");
    write(repo, "features/F-built/journey.test.mjs", "process.exit(0);\n");
    write(repo, "features/F-page/journey.test.mjs", 'console.error("APP_BASE_URL is not set, so the app cannot be reached");\nprocess.exitCode = 1;\n');
    write(repo, "features/F-later/journey.test.mjs", 'import "../../src/later.js";\n');
    gitOk(repo, ["init", "--initial-branch=main"]);
    gitOk(repo, ["add", "-A"]);
    gitOk(repo, ["commit", "-m", "base"]);
    for (const id of ["F-page", "F-built"]) gitOk(repo, ["commit", "--allow-empty", "-m", `Merge ${id}\n\nEF-Feature: ${id}`]);
    const sha = revParse(repo, "HEAD");
    const gate = new CombinedRegressionGate({ evidenceRoot: path.join(root, "evidence") });
    try {
      const result = await gate.run({ repo, worktree: repo, baseSha: sha, headSha: sha });
      expect(result.failingChecks.filter((check) => check.step === "journey")).toEqual([]);
      expect(result.coveredFeatureIds).toEqual(["F-built", "F-page"]);
    } finally {
      gate.close();
    }
  }, 120_000);
});
