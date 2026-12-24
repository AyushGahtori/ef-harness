/** BuildCoordinator: state.db reads and writes for tasks, attempts, holds and control meta. */

import { linkFeatures } from "./feature-order.js";
import type { ProjectStateDb } from "@ef-harness/db";
import { sha256Hex } from "@ef-harness/verifier";
import type { BuildCoordinator } from "./build-coordinator.js";
import {
  META_BUILD_CONTROL,
  type PlannedTaskRow,
  sqlAll,
  sqlRun,
} from "./build-coordinator-support.js";
import { readLeftOut } from "./held-tasks.js";

export function loadWaveTasks(
  self: BuildCoordinator,
  db: ProjectStateDb,
  options: { readonly includeLeftOut?: boolean } = {},
): PlannedTaskRow[] {
  // B7: ensure active task nodes without a task_runtime row (such as final wiring task FI-APP) get a READY record.
  if (db.mode !== "readonly") {
    const orphanTasks = sqlAll(
      db,
      `SELECT n.id AS task_id, n.feature AS feature_id, n.fields AS fields, n.updated_rev AS updated_rev
         FROM nodes n
         LEFT JOIN task_runtime tr ON tr.task = n.id
        WHERE n.kind = 'task' AND n.status = 'active' AND tr.task IS NULL`,
    ) as Array<{ task_id?: unknown; feature_id?: unknown; fields?: unknown; updated_rev?: unknown }>;
    for (const orphan of orphanTasks) {
      if (typeof orphan.task_id !== "string") continue;
      let isPhase0 = false;
      let level = "Senior";
      if (typeof orphan.fields === "string") {
        try {
          const parsed = JSON.parse(orphan.fields) as Record<string, unknown>;
          if (parsed.band === "phase0" || parsed.phase === "phase0") isPhase0 = true;
          if (typeof parsed.level === "string" && parsed.level.length > 0) level = parsed.level;
        } catch {
          // Ignore malformed fields JSON.
        }
      }
      if (isPhase0) continue;
      const featureId = typeof orphan.feature_id === "string" && orphan.feature_id.length > 0 ? orphan.feature_id : "app-integration";
      const updatedRev = typeof orphan.updated_rev === "number" ? orphan.updated_rev : 0;
      try {
        sqlRun(
          db,
          `INSERT OR IGNORE INTO task_runtime (task, feature, state, level, epoch, submission_pending, updated_rev) VALUES (?, ?, 'READY', ?, 0, 0, ?)`,
          [orphan.task_id, featureId, level, updatedRev],
        );
      } catch {
        // Fallback for older test schemas that use (task, feature, state, level, attempts, updated_at).
        try {
          sqlRun(
            db,
            `INSERT OR IGNORE INTO task_runtime (task, feature, state, level, attempts, updated_at) VALUES (?, ?, 'READY', ?, 0, ?)`,
            [orphan.task_id, featureId, level, self.now()],
          );
        } catch {
          // Ignore incompatible minimal schema.
        }
      }
    }
  }

  const rows = sqlAll(
    db,
    `SELECT tr.task AS task_id, tr.feature AS feature_id, tr.state AS state, tr.level AS level,
            n.title AS title, n.fields AS fields
       FROM task_runtime tr
       JOIN nodes n ON n.id = tr.task
      WHERE n.kind = 'task' AND n.status = 'active'
      ORDER BY tr.task ASC`,
  ) as Array<{
    task_id?: unknown;
    feature_id?: unknown;
    state?: unknown;
    level?: unknown;
    title?: unknown;
    fields?: unknown;
  }>;

  const depRows = sqlAll(
    db,
    `SELECT src, dst FROM edges WHERE type = 'depends_on' AND valid_to_rev IS NULL`,
  ) as Array<{ src?: unknown; dst?: unknown }>;
  const depsMap = new Map<string, string[]>();
  for (const row of depRows) {
    if (typeof row.src === "string" && typeof row.dst === "string") {
      const list = depsMap.get(row.src) ?? [];
      list.push(row.dst);
      depsMap.set(row.src, list);
    }
  }

  const reqRows = sqlAll(
    db,
    `SELECT src, dst FROM edges WHERE type IN ('implements','obeys','handles_edge_case') AND valid_to_rev IS NULL`,
  ) as Array<{ src?: unknown; dst?: unknown }>;
  const reqMap = new Map<string, string[]>();
  for (const row of reqRows) {
    if (typeof row.src === "string" && typeof row.dst === "string") {
      const list = reqMap.get(row.src) ?? [];
      list.push(row.dst);
      reqMap.set(row.src, list);
    }
  }

  // A task the person left out is not built, counted or waited for.
  const leftOut = options.includeLeftOut ? new Set<string>() : readLeftOut(db);
  const tasks: PlannedTaskRow[] = [];
  for (const row of rows) {
    if (typeof row.task_id !== "string" || leftOut.has(row.task_id)) continue;
    let writeScope: string[] = [];
    let isPhase0 = false;
    let surface: string | null = null;
    let changes: string[] = [];
    if (typeof row.fields === "string") {
      try {
        const parsed = JSON.parse(row.fields) as Record<string, unknown>;
        if (Array.isArray(parsed.write_scope)) {
          writeScope = parsed.write_scope.filter((x): x is string => typeof x === "string");
        } else if (Array.isArray(parsed.writeScope)) {
          writeScope = parsed.writeScope.filter((x): x is string => typeof x === "string");
        }
        if (parsed.band === "phase0" || parsed.phase === "phase0") isPhase0 = true;
        if (typeof parsed.surface === "string") surface = parsed.surface;
        if (Array.isArray(parsed.user_changes)) changes = parsed.user_changes.filter((x): x is string => typeof x === "string");
      } catch {
        // Ignore malformed node fields JSON.
      }
    }
    if (isPhase0) continue;
    tasks.push({
      taskId: row.task_id,
      featureId: typeof row.feature_id === "string" ? row.feature_id : "feature",
      title: typeof row.title === "string" ? row.title : row.task_id,
      level: typeof row.level === "string" ? row.level : "L1",
      state: typeof row.state === "string" ? row.state : "READY",
      writeScope,
      dependsOn: (depsMap.get(row.task_id) ?? []).filter((dep) => !leftOut.has(dep)),
      implementsRequirementIds: reqMap.get(row.task_id) ?? [],
      surface,
      changes,
    });
  }
  // Ensure final full-application wiring task (FI-APP) runs strictly after all other tasks if it has no explicit edges.
  const otherTaskIds = tasks.filter((t) => t.taskId.toUpperCase() !== "FI-APP").map((t) => t.taskId);
  if (otherTaskIds.length > 0) {
    return linkFeatures(tasks, depsMap).map((task) =>
      task.taskId.toUpperCase() === "FI-APP" && task.dependsOn.length === 0
        ? { ...task, dependsOn: otherTaskIds }
        : task,
    );
  }
  return tasks;
}

/** The setup step does the phase zero tasks itself, so their rows must not stay waiting once it has passed. */
export function markSetupTasksDone(db: ProjectStateDb): void {
  if (db.mode === "readonly") return;
  sqlRun(
    db,
    `UPDATE task_runtime SET state = 'MERGED_TO_FEATURE'
      WHERE state = 'READY' AND task IN (SELECT id FROM nodes WHERE kind = 'task' AND json_extract(fields, '$.band') = 'phase0')`,
  );
}

/** What a worker asked or reported while it built a task is over once that task is in the app. */
export function closeSolvedNotes(db: ProjectStateDb, now: number): void {
  if (db.mode === "readonly") return;
  sqlRun(
    db,
    `UPDATE inbox_items SET status = 'superseded', resolved_at = ?
      WHERE status = 'open' AND kind IN ('question', 'fyi') AND json_extract(payload, '$.answer') IS NULL
        AND json_extract(payload, '$.taskId') IN (SELECT task FROM task_runtime WHERE state IN ('ACCEPTED', 'MERGED_TO_FEATURE'))`,
    [now],
  );
}

/** Undo offers a feature only once its record says which merge put it in. */
export function markFeatureLanded(db: ProjectStateDb, featureId: string, mergeSha: string): void {
  if (db.mode === "readonly") return;
  sqlRun(db, "UPDATE nodes SET version = version + 1, fields = json_set(COALESCE(NULLIF(fields, ''), '{}'), '$.landed', json('true'), '$.mergeSha', ?) WHERE id = ? AND kind = 'feature'", [mergeSha, featureId]);
}

export function fallbackReadyTasks(
  self: BuildCoordinator,
  tasks: readonly PlannedTaskRow[],
  completedIds: ReadonlySet<string>,
): PlannedTaskRow[] {
  return tasks.filter((task) => task.dependsOn.every((dep) => completedIds.has(dep)));
}

export function loadActiveHolds(self: BuildCoordinator, db: ProjectStateDb): Set<string> {
  const leftOut = readLeftOut(db);
  const rows = sqlAll(db, "SELECT task FROM task_holds") as Array<{ task?: unknown }>;
  const set = new Set<string>();
  for (const row of rows) {
    // The person left it out after it was held: nothing waits for it any more.
    if (typeof row.task === "string" && !leftOut.has(row.task)) set.add(row.task);
  }
  return set;
}

export function recordAttemptClaim(
  self: BuildCoordinator,
  db: ProjectStateDb,
  task: PlannedTaskRow,
  attemptId: string,
  attemptNumber: number,
  runtimeMode: string,
  worktreeSlot: string,
  baseCommit: string,
): void {
  const now = self.now();
  sqlRun(
    db,
    `INSERT INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, worktree_slot, base_commit, state, started_at)
     VALUES (?, ?, ?, ?, 1, ?, 'default', 'vault', ?, ?, 'running', ?)`,
    [
      attemptId,
      task.taskId,
      attemptNumber,
      attemptNumber,
      runtimeMode,
      worktreeSlot,
      baseCommit,
      now,
    ],
  );
  // `task_runtime.epoch` must track the attempt epoch the MCP lease validates; leaving it at 0/1
  // fenced the second attempt immediately (`LeaseFencedError`) so a retry could never run.
  sqlRun(db, "UPDATE task_runtime SET epoch = ? WHERE task = ?", [attemptNumber, task.taskId]);
  self.updateTaskState(db, task.taskId, "CODING", attemptId, false);
}

export function updateTaskState(
  self: BuildCoordinator,
  db: ProjectStateDb,
  taskId: string,
  state: string,
  attemptId: string | null,
  submissionPending: boolean,
): void {
  sqlRun(
    db,
    `UPDATE task_runtime
        SET state = ?,
            holder_attempt = COALESCE(?, holder_attempt),
            submission_pending = ?,
            updated_rev = updated_rev + 1
      WHERE task = ?`,
    [state, attemptId, submissionPending ? 1 : 0, taskId],
  );
}

export function recordOpenCodeSessionId(
  self: BuildCoordinator,
  db: ProjectStateDb,
  attemptId: string,
  sessionId: string,
  mode: "wrapped" | "stripped",
): void {
  sqlRun(
    db,
    `INSERT OR REPLACE INTO turn_log(attempt, step, request_digest, items_artifact, tool_call, result_summary)
     VALUES (?, 0, ?, NULL, 'opencode.startSession', ?)`,
    [attemptId, sessionId, JSON.stringify({ opencodeSessionId: sessionId, mode })],
  );
}

export function recordCandidateAndDiff(
  self: BuildCoordinator,
  db: ProjectStateDb,
  taskId: string,
  attemptId: string,
  commitSha: string,
  diffText: string,
): void {
  const now = self.now();
  const candidateId = `cand-${attemptId}`;
  const payload = JSON.stringify({ commitSha, diffBytes: Buffer.byteLength(diffText, "utf8") });
  sqlRun(
    db,
    `INSERT OR REPLACE INTO candidates(id, task, attempt, epoch, commit_sha, payload, received_at)
     VALUES (?, ?, ?, 1, ?, ?, ?)`,
    [candidateId, taskId, attemptId, commitSha, payload, now],
  );

  const artifactId = `art-diff-${attemptId}`;
  const hash = sha256Hex(diffText);
  const bytes = Buffer.byteLength(diffText, "utf8");
  sqlRun(
    db,
    `INSERT OR REPLACE INTO artifacts(id, hash, kind, bytes, mime, retention, line_index, created_at)
     VALUES (?, ?, 'diff', ?, 'text/x-diff', 'evidence', ?, ?)`,
    [artifactId, hash, bytes, diffText.slice(0, 8192), now],
  );
  sqlRun(
    db,
    `INSERT OR REPLACE INTO artifact_refs(artifact, owner_kind, owner_id)
     VALUES (?, 'task', ?)`,
    [artifactId, taskId],
  );
}

export function recordInboxFinding(
  self: BuildCoordinator,
  db: ProjectStateDb,
  taskId: string,
  subject: string,
  detail: string,
): void {
  const id = `inbox-${taskId}-${self.now()}`;
  sqlRun(
    db,
    `INSERT INTO inbox_items(id, kind, subject, owner_role, priority, status, payload, created_at)
     VALUES (?, 'fyi', ?, 'developer', 80, 'open', ?, ?)`,
    [id, subject, JSON.stringify({ taskId, detail }), self.now()],
  );
  sqlRun(db, `INSERT OR IGNORE INTO inbox_subscribers(item, task) VALUES (?, ?)`, [id, taskId]);
}

export function markAttemptOutcome(
  self: BuildCoordinator,
  db: ProjectStateDb,
  taskId: string,
  attemptId: string,
  nextTaskState: string,
  attemptState: "rejected" | "parked" | "fenced",
  outcome: string,
): void {
  sqlRun(db, "UPDATE attempts SET state = ?, ended_at = ?, outcome = ? WHERE id = ?", [
    attemptState,
    self.now(),
    outcome,
    attemptId,
  ]);
  self.updateTaskState(db, taskId, nextTaskState, null, false);
}

export function persistControlMeta(
  self: BuildCoordinator,
  db: ProjectStateDb,
  state: { readonly paused: boolean; readonly stopped: boolean },
): void {
  db.setMeta(META_BUILD_CONTROL, JSON.stringify({ ...state, updatedAt: self.now() }));
}
