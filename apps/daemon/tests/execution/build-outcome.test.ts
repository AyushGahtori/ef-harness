// covers: AREA-EXEC — build termination clears active task states so stopped/failed builds leave no ghost live tasks
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openProjectStateDb, type ProjectStateDb } from "@ef-harness/db/state-db/project-state-db.js";
import { releaseRemainingInFlightTasks, settleBuild, settleBuildFailure } from "../../src/execution/build-outcome.js";
import type { BuildCoordinator, BuildRunResult } from "../../src/execution/build-coordinator.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";

describe("build-outcome termination hygiene", () => {
  let rootDir = "";
  let stateDb: ProjectStateDb;

  beforeAll(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-outcome-"));
    stateDb = openProjectStateDb({ projectId: `outcome-${String(process.pid)}`, rootDir, appVersion: "0.0.0" });
    stateDb.writer.run("INSERT INTO change_sets(id, rev, origin, author, created_at) VALUES ('CS-1', 1, 'kernel', 'test', 0)");
    for (const id of ["T-1", "T-2", "T-3"] as const) {
      stateDb.writer.run(
        `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, change_set, created_rev, updated_rev)
         VALUES ('${id}', 'task', 1, 'h-${id}', 'Task ${id}', '', '{}', 'CS-1', 1, 1)`,
      );
    }
    stateDb.writer.run(
      `INSERT INTO task_runtime(task, feature, state, level, epoch, holder_attempt, submission_pending, updated_rev)
       VALUES ('T-1', 'F-1', 'CODING', 'Mid', 1, NULL, 1, 1),
              ('T-2', 'F-1', 'STATIC_AUDIT', 'Mid', 1, NULL, 1, 1),
              ('T-3', 'F-1', 'MERGED_TO_FEATURE', 'Mid', 1, NULL, 0, 1)`,
    );
    stateDb.writer.run(
      `INSERT INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, base_commit, state, started_at)
       VALUES ('att-1', 'T-1', 1, 1, 1, 'worker-loop', 'deepseek-flash', 'deepseek', 'abc', 'running', 0),
              ('att-2', 'T-2', 1, 1, 1, 'worker-loop', 'deepseek-flash', 'deepseek', 'abc', 'running', 0)`,
    );
  });

  beforeEach(() => {
    stateDb.writer.run("UPDATE task_runtime SET state = 'CODING', holder_attempt = 'att-1', submission_pending = 1 WHERE task = 'T-1'");
    stateDb.writer.run("UPDATE task_runtime SET state = 'STATIC_AUDIT', holder_attempt = 'att-2', submission_pending = 1 WHERE task = 'T-2'");
    stateDb.writer.run("UPDATE task_runtime SET state = 'MERGED_TO_FEATURE', holder_attempt = NULL, submission_pending = 0 WHERE task = 'T-3'");
  });

  afterAll(() => {
    stateDb.close();
    fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("transitions failed in-flight tasks to EXHAUSTED and resets remaining active tasks to READY on failed build", () => {
    const phases: string[] = [];
    const self = {
      step: "coding",
      stopReason: null,
      opts: { projectRuntime: { setPhase: (phase: string) => phases.push(phase) } },
      emit: () => undefined,
    } as unknown as BuildCoordinator;
    const runtime = { projectId: "p-1", stateDb } as unknown as ActiveProjectRuntime;
    const result: BuildRunResult = {
      status: "failed",
      runtimeMode: "worker-loop",
      fallbackActive: false,
      acceptedTaskIds: ["T-3"],
      failedTaskIds: ["T-1"],
      heldTaskIds: [],
      integrationCommits: {},
      gate0Result: null,
      finalAudit: { ran: false, runId: null, reason: "failed" },
      message: "Build finished with 1 failed task(s).",
    };

    settleBuild(self, runtime, result);

    const rows = stateDb.writer
      .prepare("SELECT task, state, holder_attempt, submission_pending FROM task_runtime ORDER BY task")
      .all() as Array<{ task: string; state: string; holder_attempt: string | null; submission_pending: number }>;
    expect(phases).toEqual(["stopped"]);
    expect(rows).toEqual([
      { task: "T-1", state: "EXHAUSTED", holder_attempt: null, submission_pending: 0 },
      { task: "T-2", state: "READY", holder_attempt: null, submission_pending: 0 },
      { task: "T-3", state: "MERGED_TO_FEATURE", holder_attempt: null, submission_pending: 0 },
    ]);
  });

  it("clears all active task states when a build throws unexpectedly", () => {
    const phases: string[] = [];
    const events: unknown[] = [];
    const self = {
      step: "coding",
      stopReason: null,
      opts: { projectRuntime: { setPhase: (phase: string) => phases.push(phase) } },
      emit: (batch: unknown[]) => events.push(...batch),
    } as unknown as BuildCoordinator;
    const runtime = { projectId: "p-1", stateDb } as unknown as ActiveProjectRuntime;

    settleBuildFailure(self, runtime, new Error("boom"));

    const rows = stateDb.writer
      .prepare("SELECT task, state, holder_attempt, submission_pending FROM task_runtime ORDER BY task")
      .all() as Array<{ task: string; state: string; holder_attempt: string | null; submission_pending: number }>;
    expect(phases).toEqual(["stopped"]);
    expect(events).toHaveLength(1);
    expect(rows).toEqual([
      { task: "T-1", state: "READY", holder_attempt: null, submission_pending: 0 },
      { task: "T-2", state: "READY", holder_attempt: null, submission_pending: 0 },
      { task: "T-3", state: "MERGED_TO_FEATURE", holder_attempt: null, submission_pending: 0 },
    ]);
  });

  it("releaseRemainingInFlightTasks leaves accepted/merged rows untouched", () => {
    releaseRemainingInFlightTasks(stateDb, ["T-3"]);
    const t3 = stateDb.writer.prepare("SELECT state FROM task_runtime WHERE task = 'T-3'").get() as { state: string };
    expect(t3.state).toBe("MERGED_TO_FEATURE");
  });
});
