import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { l0Scan, testHealth } from "@ef-harness/brownfield";
import { openProjectStateDb } from "@ef-harness/db";
import {
  StateQuarantinedTestsStore,
  createBaselineTestHealthPort,
  isSkipped,
} from "../../src/brownfield/baseline-test-health.js";
import {
  createExistingKitchenRepo,
} from "../../../../packages/brownfield/tests/helpers/existing-repo-fixture.js";
import { createSemiBuiltVibeApp } from "../../../../packages/brownfield/tests/helpers/semi-built-vibe-app-fixture.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

function stateDb() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-b1-th-"));
  const db = openProjectStateDb({ projectId: "th", rootDir });
  cleanups.push(() => {
    if (!db.isClosed()) db.close();
    fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return { db, rootDir };
}

function scanner(db: ReturnType<typeof stateDb>["db"]) {
  return new l0Scan.BrownfieldL0RepoScanner({
    graph: { upsertObservedNode: () => undefined, listObserved: () => [] },
    meta: { get: (key) => db.getMeta(key), set: (key, value) => db.setMeta(key, value) },
  });
}

/** Stands in for the sandbox and the worktree pool: runs the repo's scripts in the checkout itself. */
function directPorts(root: string) {
  const released: string[] = [];
  const worktrees: testHealth.WorktreeSlotPoolPort = {
    async checkoutIsolated() {
      return { slotId: "slot-1", rootPath: root };
    },
    async release(slotId) {
      released.push(slotId);
    },
  };
  const harness: testHealth.HarnessRunEnginePort = {
    async runInSandbox(slot, argv) {
      const [command, ...args] = argv;
      const result = spawnSync(command ?? "node", args, { cwd: slot.rootPath, encoding: "utf8" });
      return { exitCode: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "", durationMs: 1 };
    },
  };
  return { worktrees, harness, released };
}

describe("baseline test health port", () => {
  it("skips a repo that declares dependencies instead of calling its bare checkout a broken build", async () => {
    const fixture = createSemiBuiltVibeApp();
    cleanups.push(() => fixture.cleanup());
    const { db, rootDir } = stateDb();
    const ports = directPorts(fixture.root);
    const port = createBaselineTestHealthPort({
      projectId: "th",
      stateDb: db,
      workspaceDir: fixture.root,
      worktreeRoot: path.join(rootDir, "wt"),
      scanner: scanner(db),
      ...ports,
    });
    const outcome = await port.run({ repoRoot: fixture.root, baselineCommit: fixture.baselineSha });
    expect(isSkipped(outcome)).toBe(true);
    expect(ports.released).toEqual([]);
  });

  it("runs the repo's own scripts in an isolated checkout and stores the known-failing list in state.db", async () => {
    const fixture = createExistingKitchenRepo({ withDependencies: false, withTests: true });
    cleanups.push(() => fixture.cleanup());
    const { db, rootDir } = stateDb();
    const ports = directPorts(fixture.root);
    const port = createBaselineTestHealthPort({
      projectId: "th",
      stateDb: db,
      workspaceDir: fixture.root,
      worktreeRoot: path.join(rootDir, "wt"),
      scanner: scanner(db),
      ...ports,
    });
    const outcome = await port.run({ repoRoot: fixture.root, baselineCommit: fixture.headSha });
    expect(isSkipped(outcome)).toBe(false);
    if (isSkipped(outcome)) return;
    expect(outcome.baselineCommit).toBe(fixture.headSha);
    expect(outcome.commands.map((command) => command.id)).toEqual(expect.arrayContaining(["typecheck", "build"]));
    expect(outcome.buildBlocked).toBe(false);
    expect(ports.released).toContain("slot-1");
    await expect(new StateQuarantinedTestsStore(db).listAll()).resolves.toEqual([]);
  });

  it("round-trips quarantined tests through state.db", async () => {
    const { db } = stateDb();
    const store = new StateQuarantinedTestsStore(db);
    await store.replaceAll([
      { testId: "orders > exports csv", filePath: "tests/orders.test.ts", errorFingerprint: "abc", baselineCommitSha: "deadbeef", classification: "known_failing" },
    ]);
    await expect(store.listAll()).resolves.toEqual([
      { testId: "orders > exports csv", filePath: "tests/orders.test.ts", errorFingerprint: "abc", baselineCommitSha: "deadbeef", classification: "known_failing" },
    ]);
    await store.replaceAll([]);
    await expect(store.listAll()).resolves.toEqual([]);
  });
});
