import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { l0Scan, repoProfile } from "@ef-harness/brownfield";
import type { CommandRunner } from "@ef-harness/planner";
import { RepoBaselineRunner } from "../../src/brownfield/repo-baseline-runner.js";
import { createExistingKitchenRepo } from "../../../../packages/brownfield/tests/helpers/existing-repo-fixture.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Really runs the repo's own scripts, so the test proves the argv the runner builds works. */
const spawnRunner: CommandRunner = {
  async run(request, cwd) {
    const started = Date.now();
    const [file, ...args] = request.argv;
    const result = spawnSync(file ?? "node", args, { cwd, encoding: "utf8", windowsHide: true });
    return {
      exitCode: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      durationMs: Date.now() - started,
    };
  },
};

function kitchen(options: { withDependencies: boolean }) {
  const fixture = createExistingKitchenRepo({ withTests: true, withDependencies: options.withDependencies });
  cleanups.push(() => fixture.cleanup());
  return fixture;
}

function profileOf(root: string): repoProfile.RepoProfile {
  return repoProfile.deriveRepoProfile(new l0Scan.BrownfieldL0RepoScanner().scan({ repoRoot: root, useCache: false }));
}

function commitAll(root: string, message: string): void {
  execSync(`git add -A && git commit -q -m "${message}"`, { cwd: root, stdio: "ignore", windowsHide: true });
}

const byId = (report: Awaited<ReturnType<RepoBaselineRunner["run"]>>) =>
  Object.fromEntries(report.results.map((item) => [item.id, item]));

describe("RepoBaselineRunner runs the repo's own scripts (F-SB-07, F-SB-11)", () => {
  it("passes a healthy repo and keeps its failing lint advisory", async () => {
    const fixture = kitchen({ withDependencies: false });
    const runner = new RepoBaselineRunner({ commands: spawnRunner, profile: profileOf(fixture.root) });
    const results = byId(await runner.run(fixture.root));
    expect(results.typecheck).toMatchObject({ status: "pass", preExisting: false });
    expect(results.build).toMatchObject({ status: "pass", preExisting: false });
    expect(results.test).toMatchObject({ status: "pass", preExisting: false });
    expect(results.lint).toMatchObject({ status: "fail", advisory: true });
  });

  it("calls a build that already failed on the baseline commit pre-existing", async () => {
    const fixture = kitchen({ withDependencies: false });
    fs.writeFileSync(path.join(fixture.root, "scripts/build.mjs"), "process.exit(2);\n");
    commitAll(fixture.root, "break build");
    const runner = new RepoBaselineRunner({ commands: spawnRunner, profile: profileOf(fixture.root) });
    const results = byId(await runner.run(fixture.root));
    expect(results.build).toMatchObject({ status: "fail", preExisting: true });
    expect(results.typecheck).toMatchObject({ status: "pass" });
  });

  it("treats a build that only the new work broke as a regression", async () => {
    const fixture = kitchen({ withDependencies: false });
    const profile = profileOf(fixture.root);
    fs.writeFileSync(path.join(fixture.root, "scripts/build.mjs"), "process.exit(2);\n");
    const runner = new RepoBaselineRunner({ commands: spawnRunner, profile });
    const results = byId(await runner.run(fixture.root));
    expect(results.build).toMatchObject({ status: "fail", preExisting: false });
  });

  it("reports nothing runnable, not a failure, when dependencies are not installed yet", async () => {
    const fixture = kitchen({ withDependencies: true });
    const runner = new RepoBaselineRunner({ commands: spawnRunner, profile: profileOf(fixture.root) });
    const report = await runner.run(fixture.root);
    expect(report.results).toEqual([]);
    expect(report.skipped?.map((item) => item.id)).toEqual(expect.arrayContaining(["typecheck", "build", "test"]));
  });
});
