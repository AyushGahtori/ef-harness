// covers: S2 step 4, S7 step 1. Slow database and git work must not stall the daemon's event loop.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { tempDir } from "@ef-harness/test-kit";
import { afterAll, describe, expect, it } from "vitest";
import { runStartupProbeJob } from "../../src/bootstrap/startup-probe-runner.js";
import { DailyBackupHelper } from "../../src/durable/daily-backup.js";
import { previewDirOf } from "../../src/preview/project-dev-server.js";
import { handleLandingMethod } from "../../src/rpc/landing-rpc.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";

const dirs: string[] = [];
const temp = (name: string): string => {
  const dir = tempDir(name);
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** True when the event loop got a turn before `work` settled. */
async function loopRanDuring<T>(work: () => Promise<T>): Promise<{ readonly ran: boolean; readonly value: T }> {
  let ran = false;
  setImmediate(() => (ran = true));
  const value = await work();
  return { ran, value };
}

/** A worker that stays busy for 300 ms, then answers with `value`. */
function slowWorker(value: unknown): string {
  const file = path.join(temp("ef-slow-worker"), "worker.mjs");
  fs.writeFileSync(
    file,
    `import { parentPort } from "node:worker_threads";\nAtomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);\nparentPort.postMessage({ ok: true, value: ${JSON.stringify(value)} });\n`,
  );
  return file;
}

function repoWithCommit(): string {
  const repo = temp("ef-off-loop-repo");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { windowsHide: true });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@local.invalid", "commit", "-q", "-m", "start");
  return repo;
}

describe("slow work runs beside the event loop", () => {
  it("the daily database copy runs on a worker", async () => {
    const db = path.join(temp("ef-off-loop-db"), "global.db");
    fs.writeFileSync(db, "");
    const helper = new DailyBackupHelper({
      globalDbPath: db,
      globalBackupsDir: path.join(path.dirname(db), "backups"),
      listActiveStateDbs: () => [],
      workerFile: slowWorker({ created: true, path: "from-worker", pruned: [] }),
    });
    const { ran, value } = await loopRanDuring(async () => await helper.runOnce());
    expect(value.global?.path).toBe("from-worker");
    expect(ran).toBe(true);
  });

  it("the m1 database check job answers from a worker", async () => {
    const workerFile = slowWorker({ degraded: null, logs: [] });
    const { ran } = await loopRanDuring(() => runStartupProbeJob({ job: "heal-m1", databasePath: "unused" }, { workerFile }));
    expect(ran).toBe(true);
  });

  it("landing.status reads git beside the loop", async () => {
    const repo = repoWithCommit();
    const runtime = { projectId: "p1", workspaceDir: repo, stateDbPath: path.join(temp("ef-off-loop-data"), "state.db") } as unknown as ActiveProjectRuntime;
    const { ran, value } = await loopRanDuring(async () => {
      const handled = handleLandingMethod("landing.status", {}, { project: async () => runtime, publish: () => undefined, building: () => false });
      if (!handled.handled) throw new Error("not handled");
      return (await handled.result) as Record<string, unknown>;
    });
    expect(value).toMatchObject({ targetBranch: "main", unlandedCommits: 0 });
    expect(ran).toBe(true);
  });

  it("the preview folder is worked out beside the loop", async () => {
    const repo = repoWithCommit();
    const { ran, value } = await loopRanDuring(async () => await previewDirOf(repo, temp("ef-off-loop-preview")));
    expect(value).toBe(repo);
    expect(ran).toBe(true);
  });
});
