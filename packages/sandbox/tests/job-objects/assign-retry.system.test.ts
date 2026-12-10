// covers: AREA-SANDBOX — reports a child that already exited as process_exited instead of a raw helper failure
import { tempDir } from "@ef-harness/test-kit";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CapturingLogger, SqliteProjectStateDb, WindowsJobManager, type JobLimits } from "../../src/job-objects/index.js";

const describeWindows = describe.skipIf(process.platform !== "win32");

/*
 * The runtime spawns foreign runtimes itself and then assigns them by pid. A child can exit before it joins, and a job
 * with a full active-process limit refuses the join until a member exits. Both must be deterministic, not a raw helper
 * failure: an exited child is `process_exited`, and a full quota is retried while a member is still alive.
 */
describeWindows("assignProcess when the child races the job", () => {
  it("reports a child that already exited as process_exited instead of a raw helper failure", async () => {
    await withManager(async (manager) => {
      const job = await manager.createJob({ name: "assign-exited", kind: "environment", limits: LIMITS(8) });
      const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
      await onceExit(child);
      await expect(manager.assignProcess(job, child.pid as number)).rejects.toMatchObject({ code: "process_exited" });
    });
  });

  it("never surfaces a raw join failure for a burst of children that exit during assignment", async () => {
    await withManager(async (manager) => {
      const job = await manager.createJob({ name: "assign-burst", kind: "environment", limits: LIMITS(2) });
      const outcomes: string[] = [];
      const children: ChildProcess[] = [];
      for (let index = 0; index < 30; index += 1) {
        const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
        children.push(child);
        try {
          await manager.assignProcess(job, child.pid as number);
          outcomes.push("ok");
        } catch (error) {
          outcomes.push((error as { code?: string }).code ?? "unknown");
        }
      }
      await Promise.all(children.map((child) => onceExit(child)));
      expect(outcomes.filter((outcome) => outcome !== "ok" && outcome !== "process_exited")).toEqual([]);
    });
  });

  it("admits a spawn into a full job once an existing member exits, not a raw join failure", async () => {
    await withManager(async (manager) => {
      const job = await manager.createJob({ name: "spawn-full", kind: "environment", limits: LIMITS(2) });
      const sleeper = ["-e", "setTimeout(() => {}, 60000)"];
      const first = await manager.spawnInJob(job, { file: process.execPath, args: sleeper, environment: "assign-test", role: "child" });
      await manager.spawnInJob(job, { file: process.execPath, args: sleeper, environment: "assign-test", role: "child" });
      const admitted = manager.spawnInJob(job, { file: process.execPath, args: sleeper, environment: "assign-test", role: "child" });
      setTimeout(() => {
        try {
          process.kill(first.pid, "SIGKILL");
        } catch {
          // already gone
        }
      }, 300);
      await expect(admitted).resolves.toMatchObject({ pid: expect.any(Number) });
    });
  });

  it("never surfaces a raw join failure for a concurrent burst of spawns into a limit-2 job", async () => {
    await withManager(async (manager) => {
      const job = await manager.createJob({ name: "spawn-burst", kind: "environment", limits: LIMITS(2) });
      const quick = ["-e", "setTimeout(() => {}, 150)"];
      const spawns = Array.from({ length: 6 }, () => manager.spawnInJob(job, { file: process.execPath, args: quick, environment: "assign-test", role: "child" }));
      await expect(Promise.all(spawns)).resolves.toHaveLength(6);
    });
  });

  it("admits a child into a full job once an existing member exits", async () => {
    await withManager(async (manager) => {
      const job = await manager.createJob({ name: "assign-full", kind: "environment", limits: LIMITS(2) });
      const first = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
      const second = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
      const third = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
      try {
        await manager.assignProcess(job, first.pid as number);
        await manager.assignProcess(job, second.pid as number);
        const admitted = manager.assignProcess(job, third.pid as number);
        setTimeout(() => first.kill(), 300);
        await expect(admitted).resolves.toMatchObject({ pid: third.pid });
      } finally {
        for (const child of [first, second, third]) child.kill();
      }
    });
  });
});

function LIMITS(activeProcessLimit: number): JobLimits {
  return { memoryBytes: 256 * 1024 * 1024, activeProcessLimit };
}

function onceExit(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", () => resolve());
  });
}

async function withManager(fn: (manager: WindowsJobManager) => Promise<void>): Promise<void> {
  const dir = tempDir("assign-retry");
  const db = new SqliteProjectStateDb(path.join(dir, "state.db"));
  const manager = new WindowsJobManager({ registry: db, logger: new CapturingLogger() });
  try {
    await fn(manager);
  } finally {
    await manager.dispose();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
}
